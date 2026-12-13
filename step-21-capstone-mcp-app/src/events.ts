import { forTenant, type SqlQueryFn } from "./db.js";
import type { TenantContext } from "./tenant.js";

export type InventoryEventType =
  | "stock.low"
  | "po.approved"
  | "delivery.received";

export interface InventoryEventRecord {
  id: string;
  eventType: InventoryEventType;
  payload: Record<string, string | number | boolean | null>;
  deliveryStatus: string;
  createdAt: string;
}

export interface EventSubscriptionRecord {
  id: string;
  eventTypes: InventoryEventType[];
  mode: "poll" | "webhook";
  webhookUrl: string | null;
  createdAt: string;
}

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^169\.254\./,
  /^0\.0\.0\.0$/,
  /^::1$/,
  /^\[::1\]$/,
  /\.local$/i,
  /\.internal$/i,
];

/**
 * SSRF guard for webhook subscriptions: require HTTPS on a public hostname.
 */
export function validateWebhookUrl(raw: string): { ok: true; url: string } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: "Invalid webhook URL syntax." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "Webhook URL must use HTTPS." };
  }
  const host = parsed.hostname.toLowerCase();
  if (PRIVATE_HOST_PATTERNS.some((re) => re.test(host))) {
    return { ok: false, reason: `Webhook host "${host}" is blocked (private/loopback SSRF protection).` };
  }
  return { ok: true, url: parsed.toString() };
}

/**
 * Record an inventory event inside an existing tenant-scoped SQL transaction
 * (transactional outbox pattern).
 */
export async function recordEventInTx(
  query: SqlQueryFn,
  orgId: string,
  eventType: InventoryEventType,
  payload: Record<string, string | number | boolean | null>,
): Promise<{ eventId: string; eventType: InventoryEventType }> {
  const eventId = `evt_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  await query(
    `INSERT INTO event_outbox (id, organization_id, event_type, payload, delivery_status)
     VALUES ($1, $2, $3, $4::jsonb, 'recorded')`,
    [eventId, orgId, eventType, JSON.stringify(payload)],
  );
  return { eventId, eventType };
}

export async function subscribeEvents(
  workerEnv: Env,
  ctx: TenantContext,
  input: {
    eventTypes: InventoryEventType[];
    mode: "poll" | "webhook";
    webhookUrl?: string;
  },
): Promise<EventSubscriptionRecord> {
  let safeUrl: string | null = null;
  if (input.mode === "webhook") {
    if (!input.webhookUrl) {
      throw new Error("webhookUrl is required when mode is 'webhook'.");
    }
    const check = validateWebhookUrl(input.webhookUrl);
    if (!check.ok) {
      throw new Error(check.reason);
    }
    safeUrl = check.url;
  }

  const subId = `sub_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const rows = await forTenant(workerEnv, ctx, async (query) =>
    query<{
      id: string;
      event_types: InventoryEventType[];
      mode: "poll" | "webhook";
      webhook_url: string | null;
      created_at: string;
    }>(
      `INSERT INTO event_subscriptions (id, organization_id, event_types, mode, webhook_url, created_by)
       VALUES ($1, $2, $3::text[], $4, $5, $6)
       RETURNING id, event_types, mode, webhook_url, created_at::text`,
      [subId, ctx.orgId, input.eventTypes, input.mode, safeUrl, ctx.userId],
    ),
  );

  const row = rows[0]!;
  return {
    id: row.id,
    eventTypes: row.event_types,
    mode: row.mode,
    webhookUrl: row.webhook_url,
    createdAt: row.created_at,
  };
}

export async function listRecentEvents(
  workerEnv: Env,
  ctx: TenantContext,
  input: { eventType?: InventoryEventType; limit?: number } = {},
): Promise<InventoryEventRecord[]> {
  const limit = Math.min(Math.max(input.limit ?? 15, 1), 50);
  const rows = await forTenant(workerEnv, ctx, async (query) => {
    if (input.eventType) {
      return query<{
        id: string;
        event_type: InventoryEventType;
        payload: Record<string, string | number | boolean | null>;
        delivery_status: string;
        created_at: string;
      }>(
        `SELECT id, event_type, payload, delivery_status, created_at::text
         FROM event_outbox
         WHERE event_type = $1
         ORDER BY created_at DESC
         LIMIT $2`,
        [input.eventType, limit],
      );
    }
    return query<{
      id: string;
      event_type: InventoryEventType;
      payload: Record<string, string | number | boolean | null>;
      delivery_status: string;
      created_at: string;
    }>(
      `SELECT id, event_type, payload, delivery_status, created_at::text
       FROM event_outbox
       ORDER BY created_at DESC
       LIMIT $1`,
      [limit],
    );
  });

  return rows.map((r) => ({
    id: r.id,
    eventType: r.event_type,
    payload: r.payload,
    deliveryStatus: r.delivery_status,
    createdAt: r.created_at,
  }));
}
