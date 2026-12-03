import { DurableObject } from "cloudflare:workers";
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
