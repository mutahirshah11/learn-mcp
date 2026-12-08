import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  applyStripeWebhookEvent,
  checkCompanyPlanForBackgroundWork,
  createUpgradeCheckoutSession,
  getCompanyBillingStub,
  signStripeWebhookPayload,
  verifyStripeWebhookSignature,
} from "../src/billing.js";
import type { TenantContext } from "../src/tenant.js";

const orgAAdmin: TenantContext = {
  orgId: "org_bill_a",
  orgName: "Lahore Billing A",
  userId: "user_bill_a_admin",
  userEmail: "admin@a.pk",
  userName: "Admin A",
  role: "admin",
  tier: "shared",
  dbBinding: "HYPERDRIVE",
};

const orgAMember: TenantContext = {
  ...orgAAdmin,
  userId: "user_bill_a_member",
  userEmail: "staff@a.pk",
  userName: "Staff A",
  role: "member",
};

describe("Step 20: Billing Attack Tests, Signature Verification & Usage Metering", () => {
  it("1. refuses a non-admin member attempting to upgrade the company plan (403)", async () => {
    const res = await createUpgradeCheckoutSession(
      env as Env & Partial<Record<string, unknown>>,
      orgAMember,
      "pro",
      "https://learn-mcp-step-20.mutahirhps.workers.dev",
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(403);
    }
  });

  it("2. prevents a Checkout session for Company A from changing Company B's plan even when metadata names B", async () => {
    const created = await createUpgradeCheckoutSession(
      env as Env & Partial<Record<string, unknown>>,
      orgAAdmin,
      "pro",
      "https://learn-mcp-step-20.mutahirhps.workers.dev",
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // Attacker spoofs metadata.orgId = "org_bill_b" on Company A's session
    const webhookRes = await applyStripeWebhookEvent(env, {
      id: "evt_cross_tenant_1",
      type: "checkout.session.completed",
      created: 1_800_000_100,
      data: {
        object: {
          id: created.sessionId,
          metadata: { orgId: "org_bill_b" },
        },
      },
    });

    expect(webhookRes.applied).toBe(true);
    expect(webhookRes.orgId).toBe("org_bill_a");

    const stateA = await getCompanyBillingStub(env, "org_bill_a").getBillingState("org_bill_a");
    const stateB = await getCompanyBillingStub(env, "org_bill_b").getBillingState("org_bill_b");
    expect(stateA.planId).toBe("pro");
    expect(stateB.planId).toBe("free");
  });

  it("3. processes the same Stripe event ID only once (idempotent duplicate delivery)", async () => {
    const created = await createUpgradeCheckoutSession(
      env as Env & Partial<Record<string, unknown>>,
      { ...orgAAdmin, orgId: "org_bill_dup" },
      "team",
      "https://learn-mcp-step-20.mutahirhps.workers.dev",
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const event = {
      id: "evt_dup_once",
      type: "checkout.session.completed" as const,
      created: 1_800_000_200,
      data: { object: { id: created.sessionId } },
    };

    const first = await applyStripeWebhookEvent(env, event);
    const second = await applyStripeWebhookEvent(env, event);
    expect(first.applied).toBe(true);
    expect(second.applied).toBe(false);
    expect(second.reason).toContain("Duplicate");
  });

  it("4. ignores an older out-of-order Stripe event arriving after a newer plan change", async () => {
    const created = await createUpgradeCheckoutSession(
      env as Env & Partial<Record<string, unknown>>,
      { ...orgAAdmin, orgId: "org_bill_ooo" },
      "team",
      "https://learn-mcp-step-20.mutahirhps.workers.dev",
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // Newer event upgrades to team at t = 1_800_000_500
    const newer = await applyStripeWebhookEvent(env, {
      id: "evt_newer_upgrade",
      type: "checkout.session.completed",
      created: 1_800_000_500,
      data: { object: { id: created.sessionId } },
    });
    expect(newer.applied).toBe(true);

    // Older cancellation arrives late at t = 1_800_000_300 -> must be ignored
    const older = await applyStripeWebhookEvent(env, {
      id: "evt_older_cancel",
      type: "customer.subscription.deleted",
      created: 1_800_000_300,
      data: { object: { id: created.sessionId } },
    });
    expect(older.applied).toBe(false);
    expect(older.reason).toContain("Out-of-order");

    const state = await getCompanyBillingStub(env, "org_bill_ooo").getBillingState("org_bill_ooo");
    expect(state.planId).toBe("team");
    expect(state.status).toBe("active");
  });

  it("5. serializes 20 concurrent tool calls in the company DO so usage never exceeds the limit", async () => {
    const stub = getCompanyBillingStub(env, "org_bill_race");
    // Limit = 5; fire 20 concurrent calls at once
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        stub.consumeMonthlyUsage("org_bill_race", 1, "2026-12", 5),
      ),
    );
    const allowedCount = results.filter((r) => r.allowed).length;
    const deniedCount = results.filter((r) => !r.allowed).length;
    expect(allowedCount).toBe(5);
    expect(deniedCount).toBe(15);
  });

  it("6. halts queued/background work at its next runtime check after a cancellation", async () => {
    const created = await createUpgradeCheckoutSession(
      env as Env & Partial<Record<string, unknown>>,
      { ...orgAAdmin, orgId: "org_bill_cancel_bg" },
      "pro",
      "https://learn-mcp-step-20.mutahirhps.workers.dev",
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // Active Pro plan allows background work
    await applyStripeWebhookEvent(env, {
      id: "evt_bg_upgrade",
      type: "checkout.session.completed",
      created: 1_800_000_600,
      data: { object: { id: created.sessionId } },
    });
    const beforeCancel = await checkCompanyPlanForBackgroundWork(env, "org_bill_cancel_bg");
    expect(beforeCancel.allowed).toBe(true);

    // Subscription cancelled mid-run
    await applyStripeWebhookEvent(env, {
      id: "evt_bg_cancel",
      type: "customer.subscription.deleted",
      created: 1_800_000_700,
      data: { object: { id: created.sessionId } },
    });
    const afterCancel = await checkCompanyPlanForBackgroundWork(env, "org_bill_cancel_bg");
    expect(afterCancel.allowed).toBe(false);
    expect(afterCancel.status).toBe("cancelled");
  });

  it("verifies valid Stripe-Signature headers and rejects tampered or stale signatures", async () => {
    const secret = "whsec_test_unit_verification_secret";
    const body = JSON.stringify({ id: "evt_sig_1", type: "checkout.session.completed" });
    const nowSec = 1_800_001_000;
    const validHeader = await signStripeWebhookPayload(secret, nowSec, body);

    const okRes = await verifyStripeWebhookSignature(secret, validHeader, body, nowSec + 5);
    expect(okRes.ok).toBe(true);

    const badSig = await verifyStripeWebhookSignature(secret, validHeader + "ff", body, nowSec + 5);
    expect(badSig.ok).toBe(false);

    const stale = await verifyStripeWebhookSignature(secret, validHeader, body, nowSec + 400);
    expect(stale.ok).toBe(false);
  });
});
