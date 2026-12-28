https://learn-mcp-step-21.mutahirhps.workers.dev/mcp
Staging MCP URL: https://learn-mcp-step-21-staging.mutahirhps.workers.dev/mcp

# Step 21 Capstone: Stockroom Inventory — Architecture, Decisions & Handover

## 1. Product Summary
**Stockroom Inventory** is Stockroom's second product: a multi-tenant, AI-native inventory and purchasing MCP app for small distributors and retailers. Staff and warehouse managers run stock checks, log movements, draft and approve Purchase Orders, and receive deliveries directly inside **Claude** and **ChatGPT**, where the model selects the right React widget from user intent.

---

## 2. Architecture Diagram

```mermaid
flowchart TD
  User["Warehouse Staff / Manager (Claude & ChatGPT)"] -->|OAuth 2.1 + Bearer JWT| Worker["Cloudflare Worker (learn-mcp-step-21)"]
  Worker -->|Verify JWT + live role| D1["Cloudflare D1 (Better Auth + Organizations)"]
  Worker -->|forTenant() + set_config('app.tenant_id')| Neon["Neon Postgres (stockroom_inventory, 3NF + Forced RLS)"]
  Worker -->|org:<orgId>:settings| KV["Cloudflare KV (Company Settings)"]
  Worker -->|org:<orgId>:user:<userId>| DO["Durable Object: UserState (PO Draft + Write Rate Limit)"]
  Worker -->|4 React Widgets| UI["MCP Apps UI: StockTable, ReorderForm, PurchaseOrderCard, InventoryKpiDashboard"]
  Worker -->|Skills + Fallback| Skills["weekly-reorder-review + company_reorder_playbooks (Resource + get_reorder_playbook)"]
  Worker -->|Events + Poll Fallback| Events["event_outbox (stock.low, po.approved, delivery.received) + list_recent_events"]
```

---

## 3. Core Requirements & Chosen Extras (Judgment & Cost Analysis)

### Core Rows (All Implemented)
- **Remote MCP server & tool design:** Stateless `createMcpHandler` + MCP SDK v2 (`@modelcontextprotocol/server`), 23 typed Zod 4 tools (including `list_stock_movements` audit trail showing `recordedBy` for every stock change, plus `FOR UPDATE` row locks on `products` and `purchase_orders`) with annotations and recoverable errors.
- **Sign-in & many companies:** Better Auth OAuth + CIMD + organization plugin on D1, live role re-check on every request. *(Free-plan D1 quota note per `docs/costs-and-cleanup.md`: Cloudflare Workers Free caps accounts at 10 D1 databases, reached at Step 13 while keeping earlier steps live for grading; Stockroom Inventory isolates all business data in a dedicated `stockroom_inventory` Neon database under Forced RLS, separate production and staging KV namespaces `f4b4183f...` / `59808f57...`, and `org:<orgId>:user:<userId>` Durable Objects.)*
- **Tenant isolation everywhere:** Shared 3NF tables with `ENABLE` + `FORCE ROW LEVEL SECURITY` bound to `app.tenant_id`, composite foreign keys `(organization_id, id)`, tenant-scoped KV keys and DO names, and live cross-tenant verification (`scripts/verify-rls-live.mjs`) across 2 seeded companies (`org_7e6d8b8779bc` & `org_beta_distributors`).
- **3NF Business data:** `suppliers`, `products`, `stock_movements`, `purchase_orders`, `purchase_order_items` in a dedicated `stockroom_inventory` Neon database.
- **Screens in chat (Generative UI):** 4 self-contained React widgets (`StockTable`, `ReorderForm`, `PurchaseOrderCard`, `InventoryKpiDashboard`) using `@modelcontextprotocol/ext-apps` (light & dark themes).
- **Security hardening:** Threat model in `SECURITY.md`, HMAC-SHA256 sealed 2-step confirmation on `cancel_purchase_order`, `<untrusted_data>` prompt-injection boundary on supplier/PO notes, SSRF-safe webhook validator, secret redaction, JSON audit logs.
- **Proven, observable & production-ready:** Vitest Workers-runtime suite, 25-prompt eval harness (`evals/prompts.json`, `evals/results.md`), `scripts/check-architecture.mjs`, Workers Logs & Traces, staging + production deploys, CI workflow (`.github/workflows/step-21-ci.yml`), and `RELEASE_CHECKLIST.md`.
- **Pricing & client validation:** Documented in `CLIENT.md` ($99/mo per company vs ~$1.35/mo COGS).

### Chosen Extras (3 Extras — Justified by Client Need)

1. **Durable Objects — Per-User Purchase Order Draft & Write Rate Limit**
   - *Client need:* Warehouse clerks build a Purchase Order across several chat turns while walking the aisles and cannot lose draft items between messages; write rate limits prevent runaway loops from spamming POs.
   - *Why simpler isn't enough:* Workers memory disappears between requests, and Workers KV is eventually consistent (two quick `add_to_po_draft` calls can overwrite each other).
   - *Running cost:* ~$0.10/month per company (~2,000 DO requests + tiny SQLite draft table).
   - *Fallback:* Direct `create_purchase_order` and `open_reorder_form` still work in a single turn.

2. **Skills over MCP — `weekly-reorder-review` + Per-Company Reorder Playbook**
   - *Client need:* Every distributor has its own approval thresholds (e.g., $500 manager sign-off) and safety-stock rules that must stay private to that company.
   - *Why simpler isn't enough:* Hardcoding rules in tool descriptions leaks one company's policy to others and requires a redeploy whenever a manager tweaks a threshold.
   - *Running cost:* $0 extra (stored in existing Neon `company_reorder_playbooks` table under RLS).
   - *Fallback:* Served both as MCP Resources (`skill://stockroom/weekly-reorder-review`, `skill://stockroom/company-playbook`) AND via the plain `get_reorder_playbook` tool for clients that do not auto-load Skills yet.

3. **Events — `stock.low`, `po.approved`, `delivery.received`**
   - *Client need:* Managers want immediate visibility when stock drops below reorder point, when a PO is approved, or when a truck delivery is checked in.
   - *Why simpler isn't enough:* Without a transactional outbox, events can be lost if a request crashes after updating stock, and staff have to manually re-query every SKU.
   - *Running cost:* $0 extra (transactional `event_outbox` table in Neon; no separate Cloudflare Queue needed at SMB volume).
   - *Fallback:* `list_recent_events` tool lets any client (Claude or ChatGPT) poll recent events even before native MCP Events push rolls out.

### Extras Intentionally Left Out (1 Line Each)
- **Company SSO (`@better-auth/sso`):** SMB distributors use email/password sign-in and do not run Okta/Entra ID yet.
- **Enterprise dedicated database:** Pilot distributors share Neon tables cleanly under Forced RLS; a dedicated DB adds $19+/mo per tenant with no current buyer asking for it.
- **Search by meaning (`pgvector` + Workers AI):** Stockroom Inventory answers structured stock/supplier/PO queries, not unstructured policy PDFs, so parameterized SQL is faster and exact.
- **Background work (Cloudflare Queues):** Pilot clients manage ~50–200 SKUs and do not run 10,000-row bulk CSV imports yet.
- **Multi-step waiting jobs (Cloudflare Workflows) & MCP Tasks:** PO approval is modeled cleanly as a `pending_approval -> approved -> received` state machine in Neon without paying for durable workflow orchestration.
- **Self-serve Stripe billing:** Stockroom invoices pilot B2B distributors monthly rather than running self-serve credit-card checkout.
- **Directory listing (`DISTRIBUTION.md`):** Stockroom Inventory is sold directly to existing Stockroom distributors first before public marketplace distribution.
- **Reference data resources (full product catalog resource):** `list_stock` and `list_suppliers` already return filtered, tenant-scoped data with a live UI widget, avoiding stale full-catalog dumps in context.

---

## 4. Setup Steps for a New Client
1. Clone `step-21-capstone-mcp-app/`, run `npm install`, copy `.dev.vars.example` to `.dev.vars`, and set `BETTER_AUTH_SECRET`, `CONFIRMATION_SECRET`, and `DATABASE_URL` (pointing to a dedicated `stockroom_inventory` Neon database).
2. Run `npm run db:migrate && npm run db:seed` to create the 3NF schema, Forced RLS policies, and seed data.
3. Run `npm run build:widgets && npm run typecheck && npm run check:arch && npm test && npm run evals`.
4. Deploy with `npm run deploy:staging` and `npm run deploy:production`, upload secrets via `wrangler secret put`, and connect `https://<worker>/mcp` in Claude and ChatGPT.

---

## 5. Known Limits & Fallbacks
- **Skills & Events client support:** Where Claude or ChatGPT do not yet push MCP Events or auto-load Skills, `get_reorder_playbook` and `list_recent_events` provide full functionality via standard MCP tools.
- **Rate limit:** Write tools are capped at 20 calls/minute per user in `UserState` DO to prevent runaway agent loops.

---

## 6. Three-Minute Client Demo Script
- **0:00–0:40 (Executive Overview):** Ask *"Give me an executive overview of our warehouse inventory health."* -> `InventoryKpiDashboard` appears showing stock value, 4 low-stock alerts, pending POs, and category value bars.
- **0:40–1:25 (Low-Stock Triage & Playbook):** Ask *"Run our weekly reorder review and show low-stock items."* -> `get_reorder_playbook` loads the company's private $500 approval rule; `StockTable` opens with low-stock badges.
- **1:25–2:15 (Draft -> PO -> Manager Approval):** Add `TEA-1KG` to the PO draft (`add_to_po_draft`), submit it (`submit_po_draft`) -> `PurchaseOrderCard` appears (`pending_approval`), click **Approve PO** -> status flips to `approved` and emits `po.approved`.
- **2:15–3:00 (Delivery & Safety):** Mark `PO-2026-002` received (`receive_delivery`) -> stock increments atomically and emits `delivery.received`; demonstrate 2-step confirmation refusal on `cancel_purchase_order` with wrong phrase.

---

## 7. Pricing Summary
- **$99/month per company** + **$500 one-time onboarding** (COGS ~$1.35/month/company on Cloudflare Workers + DO + Neon shared RLS; full breakdown in `CLIENT.md`).

---

## 8. Video Links
- **3-minute client demo video:** https://drive.google.com/file/d/1u9deXM1khyMgIijnjyP0ug40EjXbk-JU/view?usp=sharing
- **Project defence video (≤10 minutes):** https://drive.google.com/file/d/1_JNUO9jalcQ2uXe6o0kqGq3wF1OwgA3l/view?usp=drive_link

---

## 9. Required Reading: Sell the Work, Not the Software
After reading *Sell the work, not the software* and the three pages following it, the first service I would sell is an **Automated Weekly Inventory & Reorder Operations Service** for small-to-medium wholesale distributors in Pakistan and the GCC (distributors carrying 50–500 fast-moving grocery or pharmacy SKUs who currently lose sales to stockouts and manual Excel tracking). Instead of pitching "an MCP server with Neon and Cloudflare," I would sell the measurable outcome — **zero silent stockouts on top-20 SKUs and every weekly supplier PO drafted and ready for 2-minute manager approval** — priced at **$150 per month per warehouse (or $35 per completed weekly reorder cycle)**, backed by Stockroom Inventory running in the Claude/ChatGPT apps they already use.

---

## 10. Reflection
- **What I learned:** Designing a capstone from a brief taught me that judgment — picking only the 3 Extras a distributor genuinely needs and leaving out 8 unnecessary ones — makes the system simpler, cheaper to run, and easier for a client to trust.
- **What was hard and how I got past it:** Keeping the new product 100% clean of legacy sales code while reusing Better Auth + D1 + multi-tenant patterns required carefully stripping unused bindings (`AI`, Queues, Workflows, Stripe) and verifying with `scripts/check-architecture.mjs` and `scripts/verify-rls-live.mjs` that every table and key is strictly tenant-scoped.
- **What I will learn next on my own:** Next I will study the CCDV-F exam blueprint in Steps 22–24 and explore adding barcode-scan photo input to Stockroom Inventory's `record_stock_movement` flow for real warehouse clerks.
