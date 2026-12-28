Live MCP URL: https://learn-mcp-step-15.mutahirhps.workers.dev/mcp

# Step 15: Events (`io.modelcontextprotocol/events`)

## What Was Built
- **Two domain events** with small, actionable payloads (no personal data):
  - `order.created` — emitted inside `create_order`'s transaction with `orderId`, `orderDate`, `total`, `lineCount`, `customerName`, and a `followUp` pointing to `list_orders` (`OrdersTable`).
  - `sales.threshold_reached` — emitted once per company per month when monthly sales cross `company_settings.sales_threshold`, with `followUp` pointing to `generate_sales_report` (`TaskStatus` widget).
- **Transactional Outbox (`db/migrations/0011_events_outbox.sql`)**: `public.event_outbox` with Forced RLS (`org_id = current_setting('app.current_org_id', true)`), written in the same `forTenant` transaction as `create_order` so rolled-back orders never emit events.
- **Queue Delivery (`stockroom-events-step-15`)**: Outbox events publish through a dedicated Cloudflare Queue (`EVENTS_QUEUE`) so slow webhook subscribers never block `create_order`.
- **Subscription & Threshold State Trade-off**:
  - Subscriptions, recent event log, deduplication IDs, and `threshold_months_sent` live in a company-scoped Durable Object (`org:<orgId>:company:events`, reusing `UserState`) rather than scattered across individual per-user DOs.
  - **Trade-off**: One DO per company makes company-wide fan-out (like `sales.threshold_reached`) and once-per-month deduplication atomic without scanning every member's DO, at the cost of storing all members' subscriptions for that company in one object.
- **SSRF & Runtime Authority**:
  - `validateWebhookUrl()` enforces `https://` only, blocks `localhost`, `.local`, `.internal`, IPv6 literals, and private/loopback/metadata IPv4 ranges, and sends webhooks with `redirect: "manual"`.
  - Before delivering to a webhook subscriber, the queue consumer re-checks live membership in D1 (`verifyLiveMembership`) so removed users immediately stop receiving company events.
- **MCP Events Extension & Fallback**:
  - Advertises `io.modelcontextprotocol/events` (`poll`, `push`, `webhook`) and handles `events/subscribe`, `events/unsubscribe`, `events/list_subscriptions`, and `events/poll`.
  - Provides `subscribe_events` and `list_recent_events` fallback tools (both returning `cacheScope: "private"`) for clients without native Events support yet.

## Client Support Status (MCP Extensions Client Matrix)
- **Claude (claude.ai / Claude Desktop):** Native `io.modelcontextprotocol/events` not yet supported — `subscribe_events` and `list_recent_events` fallback tools work end to end.
- **ChatGPT (Plugins / Custom MCP):** Webhook-only / rolling out — `subscribe_events` and `list_recent_events` fallback tools work end to end.

## Project Defence Video
- **Defence video link:** https://drive.google.com/file/d/1VuqFZlI13wxiFobHXaQsCeEAw-ixcOEe/view?usp=drive_link

## Reflection
- **What I learned:** The transactional outbox pattern plus a dedicated Queue and per-company Durable Object cleanly decouples domain writes from event delivery while guaranteeing idempotent, tenant-isolated fan-out.
- **What was hard and how I got past it:** Deciding where company-wide threshold state and per-user subscriptions should live without adding extra DO classes; reusing `UserState` under a company-scoped key (`org:<orgId>:company:events`) kept fan-out atomic while preserving strict tenant isolation.
- **What I will learn next on my own:** How to harden every tool, token, elicitation confirmation, and widget against prompt injection and replay attacks in Step 16.
