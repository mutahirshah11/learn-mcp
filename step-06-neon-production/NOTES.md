https://learn-mcp-step-06.mutahirhps.workers.dev/mcp

# Step 06: Production Data Tools on Neon — Hyperdrive, Writes, and Row-Level Security

## Summary

Upgraded the Step 05 sales MCP server for production multi-tenant workloads:
- **Cloudflare Hyperdrive + `pg` driver** (`src/db.ts`) for pooled Postgres connections across concurrent Worker requests, with **Hyperdrive query caching disabled** (`--caching-disabled=true`).
- **Two database roles** (`0005_rls_and_roles.sql`): owner role runs migrations (`npm run db:migrate`); least-privilege `stockroom_connector` role (no DDL, no `TRUNCATE`, `NOBYPASSRLS`) serves runtime tool calls.
- **Forced Row-Level Security** (`ENABLE` + `FORCE ROW LEVEL SECURITY`) on all five business tables (`customers`, `categories`, `products`, `orders`, `order_items`), with `USING` and `WITH CHECK` policies bound to `NULLIF(current_setting('app.tenant_id', true), '')` so queries fail closed when no tenant is set.
- **Single tenant transaction helper (`forTenant`)**: opens a transaction, executes `SELECT set_config('app.tenant_id', $1, true)` from the verified OAuth token, runs the tool's queries, and commits (or rolls back).
- **Production tools (`src/sales-production.ts`):**
  - `list_orders`: filters (`startDate`, `endDate`, `customerId`, `productSku`, `status`) + base64 cursor pagination (max 25 rows per page).
  - `get_sales_summary`: compact rollups by `month`, `product`, or `customer`.
  - `create_order`: strict Zod validation, transactional header + line inserts, snapshots `products.unit_price` into `order_items.unit_price`.

## Why Hyperdrive Query Caching Must Be Off

Hyperdrive's query cache keys responses by SQL text and parameters — it does **not** key by Postgres session settings like `app.tenant_id` set via `set_config()`. With caching enabled, Company B executing the same parameterized query could receive a cached response originally computed for Company A (Book Lesson 19.9). Creating the Hyperdrive config with `--caching-disabled=true` keeps connection pooling fast while eliminating cross-tenant cache leaks.

## Closing the Gaps Outside RLS (Book Lesson 19.10)

1. **Company in every key:** All PKs and FKs include `org_id` (`0004_3nf_sales.sql`).
2. **Identical "not found" errors:** `create_order` returns the exact same not-found message whether a customer or SKU does not exist or belongs to another company.
3. **No `BYPASSRLS`:** `stockroom_connector` is created with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`.
4. **No `TRUNCATE`:** `REVOKE TRUNCATE` on all five business tables (RLS does not apply to `TRUNCATE`).
5. **No unsafe functions/views:** Default function `EXECUTE` revoked for `stockroom_connector`; no `SECURITY DEFINER` functions or non-`security_invoker` views exposed.
6. **Hyperdrive query caching off:** `--caching-disabled=true`.
7. **No business rows in logs or errors:** Tool catch blocks return generic recoverable error text without dumping raw database rows.

## Data Matrix & Planted Bug Verification (Book Lesson 19.12)

- Automated suite (`test/rls-matrix.test.ts`): verifies all 5 tables fail closed without `app.tenant_id`, block cross-tenant reads/writes, and catches all 3 planted bugs:
  1. Missing `WHERE org_id = $1` clause (still isolated by RLS `USING`)
  2. Policy missing `WITH CHECK` (caught when cross-tenant insert is attempted)
  3. Query run outside `forTenant` (fails closed with 0 rows)
- Live Neon verification script: `npm run db:verify-rls`

## Setup & Verification Notes

- Neon branch `step-06` created from `step-05`, migration `0005_rls_and_roles.sql` applied, live RLS verified via `npm run db:verify-rls` (`PASS: Fail-closed` + `PASS: Cross-tenant read & write isolation`), and Hyperdrive `stockroom-step-06` (`614c0611152d46e2b6654163877ca1ee`, `--caching-disabled=true`) bound (`viaHyperdrive: true`).
- Screenshots committed: `claude.png`, `claude-2.png`, `claude-3.png`, `chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`, `chatgpt-4.png` (showing cursor pagination, monthly sales summary, and transactional order creation in Claude and ChatGPT).

## Reflection
- **What I learned:** Defense in depth with a least-privilege `stockroom_connector` role (`NOBYPASSRLS`), `FORCE ROW LEVEL SECURITY`, and per-transaction `set_config('app.tenant_id', ...)`.
- **What was hard and how I got past it:** Making sure missing IDs and another company's IDs return identical not-found errors so callers cannot probe tenant data; adding RLS matrix tests verified fail-closed isolation.
- **What I will learn next on my own:** Supporting both shared-tier and enterprise-dedicated Neon databases behind a single tenant router in Step 07.
