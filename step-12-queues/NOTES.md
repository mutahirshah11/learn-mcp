https://learn-mcp-step-12.mutahirhps.workers.dev/mcp

# Step 12 Notes: Background Work with Queues

## Live Server
- **MCP Endpoint:** `https://learn-mcp-step-12.mutahirhps.workers.dev/mcp`
- **OAuth Protected Resource Metadata:** `https://learn-mcp-step-12.mutahirhps.workers.dev/.well-known/oauth-protected-resource`
- **Cloudflare Queues:**
  - Producer & consumer queue: `order-imports` (binding `ORDER_IMPORTS_QUEUE`, `max_batch_size: 10`, `max_retries: 3`)
  - Dead-letter queue: `order-imports-dlq`
- **Neon Branch:** `step-12` (`br-curly-hat-bf46b0b7`, migrated with `0009_bulk_imports.sql` with Forced RLS on `public.imports` and `public.import_rows`). Connected via `CONNECTOR_DATABASE_URL` secret (since the account's 10-Hyperdrive quota is reserved by Steps 06–11).

## Architecture Decisions
- **Producer (`bulk_import_orders`):** Validates CSV header (`customer_id,order_date,sku,quantity`) and size limits (100 KB / 500 rows), inserts a row in `public.imports`, splits rows into batches of 50, wraps every message in `TenantEnvelope` (`orgId`, `userId`, `requestId`), sends to `order-imports`, and returns `importId` immediately.
- **Idempotent Consumer (`queue()` handler):** Deterministic order IDs (`IMP-<importPrefix>-R<rowNumber>`) and `public.import_rows` composite PK `(org_id, import_id, row_number)` with `ON CONFLICT DO NOTHING` ensure at-least-once retries never create duplicate orders or double-count rows.
- **Retry vs. Ack Policy:** Permanent validation errors (bad dates, unknown SKUs/customers) and authorization refusals are recorded in Postgres and `ack()`ed; only unexpected transient DB/network errors call `retry()` (eventually landing in `order-imports-dlq`).
- **Authority at Run Time:** Before processing each batch, the consumer calls `resolveTenantContextForEnvelope(env.DB, msg.envelope)` against D1. If the user was removed mid-import, the import is marked `refused` and remaining batches write zero orders.
- **Looking Ahead (MCP File Uploads Extension):** Today CSV text travels inline through the model's context (capped at 100 KB / 500 rows). Once Claude and ChatGPT support the experimental MCP File Uploads extension, `bulk_import_orders` will return a pre-signed Cloudflare R2 upload URL under an `org:<orgId>:imports/<importId>.csv` key so large files stream directly over HTTPS without passing through the model's context window.
- **Cloudflare Dashboard:** Workers & Pages -> **Queues** -> `order-imports` and `order-imports-dlq` to inspect queue depth, throughput, retries, and dead-lettered messages.

## Reflection
- **What I learned:** Cloudflare Queues decouple heavy CSV imports from tool latency, while carrying a `TenantEnvelope` lets the consumer re-check live D1 membership right before writing.
- **What was hard and how I got past it:** Distinguishing permanent validation/auth refusals (`ack`) from transient DB errors (`retry` -> DLQ); writing dedicated mid-run removal and partial-failure tests verified both paths.
- **What I will learn next on my own:** Orchestrating multi-step durable approval flows with Cloudflare Workflows in Step 13.
