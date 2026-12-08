import { describe, expect, it } from "vitest";
import { env, runDurableObjectAlarm } from "cloudflare:test";
import { tenantObjectName } from "../src/tenant.js";
import {
  WRITE_RATE_LIMIT_PER_MINUTE,
  enforceWriteRateLimit,
  getUserStateStub,
} from "../src/user-state.js";

describe("Step 11: UserState Durable Object (Drafts, Rate Limits, Tenant Isolation, Alarms)", () => {
  it("isolates two users with the exact same userId in different companies", async () => {
    const ctxAlpha = { orgId: "org_alpha", userId: "user_shared_id" };
    const ctxBeta = { orgId: "org_beta", userId: "user_shared_id" };

    expect(tenantObjectName(ctxAlpha, "user")).toBe(
      "org:org_alpha:user:user_shared_id",
    );
    expect(tenantObjectName(ctxBeta, "user")).toBe(
      "org:org_beta:user:user_shared_id",
    );

    const stubAlpha = getUserStateStub(env, ctxAlpha);
    const stubBeta = getUserStateStub(env, ctxBeta);

    await stubAlpha.addToDraft({
      sku: "SKU-OIL-5L",
      quantity: 4,
      customerId: "CUST-ALPHA",
    });

    const alphaDraft = await stubAlpha.viewDraft();
    const betaDraft = await stubBeta.viewDraft();

    expect(alphaDraft.itemCount).toBe(1);
    expect(alphaDraft.draft.customerId).toBe("CUST-ALPHA");
    expect(betaDraft.itemCount).toBe(0);
    expect(betaDraft.draft.customerId).toBeNull();
  });

  it("builds a draft order over multiple calls, merges duplicate SKUs, and clears on alarm", async () => {
    const ctx = { orgId: "org_draft_flow", userId: "user_rep_1" };
    const stub = getUserStateStub(env, ctx);

    const s1 = await stub.addToDraft({
      sku: "SKU-RICE-10KG",
      quantity: 2,
      customerId: "CUST-01",
    });
    expect(s1.itemCount).toBe(1);
    expect(s1.totalQuantity).toBe(2);
    expect(s1.expiresAt).not.toBeNull();

    const s2 = await stub.addToDraft({
      sku: "SKU-RICE-10KG",
      quantity: 3,
    });
    expect(s2.itemCount).toBe(1);
    expect(s2.totalQuantity).toBe(5);
    expect(s2.draft.customerId).toBe("CUST-01");

    const s3 = await stub.addToDraft({
      sku: "SKU-FLOUR-5KG",
      quantity: 1,
    });
    expect(s3.itemCount).toBe(2);
    expect(s3.totalQuantity).toBe(6);

    // Firing the 24-hour cleanup alarm removes the stale draft
    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);

    const afterAlarm = await stub.viewDraft();
    expect(afterAlarm.itemCount).toBe(0);
    expect(afterAlarm.draft.items).toEqual([]);
  });

  it("enforces 20 write-tool calls per minute per user and returns a recoverable 429 error", async () => {
    const ctxA = { orgId: "org_rate_test", userId: "user_heavy" };
    const ctxB = { orgId: "org_rate_other", userId: "user_heavy" };

    for (let i = 0; i < WRITE_RATE_LIMIT_PER_MINUTE; i++) {
      const res = await enforceWriteRateLimit(env, ctxA);
      expect(res.ok).toBe(true);
    }

    // 21st write call within 1 minute is rejected with clear retry guidance
    const blocked = await enforceWriteRateLimit(env, ctxA);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.response.isError).toBe(true);
      expect(blocked.response.structuredContent.status).toBe(429);
      expect(blocked.response.structuredContent.error).toBe("rate_limited");
      expect(
        Number(blocked.response.structuredContent.retryAfterSeconds),
      ).toBeGreaterThan(0);
      expect(blocked.response.content[0]?.text).toContain("Rate limit exceeded");
    }

    // Same userId in a different company has its own independent counter
    const otherCompany = await enforceWriteRateLimit(env, ctxB);
    expect(otherCompany.ok).toBe(true);
  });
});
