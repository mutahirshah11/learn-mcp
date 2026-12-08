import { isAdminRole, tenantObjectName, type TenantContext } from "./tenant.js";

export type PlanId = "free" | "pro" | "team";
export type SubscriptionStatus = "active" | "past_due" | "cancelled";

export interface PlanDefinition {
  planId: PlanId;
  displayName: string;
  monthlyPriceUsd: number;
  monthlyToolLimit: number;
  allowsBackgroundJobs: boolean;
}

export const PLANS: Record<PlanId, PlanDefinition> = {
  free: {
    planId: "free",
    displayName: "Free Starter",
    monthlyPriceUsd: 0,
    monthlyToolLimit: 100,
    allowsBackgroundJobs: false,
  },
  pro: {
    planId: "pro",
    displayName: "Pro Growth",
    monthlyPriceUsd: 29,
    monthlyToolLimit: 5000,
    allowsBackgroundJobs: true,
  },
  team: {
    planId: "team",
    displayName: "Team Scale",
    monthlyPriceUsd: 99,
    monthlyToolLimit: 25000,
    allowsBackgroundJobs: true,
  },
};

export interface CompanyBillingState {
  orgId: string;
  planId: PlanId;
  status: SubscriptionStatus;
  lastEventCreated: number;
  updatedAt: string;
}

export interface MonthlyUsageCheck {
  allowed: boolean;
  planId: PlanId;
  status: SubscriptionStatus;
  month: string;
  used: number;
  limit: number;
  remaining: number;
}

export interface StripeCheckoutRecord {
  sessionId: string;
  orgId: string;
  targetPlanId: PlanId;
  requestedByUserId: string;
  createdAt: string;
}

export interface StripeWebhookEvent {
  id: string;
  type:
    | "checkout.session.completed"
    | "customer.subscription.deleted"
    | "customer.subscription.updated";
  created: number;
  data: {
    object: {
      id: string;
      status?: string;
      metadata?: Record<string, string>;
    };
  };
}

function constantTimeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function signStripeWebhookPayload(
  secret: string,
  timestamp: number,
  rawBody: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${rawBody}`),
  );
  const hex = [...new Uint8Array(sigBuf)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `t=${timestamp},v1=${hex}`;
}

/**
 * Verifies Stripe's `Stripe-Signature` header (HMAC-SHA256 over `${t}.${rawBody}`)
 * with a 5-minute replay tolerance window.
 */
export async function verifyStripeWebhookSignature(
  secret: string,
  signatureHeader: string | null,
  rawBody: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!secret || secret.trim().length === 0) {
    return { ok: false, reason: "STRIPE_WEBHOOK_SECRET is not configured." };
  }
  if (!signatureHeader) {
    return { ok: false, reason: "Missing Stripe-Signature header." };
  }

  const parts = Object.fromEntries(
    signatureHeader.split(",").map((kv) => {
      const idx = kv.indexOf("=");
      return idx > 0 ? [kv.slice(0, idx).trim(), kv.slice(idx + 1).trim()] : ["", ""];
    }),
  );
  const t = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isFinite(t) || !v1) {
    return { ok: false, reason: "Malformed Stripe-Signature header." };
  }
  if (Math.abs(nowSec - t) > 300) {
    return { ok: false, reason: "Stripe webhook timestamp is outside the 5-minute replay window." };
  }

  const expectedHeader = await signStripeWebhookPayload(secret, t, rawBody);
  const expectedV1 = expectedHeader.split("v1=")[1] ?? "";
  if (!constantTimeHexEqual(v1, expectedV1)) {
    return { ok: false, reason: "Stripe webhook signature mismatch." };
  }
  return { ok: true };
}

/**
 * Resolve the company-scoped billing & usage Durable Object (`org:<orgId>:billing`).
 * Single-threaded DO guarantees concurrent tool calls cannot race past the monthly limit.
 */
export function getCompanyBillingStub(
  workerEnv: Pick<Env, "USER_STATE">,
  orgId: string,
) {
  const name = tenantObjectName({ orgId, userId: "billing" }, "org") + ":billing";
  const id = workerEnv.USER_STATE.idFromName(name);
  return workerEnv.USER_STATE.get(id);
}

/**
 * Global session-lookup Durable Object storing ONLY `sessionId -> { orgId, targetPlanId }`,
 * so webhooks never trust client-mutable Stripe metadata.
 */
export function getBillingSessionIndexStub(workerEnv: Pick<Env, "USER_STATE">) {
  const id = workerEnv.USER_STATE.idFromName("global:stripe-session-index");
  return workerEnv.USER_STATE.get(id);
}

export function isChatGptListingMode(workerEnv: Partial<Record<string, unknown>>): boolean {
  return String(workerEnv.CHATGPT_LISTING_MODE ?? "false").toLowerCase() === "true";
}

/**
 * Create a Stripe Checkout session (test mode only) for an admin/owner and bind
 * the resulting sessionId to `ctx.orgId` server-side.
 */
export async function createUpgradeCheckoutSession(
  workerEnv: Env & Partial<Record<string, unknown>>,
  ctx: TenantContext,
  targetPlanId: Exclude<PlanId, "free">,
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<
  | { ok: true; sessionId: string; checkoutUrl: string; testMode: boolean }
  | { ok: false; status: number; message: string }
> {
  if (!isAdminRole(ctx.role)) {
    return {
      ok: false,
      status: 403,
      message: `403 Forbidden: Only company owners or admins can upgrade ${ctx.orgName}'s billing plan (your role: "${ctx.role}").`,
    };
  }

  const stripeKey =
    typeof workerEnv.STRIPE_SECRET_KEY === "string"
      ? workerEnv.STRIPE_SECRET_KEY.trim()
      : "";
  if (stripeKey.startsWith("sk_live_")) {
    return {
      ok: false,
      status: 400,
      message: "Refused: Live Stripe keys are blocked in this bootcamp. Use sk_test_ keys only.",
    };
  }

  const priceId =
    targetPlanId === "pro"
      ? String(workerEnv.STRIPE_PRICE_PRO ?? "").trim()
      : String(workerEnv.STRIPE_PRICE_TEAM ?? "").trim();

  let sessionId = `cs_test_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
  let checkoutUrl = `${baseUrl}/billing/checkout-setup?plan=${targetPlanId}&session=${sessionId}`;

  if (stripeKey.startsWith("sk_test_") && priceId.startsWith("price_")) {
    const form = new URLSearchParams({
      mode: "subscription",
      "line_items[0][price]": priceId,
      "line_items[0][quantity]": "1",
      success_url: `${baseUrl}/?billing=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseUrl}/?billing=cancelled`,
    });
    const res = await fetchImpl("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    });
    if (!res.ok) {
      return {
        ok: false,
        status: 502,
        message: "Stripe Checkout session creation failed. Check your test-mode Stripe keys and Price IDs.",
      };
    }
    const created = (await res.json()) as { id: string; url: string };
    sessionId = created.id;
    checkoutUrl = created.url;
  }

  const indexStub = getBillingSessionIndexStub(workerEnv);
  await indexStub.registerStripeCheckoutSession({
    sessionId,
    orgId: ctx.orgId,
    targetPlanId,
    requestedByUserId: ctx.userId,
    createdAt: new Date().toISOString(),
  });

  return { ok: true, sessionId, checkoutUrl, testMode: true };
}

/**
 * Process a verified Stripe webhook event:
 * - Resolves the company ONLY from our server-recorded session index (never event metadata).
 * - Deduplicates by `event.id` (each Stripe event processed at most once).
 * - Enforces monotonic `event.created` (older events arriving late never undo newer changes).
 */
export async function applyStripeWebhookEvent(
  workerEnv: Pick<Env, "USER_STATE">,
  event: StripeWebhookEvent,
): Promise<{
  applied: boolean;
  reason: string;
  orgId?: string;
  planId?: PlanId;
  status?: SubscriptionStatus;
}> {
  const indexStub = getBillingSessionIndexStub(workerEnv);
  const record = await indexStub.lookupStripeCheckoutSession(event.data.object.id);
  if (!record) {
    return {
      applied: false,
      reason: `No server-recorded session found for "${event.data.object.id}". Ignored (metadata is never trusted).`,
    };
  }

  const billingStub = getCompanyBillingStub(workerEnv, record.orgId);

  if (event.type === "checkout.session.completed") {
    const res = await billingStub.applyPlanTransition({
      orgId: record.orgId,
      eventId: event.id,
      eventCreated: event.created,
      planId: record.targetPlanId,
      status: "active",
    });
    return { ...res, orgId: record.orgId };
  }

  if (event.type === "customer.subscription.deleted") {
    const res = await billingStub.applyPlanTransition({
      orgId: record.orgId,
      eventId: event.id,
      eventCreated: event.created,
      planId: "free",
      status: "cancelled",
    });
    return { ...res, orgId: record.orgId };
  }

  return { applied: false, reason: `Unhandled Stripe event type: ${event.type}` };
}

/**
 * Runtime check before background jobs (imports/workflows) continue executing:
 * if a company's subscription was cancelled mid-run, background work stops immediately.
 */
export async function checkCompanyPlanForBackgroundWork(
  workerEnv: Pick<Env, "USER_STATE">,
  orgId: string,
): Promise<{ allowed: boolean; reason?: string; planId: PlanId; status: SubscriptionStatus }> {
  const billingStub = getCompanyBillingStub(workerEnv, orgId);
  const state = await billingStub.getBillingState(orgId);
  if (state.status === "cancelled" || !PLANS[state.planId].allowsBackgroundJobs) {
    return {
      allowed: false,
      planId: state.planId,
      status: state.status,
      reason: `Background work halted: company plan is "${state.planId}" (status: ${state.status}). Upgrade to Pro or Team to run background jobs.`,
    };
  }
  return { allowed: true, planId: state.planId, status: state.status };
}
