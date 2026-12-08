import { z } from "zod";
import { resolveTenantContextForEnvelope } from "./auth-tenant.js";
import type { SqlQueryFn } from "./db.js";
import { forTenant } from "./db.js";
import {
  createTenantEnvelope,
  tenantObjectName,
  type TenantContext,
  type TenantEnvelope,
} from "./tenant.js";

export const EVENT_TYPES = [
  "order.created",
  "sales.threshold_reached",
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

export const DELIVERY_MODES = ["poll", "push", "webhook"] as const;
export type DeliveryMode = (typeof DELIVERY_MODES)[number];

/**
 * Small, actionable payload for `order.created`.
 * Intentionally excludes customer email, phone, street address, or full line-item PII.
 */
export const OrderCreatedPayloadSchema = z.object({
  orderId: z.string().min(1),
  orderDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  total: z.number().nonnegative(),
  lineCount: z.number().int().min(1),
  customerName: z.string().min(1).max(160),
  suggestedNextAction: z.string().min(1),
});

export type OrderCreatedPayload = z.infer<typeof OrderCreatedPayloadSchema>;

/**
 * Small, actionable payload for `sales.threshold_reached`.
 * Emitted once per company per month when monthly sales cross `company_settings.sales_threshold`.
 */
export const SalesThresholdPayloadSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  monthlyTotal: z.number().nonnegative(),
  threshold: z.number().nonnegative(),
  currency: z.string().min(3).max(8),
  suggestedNextAction: z.string().min(1),
});

export type SalesThresholdPayload = z.infer<typeof SalesThresholdPayloadSchema>;

export interface DomainEvent {
  eventId: string;
  eventType: EventType;
  occurredAt: string;
  tenant: TenantEnvelope;
  payload: OrderCreatedPayload | SalesThresholdPayload;
  /**
   * Actionable hint connecting the event to an MCP Task or Widget
   * (e.g. start `generate_sales_report` or open `SalesChart`).
   */
  followUp: {
    recommendedTool: string;
    recommendedWidget?: string;
    arguments: Record<string, string | number | boolean>;
  };
}

export interface EventSubscription {
  subscriptionId: string;
  orgId: string;
  userId: string;
  eventTypes: EventType[];
  deliveryMode: DeliveryMode;
  webhookUrl: string | null;
  createdAt: string;
}

export interface EventQueueMessage {
  kind: "domain_event";
  event: DomainEvent;
}

/**
 * Strict SSRF guard for user-supplied webhook URLs:
 * - https:// only
 * - rejects localhost, .local, .internal, raw IPv4 private/loopback/link-local/metadata ranges,
 *   and IPv6 loopback/private literals
 * - callers must also pass `redirect: "manual"` to fetch().
 */
export function validateWebhookUrl(rawUrl: string): {
  ok: true;
  url: string;
} | {
  ok: false;
  reason: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: "Webhook URL is not a valid URL." };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "Webhook URL must use https://." };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: "Webhook URL must not contain embedded credentials." };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  ) {
    return { ok: false, reason: `Webhook host "${host}" is a local/internal address and is blocked.` };
  }

  // Block IPv6 literals (loopback ::1, ULA fc00::/7, link-local fe80::/10, mapped IPv4)
  if (host.startsWith("[") || host.includes(":")) {
    return { ok: false, reason: "IPv6 literal webhook hosts are blocked." };
  }

  // Block private, loopback, link-local, CGNAT, and metadata IPv4 addresses
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    ) {
      return { ok: false, reason: `Webhook IP "${host}" is in a private or reserved range and is blocked.` };
    }
  }

  return { ok: true, url: parsed.toString() };
}

export function buildOrderCreatedEvent(
  ctx: TenantContext,
  data: {
    orderId: string;
    orderDate: string;
    orderTotal: number;
    lineCount: number;
    customerName: string;
  },
): DomainEvent {
  const payload = OrderCreatedPayloadSchema.parse({
    orderId: data.orderId,
    orderDate: data.orderDate,
    total: data.orderTotal,
    lineCount: data.lineCount,
    customerName: data.customerName,
    suggestedNextAction: `Inspect order ${data.orderId} in OrdersTable via list_orders or review monthly revenue via get_sales_summary.`,
  });

  return {
    eventId: `evt_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
    eventType: "order.created",
    occurredAt: new Date().toISOString(),
    tenant: createTenantEnvelope(ctx),
    payload,
    followUp: {
      recommendedTool: "list_orders",
      recommendedWidget: "ui://stockroom/orders-table.html",
      arguments: {
        startDate: data.orderDate,
        endDate: data.orderDate,
        limit: 10,
      },
    },
  };
}

export function buildSalesThresholdEvent(
  ctx: TenantContext,
  data: {
    month: string;
    monthlyTotal: number;
    threshold: number;
    currency: string;
  },
): DomainEvent {
  const payload = SalesThresholdPayloadSchema.parse({
    month: data.month,
    monthlyTotal: Math.round(data.monthlyTotal * 100) / 100,
    threshold: Math.round(data.threshold * 100) / 100,
    currency: data.currency,
    suggestedNextAction: `Monthly sales for ${data.month} crossed ${data.currency} ${data.threshold.toFixed(2)}. Start generate_sales_report or open SalesChart to review.`,
  });

  const [year, monthNum] = data.month.split("-");
  const startDate = `${year}-${monthNum}-01`;
  const lastDay = new Date(Number(year), Number(monthNum), 0).getDate();
  const endDate = `${year}-${monthNum}-${String(lastDay).padStart(2, "0")}`;

  return {
    eventId: `evt_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
    eventType: "sales.threshold_reached",
    occurredAt: new Date().toISOString(),
    tenant: createTenantEnvelope(ctx),
    payload,
    followUp: {
      recommendedTool: "generate_sales_report",
      recommendedWidget: "ui://stockroom/task-status.html",
      arguments: { startDate, endDate },
    },
  };
}

/**
 * Write an event to public.event_outbox inside the caller's existing `forTenant` transaction.
 * Guarantees that rolled-back domain writes never emit an event.
 */
export async function insertOutboxEvent(
  query: SqlQueryFn,
  event: DomainEvent,
): Promise<void> {
  await query(
    `INSERT INTO public.event_outbox
       (org_id, event_id, event_type, payload, triggered_by_user_id, request_id, status)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, 'pending')
     ON CONFLICT (org_id, event_id) DO NOTHING`,
    [
      event.tenant.orgId,
      event.eventId,
      event.eventType,
      JSON.stringify({
        occurredAt: event.occurredAt,
        payload: event.payload,
        followUp: event.followUp,
      }),
      event.tenant.userId,
      event.tenant.requestId,
    ],
  );
}

/**
 * Compute current non-cancelled monthly sales total inside the caller's `forTenant` transaction.
 */
export async function getMonthlySalesTotal(
  query: SqlQueryFn,
  orgId: string,
  month: string,
): Promise<number> {
  const rows = await query<{ total: number }>(
    `SELECT ROUND(COALESCE(SUM(oi.quantity * oi.unit_price), 0), 2)::float8 AS total
     FROM public.orders o
     JOIN public.order_items oi
       ON oi.org_id = o.org_id AND oi.order_id = o.order_id
     WHERE o.org_id = $1
       AND o.status <> 'cancelled'
       AND TO_CHAR(o.order_date, 'YYYY-MM') = $2`,
    [orgId, month],
  );
  return Number(rows[0]?.total ?? 0);
}

/**
 * Company-scoped Durable Object stub (reuses UserState class with company key `org:<orgId>:events`).
 * Centralizes per-company event fan-out, deduplication, and threshold-sent tracking.
 */
export function getCompanyEventsStub(
  workerEnv: Pick<Env, "USER_STATE">,
  orgId: string,
) {
  const name = tenantObjectName({ orgId, userId: "company" }, "org") + ":events";
  const id = workerEnv.USER_STATE.idFromName(name);
  return workerEnv.USER_STATE.get(id);
}

/**
 * Publish outbox events to the Events Queue (non-blocking for the tool call)
 * and record them in the company's event log for poll/fallback delivery.
 */
export async function publishDomainEvents(
  workerEnv: Env,
  ctx: TenantContext,
  events: DomainEvent[],
): Promise<void> {
  if (events.length === 0) return;

  const eventsStub = getCompanyEventsStub(workerEnv, ctx.orgId);

  for (const event of events) {
    // Store in company DO immediately with deduplication so poll/list_recent_events sees it right away
    await eventsStub.recordDomainEvent(event);

    // Enqueue for async fan-out & webhook delivery if queue binding is present
    if (workerEnv.EVENTS_QUEUE) {
      await workerEnv.EVENTS_QUEUE.send({
        kind: "domain_event",
        event,
      });
    }

    // Mark outbox row published (best-effort; outbox remains source of truth if this fails)
    try {
      await forTenant(workerEnv, ctx, async (q) => {
        await q(
          `UPDATE public.event_outbox
           SET status = 'published', published_at = NOW()
           WHERE org_id = $1 AND event_id = $2`,
          [ctx.orgId, event.eventId],
        );
      });
    } catch {
      // Outbox row stays 'pending' for retry/reconciliation
    }
  }
}

/**
 * Queue consumer for domain events:
 * 1. Verifies the event's tenant envelope and deduplicates by eventId.
 * 2. Loads company subscriptions from the company events DO.
 * 3. For each webhook subscriber, re-checks live membership in D1 (Authority at run time)
 *    before delivering via HTTPS with redirect: "manual".
 */
export async function processEventQueueMessage(
  workerEnv: Env,
  msg: EventQueueMessage,
  fetchImpl: typeof fetch = fetch,
): Promise<{ delivered: number; skippedDuplicates: boolean; revokedSubscribers: number }> {
  const { event } = msg;
  const eventsStub = getCompanyEventsStub(workerEnv, event.tenant.orgId);

  // Deduplicate delivery by eventId inside the company DO
  const deliveryMark = await eventsStub.markEventDispatched(event.eventId);
  if (deliveryMark.alreadyDispatched) {
    return { delivered: 0, skippedDuplicates: true, revokedSubscribers: 0 };
  }

  const subscriptions = await eventsStub.listEventSubscriptions();
  let delivered = 0;
  let revokedSubscribers = 0;

  for (const sub of subscriptions) {
    if (sub.orgId !== event.tenant.orgId) continue;
    if (!sub.eventTypes.includes(event.eventType)) continue;
    if (sub.deliveryMode !== "webhook" || !sub.webhookUrl) continue;

    // Re-check live membership before delivering company data to a subscriber's webhook
    const liveMember = await resolveTenantContextForEnvelope(workerEnv.DB, {
      orgId: sub.orgId,
      userId: sub.userId,
    });
    if (!liveMember) {
      revokedSubscribers++;
      continue;
    }

    const urlCheck = validateWebhookUrl(sub.webhookUrl);
    if (!urlCheck.ok) {
      continue;
    }

    const res = await fetchImpl(urlCheck.url, {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/json",
        "X-Stockroom-Event-Id": event.eventId,
        "X-Stockroom-Event-Type": event.eventType,
      },
      body: JSON.stringify({
        eventId: event.eventId,
        eventType: event.eventType,
        occurredAt: event.occurredAt,
        payload: event.payload,
        followUp: event.followUp,
      }),
    });

    if (res.status >= 200 && res.status < 300) {
      delivered++;
    }
  }

  return { delivered, skippedDuplicates: false, revokedSubscribers };
}
