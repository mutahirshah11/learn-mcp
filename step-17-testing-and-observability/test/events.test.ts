import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import authMigrationSql from "../migrations/0001_better_auth.sql?raw";
import tenantMigrationSql from "../migrations/0002_tenant_registry.sql?raw";
import {
  buildOrderCreatedEvent,
  buildSalesThresholdEvent,
  getCompanyEventsStub,
  processEventQueueMessage,
  validateWebhookUrl,
} from "../src/events.js";
import type { TenantContext } from "../src/tenant.js";

const orgACtx: TenantContext = {
  orgId: "org_events_a",
  orgName: "Lahore Wholesale",
  userId: "user_a",
  userEmail: "a@lahore.pk",
  userName: "Admin A",
  role: "admin",
  tier: "shared",
  dbBinding: "HYPERDRIVE",
};

const orgBCtx: TenantContext = {
  orgId: "org_events_b",
  orgName: "Karachi Foods",
  userId: "user_b",
  userEmail: "b@karachi.pk",
  userName: "Admin B",
  role: "admin",
  tier: "shared",
  dbBinding: "HYPERDRIVE",
};

async function applyAuthMigrations(): Promise<void> {
  for (const raw of [authMigrationSql, tenantMigrationSql]) {
    const withoutComments = raw
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n");
    const statements = withoutComments
      .split(/;\s*(?:\r?\n|$)/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    for (const sql of statements) {
      await env.DB.prepare(sql).run();
    }
  }
}

describe("Step 15: MCP Events, Tenant Isolation, Deduplication & SSRF Protection", () => {
  beforeAll(async () => {
    await applyAuthMigrations();
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT OR IGNORE INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
         VALUES (?, ?, ?, 1, ?, ?)`,
      ).bind("user_a", "Admin A", "a@lahore.pk", now, now),
      env.DB.prepare(
        `INSERT OR IGNORE INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
         VALUES (?, ?, ?, 1, ?, ?)`,
      ).bind("user_removed", "Removed Staff", "removed@lahore.pk", now, now),
      env.DB.prepare(
        `INSERT OR IGNORE INTO "organization" ("id", "name", "slug", "createdAt")
         VALUES (?, ?, ?, ?)`,
      ).bind("org_events_a", "Lahore Wholesale", "lahore-ev", now),
      env.DB.prepare(
        `INSERT OR IGNORE INTO "member" ("id", "organizationId", "userId", "role", "createdAt")
         VALUES (?, ?, ?, ?, ?)`,
      ).bind("mem_ev_a", "org_events_a", "user_a", "admin", now),
    ]);
  });

  it("builds small, actionable order.created and sales.threshold_reached payloads with tenant envelopes", () => {
    const orderEvt = buildOrderCreatedEvent(orgACtx, {
      orderId: "ORD-12345678",
      orderDate: "2026-12-08",
      orderTotal: 1450.5,
      lineCount: 2,
      customerName: "Lahore Traders",
    });
    expect(orderEvt.eventId).toMatch(/^evt_/);
    expect(orderEvt.eventType).toBe("order.created");
    expect(orderEvt.tenant.orgId).toBe("org_events_a");
    expect("orderId" in orderEvt.payload && orderEvt.payload.orderId).toBe("ORD-12345678");
    expect(orderEvt.followUp.recommendedTool).toBe("list_orders");

    const thresholdEvt = buildSalesThresholdEvent(orgACtx, {
      month: "2026-12",
      monthlyTotal: 25000,
      threshold: 20000,
      currency: "PKR",
    });
    expect(thresholdEvt.eventType).toBe("sales.threshold_reached");
    expect(thresholdEvt.followUp.recommendedTool).toBe("generate_sales_report");
  });

  it("isolates events and subscriptions strictly per company", async () => {
    const stubA = getCompanyEventsStub(env, orgACtx.orgId);
    const stubB = getCompanyEventsStub(env, orgBCtx.orgId);

    const evtA = buildOrderCreatedEvent(orgACtx, {
      orderId: "ORD-A001",
      orderDate: "2026-12-08",
      orderTotal: 990,
      lineCount: 1,
      customerName: "Lahore Traders",
    });
    await stubA.recordDomainEvent(evtA);
    await stubA.upsertEventSubscription({
      orgId: orgACtx.orgId,
      userId: orgACtx.userId,
      eventTypes: ["order.created"],
      deliveryMode: "poll",
      webhookUrl: null,
    });

    const eventsA = await stubA.listRecentEvents({ limit: 10 });
    const eventsB = await stubB.listRecentEvents({ limit: 10 });
    expect(eventsA.some((e) => e.eventId === evtA.eventId)).toBe(true);
    expect(eventsB.some((e) => e.eventId === evtA.eventId)).toBe(false);

    const subsB = await stubB.listEventSubscriptions(orgBCtx.orgId);
    expect(subsB.length).toBe(0);
  });

  it("ignores duplicate event deliveries by eventId", async () => {
    const stubA = getCompanyEventsStub(env, orgACtx.orgId);
    const evt = buildOrderCreatedEvent(orgACtx, {
      orderId: "ORD-DEDUP",
      orderDate: "2026-12-08",
      orderTotal: 500,
      lineCount: 1,
      customerName: "Lahore Traders",
    });

    const first = await stubA.recordDomainEvent(evt);
    const second = await stubA.recordDomainEvent(evt);
    expect(first.recorded).toBe(true);
    expect(first.duplicate).toBe(false);
    expect(second.recorded).toBe(false);
    expect(second.duplicate).toBe(true);

    const dispatch1 = await processEventQueueMessage(env, {
      kind: "domain_event",
      event: evt,
    });
    const dispatch2 = await processEventQueueMessage(env, {
      kind: "domain_event",
      event: evt,
    });
    expect(dispatch1.skippedDuplicates).toBe(false);
    expect(dispatch2.skippedDuplicates).toBe(true);
  });

  it("blocks SSRF webhook URLs (http, localhost, private/metadata IPs, IPv6)", () => {
    const blocked = [
      "http://hooks.example.com/events",
      "https://localhost/hook",
      "https://127.0.0.1/hook",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.5/internal",
      "https://192.168.1.10/admin",
      "https://172.16.0.2/secret",
      "https://[::1]/hook",
      "https://user:pass@hooks.example.com/hook",
    ];
    for (const url of blocked) {
      expect(validateWebhookUrl(url).ok, `Expected blocked: ${url}`).toBe(false);
    }

    const valid = validateWebhookUrl("https://hooks.example.com/stockroom");
    expect(valid.ok).toBe(true);
  });

  it("re-checks live membership before webhook delivery and uses redirect: manual", async () => {
    const stubA = getCompanyEventsStub(env, orgACtx.orgId);
    await stubA.upsertEventSubscription({
      orgId: orgACtx.orgId,
      userId: "user_a",
      eventTypes: ["order.created"],
      deliveryMode: "webhook",
      webhookUrl: "https://hooks.example.com/active-member",
    });
    await stubA.upsertEventSubscription({
      orgId: orgACtx.orgId,
      userId: "user_removed",
      eventTypes: ["order.created"],
      deliveryMode: "webhook",
      webhookUrl: "https://hooks.example.com/removed-member",
    });

    const deliveredCalls: Array<{ url: string; redirect?: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      deliveredCalls.push({
        url: String(input),
        redirect: init?.redirect,
      });
      return new Response("ok", { status: 200 });
    };

    const evt = buildOrderCreatedEvent(orgACtx, {
      orderId: "ORD-HOOK-1",
      orderDate: "2026-12-08",
      orderTotal: 750,
      lineCount: 1,
      customerName: "Lahore Traders",
    });

    const result = await processEventQueueMessage(
      env,
      { kind: "domain_event", event: evt },
      mockFetch,
    );
    expect(result.delivered).toBe(1);
    expect(result.revokedSubscribers).toBe(1);
    expect(deliveredCalls).toHaveLength(1);
    expect(deliveredCalls[0]?.url).toBe("https://hooks.example.com/active-member");
    expect(deliveredCalls[0]?.redirect).toBe("manual");
  });
});
