import { DurableObject } from "cloudflare:workers";
import type {
  DeliveryMode,
  DomainEvent,
  EventSubscription,
  EventType,
} from "./events.js";
import {
  PLANS,
  type CompanyBillingState,
  type MonthlyUsageCheck,
  type PlanId,
  type StripeCheckoutRecord,
  type SubscriptionStatus,
} from "./billing.js";
import { tenantObjectName, type TenantContext } from "./tenant.js";

export const WRITE_RATE_LIMIT_PER_MINUTE = 20;
export const WRITE_RATE_WINDOW_MS = 60_000;
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface DraftLineItem {
  sku: string;
  quantity: number;
}

export interface DraftOrder {
  customerId: string | null;
  orderDate: string | null;
  items: DraftLineItem[];
  updatedAt: string | null;
}

export interface DraftSnapshot {
  draft: DraftOrder;
  itemCount: number;
  totalQuantity: number;
  expiresAt: string | null;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  resetAt: string | null;
}

const STORAGE_DRAFT_KEY = "draft";
const STORAGE_RATE_KEY = "write_timestamps";
const STORAGE_EVENTS_KEY = "recent_events";
const STORAGE_DISPATCHED_KEY = "dispatched_event_ids";
const STORAGE_SUBSCRIPTIONS_KEY = "event_subscriptions";
const STORAGE_THRESHOLD_MONTHS_KEY = "threshold_months_sent";
const STORAGE_BILLING_STATE_KEY = "billing_state";
const STORAGE_PROCESSED_STRIPE_EVENTS_KEY = "stripe_processed_events";
const STORAGE_STRIPE_SESSIONS_KEY = "stripe_checkout_sessions";
const MAX_STORED_EVENTS = 100;

function emptyDraft(): DraftOrder {
  return {
    customerId: null,
    orderDate: null,
    items: [],
    updatedAt: null,
  };
}

function summarizeDraft(
  draft: DraftOrder,
  alarmMs: number | null,
): DraftSnapshot {
  const totalQuantity = draft.items.reduce((sum, item) => sum + item.quantity, 0);
  return {
    draft,
    itemCount: draft.items.length,
    totalQuantity,
    expiresAt: alarmMs ? new Date(alarmMs).toISOString() : null,
  };
}

/**
 * Strongly consistent per-user Durable Object.
 * Named via tenantObjectName(ctx, "user") -> `org:<orgId>:user:<userId>`.
 * Holds a short-lived draft order (auto-expired after 24h via DO alarm)
 * and an exact sliding-window write rate-limit counter (20 writes/min).
 */
export class UserState extends DurableObject<Env> {
  async addToDraft(input: {
    sku: string;
    quantity: number;
    customerId?: string;
    orderDate?: string;
  }): Promise<DraftSnapshot> {
    const existing =
      (await this.ctx.storage.get<DraftOrder>(STORAGE_DRAFT_KEY)) ??
      emptyDraft();

    const normalizedSku = input.sku.trim();
    const items = [...existing.items];
    const idx = items.findIndex(
      (item) => item.sku.toLowerCase() === normalizedSku.toLowerCase(),
    );
    if (idx >= 0) {
      items[idx] = {
        sku: items[idx].sku,
        quantity: items[idx].quantity + input.quantity,
      };
    } else {
      items.push({ sku: normalizedSku, quantity: input.quantity });
    }

    const updated: DraftOrder = {
      customerId: input.customerId?.trim() || existing.customerId,
      orderDate: input.orderDate?.trim() || existing.orderDate,
      items,
      updatedAt: new Date().toISOString(),
    };

    const alarmAt = Date.now() + DRAFT_TTL_MS;
    await this.ctx.storage.put(STORAGE_DRAFT_KEY, updated);
    await this.ctx.storage.setAlarm(alarmAt);
    return summarizeDraft(updated, alarmAt);
  }

  async viewDraft(): Promise<DraftSnapshot> {
    const draft =
      (await this.ctx.storage.get<DraftOrder>(STORAGE_DRAFT_KEY)) ??
      emptyDraft();
    const alarmMs = await this.ctx.storage.getAlarm();
    return summarizeDraft(draft, alarmMs);
  }

  async clearDraft(): Promise<DraftSnapshot> {
    await this.ctx.storage.delete(STORAGE_DRAFT_KEY);
    await this.ctx.storage.deleteAlarm();
    return summarizeDraft(emptyDraft(), null);
  }

  async checkAndConsumeWriteRateLimit(
    limit: number = WRITE_RATE_LIMIT_PER_MINUTE,
    nowMs: number = Date.now(),
  ): Promise<RateLimitResult> {
    const windowStart = nowMs - WRITE_RATE_WINDOW_MS;
    const stored =
      (await this.ctx.storage.get<number[]>(STORAGE_RATE_KEY)) ?? [];
    const recent = stored.filter((ts) => ts > windowStart);

    if (recent.length >= limit) {
      const oldest = recent[0] ?? nowMs;
      const resetMs = oldest + WRITE_RATE_WINDOW_MS;
      const retryAfterSeconds = Math.max(1, Math.ceil((resetMs - nowMs) / 1000));
      if (recent.length !== stored.length) {
        await this.ctx.storage.put(STORAGE_RATE_KEY, recent);
      }
      return {
        allowed: false,
        limit,
        remaining: 0,
        retryAfterSeconds,
        resetAt: new Date(resetMs).toISOString(),
      };
    }

    recent.push(nowMs);
    await this.ctx.storage.put(STORAGE_RATE_KEY, recent);
    return {
      allowed: true,
      limit,
      remaining: Math.max(0, limit - recent.length),
      retryAfterSeconds: 0,
      resetAt: new Date(recent[0] + WRITE_RATE_WINDOW_MS).toISOString(),
    };
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.delete(STORAGE_DRAFT_KEY);
  }

  // --- Step 15: Events, Subscriptions, Deduplication & Threshold State ---

  async recordDomainEvent(
    event: DomainEvent,
  ): Promise<{ recorded: boolean; duplicate: boolean }> {
    const existing =
      (await this.ctx.storage.get<DomainEvent[]>(STORAGE_EVENTS_KEY)) ?? [];
    if (existing.some((e) => e.eventId === event.eventId)) {
      return { recorded: false, duplicate: true };
    }
    const next = [event, ...existing].slice(0, MAX_STORED_EVENTS);
    await this.ctx.storage.put(STORAGE_EVENTS_KEY, next);
    return { recorded: true, duplicate: false };
  }

  async listRecentEvents(opts?: {
    eventType?: EventType;
    sinceEventId?: string;
    limit?: number;
  }): Promise<DomainEvent[]> {
    const limit = Math.min(Math.max(opts?.limit ?? 20, 1), 50);
    let events =
      (await this.ctx.storage.get<DomainEvent[]>(STORAGE_EVENTS_KEY)) ?? [];
    if (opts?.eventType) {
      events = events.filter((e) => e.eventType === opts.eventType);
    }
    if (opts?.sinceEventId) {
      const idx = events.findIndex((e) => e.eventId === opts.sinceEventId);
      if (idx >= 0) {
        events = events.slice(0, idx);
      }
    }
    return events.slice(0, limit);
  }

  async markEventDispatched(
    eventId: string,
  ): Promise<{ alreadyDispatched: boolean }> {
    const ids =
      (await this.ctx.storage.get<string[]>(STORAGE_DISPATCHED_KEY)) ?? [];
    if (ids.includes(eventId)) {
      return { alreadyDispatched: true };
    }
    const next = [eventId, ...ids].slice(0, 500);
    await this.ctx.storage.put(STORAGE_DISPATCHED_KEY, next);
    return { alreadyDispatched: false };
  }

  async upsertEventSubscription(input: {
    orgId: string;
    userId: string;
    eventTypes: EventType[];
    deliveryMode: DeliveryMode;
    webhookUrl: string | null;
  }): Promise<EventSubscription> {
    const subs =
      (await this.ctx.storage.get<EventSubscription[]>(
        STORAGE_SUBSCRIPTIONS_KEY,
      )) ?? [];
    const existingIdx = subs.findIndex(
      (s) => s.orgId === input.orgId && s.userId === input.userId,
    );
    const sub: EventSubscription = {
      subscriptionId:
        existingIdx >= 0
          ? subs[existingIdx]!.subscriptionId
          : `sub_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
      orgId: input.orgId,
      userId: input.userId,
      eventTypes: [...new Set(input.eventTypes)],
      deliveryMode: input.deliveryMode,
      webhookUrl: input.webhookUrl,
      createdAt:
        existingIdx >= 0
          ? subs[existingIdx]!.createdAt
          : new Date().toISOString(),
    };
    if (existingIdx >= 0) {
      subs[existingIdx] = sub;
    } else {
      subs.push(sub);
    }
    await this.ctx.storage.put(STORAGE_SUBSCRIPTIONS_KEY, subs);
    return sub;
  }

  async removeEventSubscription(
    orgId: string,
    userId: string,
    subscriptionId?: string,
  ): Promise<{ removed: boolean }> {
    const subs =
      (await this.ctx.storage.get<EventSubscription[]>(
        STORAGE_SUBSCRIPTIONS_KEY,
      )) ?? [];
    const next = subs.filter((s) => {
      if (s.orgId !== orgId) return true;
      if (subscriptionId) return s.subscriptionId !== subscriptionId || s.userId !== userId;
      return s.userId !== userId;
    });
    if (next.length === subs.length) {
      return { removed: false };
    }
    await this.ctx.storage.put(STORAGE_SUBSCRIPTIONS_KEY, next);
    return { removed: true };
  }

  async listEventSubscriptions(orgId?: string): Promise<EventSubscription[]> {
    const subs =
      (await this.ctx.storage.get<EventSubscription[]>(
        STORAGE_SUBSCRIPTIONS_KEY,
      )) ?? [];
    return orgId ? subs.filter((s) => s.orgId === orgId) : subs;
  }

  async checkAndMarkThresholdSent(month: string): Promise<{ firstTime: boolean }> {
    const months =
      (await this.ctx.storage.get<string[]>(STORAGE_THRESHOLD_MONTHS_KEY)) ?? [];
    if (months.includes(month)) {
      return { firstTime: false };
    }
    const next = [month, ...months].slice(0, 36);
    await this.ctx.storage.put(STORAGE_THRESHOLD_MONTHS_KEY, next);
    return { firstTime: true };
  }

  // --- Step 20: Per-Company Billing, Atomic Monthly Metering & Stripe Session Index ---

  async getBillingState(orgId: string): Promise<CompanyBillingState> {
    const existing = await this.ctx.storage.get<CompanyBillingState>(
      STORAGE_BILLING_STATE_KEY,
    );
    if (existing) return existing;
    return {
      orgId,
      planId: "free",
      status: "active",
      lastEventCreated: 0,
      updatedAt: new Date().toISOString(),
    };
  }

  async consumeMonthlyUsage(
    orgId: string,
    cost: number = 1,
    month: string = new Date().toISOString().slice(0, 7),
    customLimit?: number,
  ): Promise<MonthlyUsageCheck> {
    const state = await this.getBillingState(orgId);
    const limit = customLimit ?? PLANS[state.planId].monthlyToolLimit;
    const usageKey = `usage:${month}`;
    const used = (await this.ctx.storage.get<number>(usageKey)) ?? 0;

    if (used + cost > limit) {
      return {
        allowed: false,
        planId: state.planId,
        status: state.status,
        month,
        used,
        limit,
        remaining: Math.max(0, limit - used),
      };
    }

    const nextUsed = used + cost;
    await this.ctx.storage.put(usageKey, nextUsed);
    return {
      allowed: true,
      planId: state.planId,
      status: state.status,
      month,
      used: nextUsed,
      limit,
      remaining: Math.max(0, limit - nextUsed),
    };
  }

  async getMonthlyUsageSnapshot(
    orgId: string,
    month: string = new Date().toISOString().slice(0, 7),
  ): Promise<MonthlyUsageCheck> {
    const state = await this.getBillingState(orgId);
    const limit = PLANS[state.planId].monthlyToolLimit;
    const used = (await this.ctx.storage.get<number>(`usage:${month}`)) ?? 0;
    return {
      allowed: used < limit,
      planId: state.planId,
      status: state.status,
      month,
      used,
      limit,
      remaining: Math.max(0, limit - used),
    };
  }

  async applyPlanTransition(input: {
    orgId: string;
    eventId: string;
    eventCreated: number;
    planId: PlanId;
    status: SubscriptionStatus;
  }): Promise<{
    applied: boolean;
    reason: string;
    planId: PlanId;
    status: SubscriptionStatus;
  }> {
    const processed =
      (await this.ctx.storage.get<string[]>(
        STORAGE_PROCESSED_STRIPE_EVENTS_KEY,
      )) ?? [];
    const current = await this.getBillingState(input.orgId);

    if (processed.includes(input.eventId)) {
      return {
        applied: false,
        reason: `Duplicate Stripe event ${input.eventId} already processed.`,
        planId: current.planId,
        status: current.status,
      };
    }

    if (input.eventCreated < current.lastEventCreated) {
      return {
        applied: false,
        reason: `Out-of-order Stripe event (${input.eventCreated} < ${current.lastEventCreated}) ignored.`,
        planId: current.planId,
        status: current.status,
      };
    }

    const updated: CompanyBillingState = {
      orgId: input.orgId,
      planId: input.planId,
      status: input.status,
      lastEventCreated: input.eventCreated,
      updatedAt: new Date().toISOString(),
    };
    await this.ctx.storage.put(STORAGE_BILLING_STATE_KEY, updated);
    await this.ctx.storage.put(
      STORAGE_PROCESSED_STRIPE_EVENTS_KEY,
      [input.eventId, ...processed].slice(0, 500),
    );
    return {
      applied: true,
      reason: `Updated plan to ${updated.planId} (${updated.status}).`,
      planId: updated.planId,
      status: updated.status,
    };
  }

  async registerStripeCheckoutSession(
    record: StripeCheckoutRecord,
  ): Promise<void> {
    const map =
      (await this.ctx.storage.get<Record<string, StripeCheckoutRecord>>(
        STORAGE_STRIPE_SESSIONS_KEY,
      )) ?? {};
    map[record.sessionId] = record;
    await this.ctx.storage.put(STORAGE_STRIPE_SESSIONS_KEY, map);
  }

  async lookupStripeCheckoutSession(
    sessionId: string,
  ): Promise<StripeCheckoutRecord | null> {
    const map =
      (await this.ctx.storage.get<Record<string, StripeCheckoutRecord>>(
        STORAGE_STRIPE_SESSIONS_KEY,
      )) ?? {};
    return map[sessionId] ?? null;
  }
}

/**
 * Resolve the signed-in user's UserState Durable Object stub strictly from
 * the verified TenantContext (`org:<orgId>:user:<userId>`), never from tool input.
 */
export function getUserStateStub(
  workerEnv: Pick<Env, "USER_STATE">,
  ctx: Pick<TenantContext, "orgId" | "userId">,
): DurableObjectStub<UserState> {
  const name = tenantObjectName(ctx, "user");
  const id = workerEnv.USER_STATE.idFromName(name);
  return workerEnv.USER_STATE.get(id);
}

export async function enforceWriteRateLimit(
  workerEnv: Pick<Env, "USER_STATE">,
  ctx: Pick<TenantContext, "orgId" | "userId">,
): Promise<
  | { ok: true; rateLimit: RateLimitResult }
  | {
      ok: false;
      response: {
        isError: true;
        content: Array<{ type: "text"; text: string }>;
        structuredContent: Record<string, unknown>;
      };
    }
> {
  const stub = getUserStateStub(workerEnv, ctx);
  const result = await stub.checkAndConsumeWriteRateLimit();
  if (result.allowed) {
    return { ok: true, rateLimit: result };
  }

  return {
    ok: false,
    response: {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: `Rate limit exceeded: at most ${result.limit} write-tool calls per minute per user. Please wait ${result.retryAfterSeconds} second(s) (until ${result.resetAt}) and try again.`,
        },
      ],
      structuredContent: {
        status: 429,
        error: "rate_limited",
        limit: result.limit,
        remaining: 0,
        retryAfterSeconds: result.retryAfterSeconds,
        resetAt: result.resetAt,
      },
    },
  };
}
