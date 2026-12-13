# Client Validation & Handover — Stockroom Inventory

**Client:** Al-Noor Wholesale Distributors (Lahore, Pakistan) — simulated pilot customer for Stockroom's second product, **Stockroom Inventory**.  
**Stakeholders:** Tariq Mahmood (Warehouse Manager) and Bilal Ahmed (Stockroom Clerk).

---

## 1. Discovery Notes (30-Minute Interview)

- **How they track stock today:** A shared Excel sheet updated at the end of the day plus WhatsApp messages to suppliers when the clerk notices a shelf is almost empty.
- **Top 3 pain points:**
  1. **Silent stockouts on fast movers:** Cooking Oil 5L (`OIL-5L`) and Black Tea 1kg (`TEA-1KG`) frequently run out before anyone notices, because lead times are 3–5 days.
  2. **Unapproved or duplicate reorders:** Clerks sometimes call suppliers directly without manager sign-off on orders over $500, or two staff order the same SKU in one week.
  3. **Slow delivery reconciliation:** When a truck arrives, someone has to manually edit Excel rows; numbers drift from physical warehouse stock within days.
- **Where staff already work:** Both Tariq and Bilal already use **Claude** and **ChatGPT** on desktop and phone — they explicitly said they do **not** want another complex ERP web portal to learn.

---

## 2. One-Page Proposal

### In Scope (Phase 1 — Delivered)
- **Multi-tenant remote MCP server** on Cloudflare Workers with OAuth login (`member` vs `admin`/`owner` roles).
- **Normalized 3NF Neon Postgres database** (`suppliers`, `products`, `stock_movements`, `purchase_orders`, `purchase_order_items`) with Forced Row-Level Security.
- **4 Intent-Driven Screens inside Claude & ChatGPT:**
  1. `StockTable` (filterable stock levels, low-stock highlights, quick `+ Draft` button)
  2. `ReorderForm` (supplier + SKU + quantity + live cost estimate)
  3. `PurchaseOrderCard` (line items, status pill, manager `Approve PO` and `Mark Delivery Received` buttons)
  4. `InventoryKpiDashboard` (stock value, low-stock count, open PO pipeline, category chart)
- **3 Justified Extras:**
  1. **Durable Objects** for strongly consistent per-user PO drafts built over several messages + write rate limits.
  2. **Skills over MCP** (`weekly-reorder-review` + private per-company reorder playbook) with plain tool/resource fallback.
  3. **Events** (`stock.low`, `po.approved`, `delivery.received`) with `list_recent_events` poll fallback.
- **Security Hardening:** 2-step HMAC-sealed confirmation before cancelling any PO, `<untrusted_data>` wrapping on supplier/PO notes, SSRF-safe webhook validation, structured audit logs.

### Explicitly Out of Scope (Deferred to Phase 2)
- Barcode/QR hardware scanner integration.
- Bulk CSV price-list imports (Queues) — Al-Noor only has ~50 SKUs today.
- Accounting/ERP ledger sync (QuickBooks/Xero) and self-serve Stripe billing (Stockroom invoices pilot distributors directly).
- Enterprise SAML SSO & dedicated per-tenant database (not required for SMB distributors).

---

## 3. Pricing & Underlying Infrastructure Costs

- **Proposed Price:** **$99 / month per distributor company** (includes up to 10 warehouse staff, unlimited stock checks, and up to 5,000 tool calls/month), plus a **$500 one-time onboarding & playbook setup fee**.
- **Real Monthly Running Cost per Company (at ~2,000 tool calls/month):**
  - Cloudflare Workers (paid plan base $5/mo amortized across 20 companies): **~$0.25 / company**
  - Cloudflare Durable Objects (~2,000 requests + SQLite storage): **~$0.10 / company**
  - Cloudflare D1 & KV (auth + cached settings): **~$0.05 / company**
  - Neon Postgres (Launch plan $19/mo shared across 20 companies via RLS): **~$0.95 / company**
  - **Total COGS per company:** **~$1.35 / month** (98%+ gross margin, leaving ample room for support and FDE customization).
- **Client ROI:** Preventing even **one** Cooking Oil stockout per month saves ~$400–$600 in lost wholesale orders — paying for the $99/month subscription 4–6x over.

---

## 4. Live Demo Feedback & Changes Made

During the live walkthrough in Claude and ChatGPT, Tariq and Bilal asked for two refinements:
1. **Prevent mixing suppliers in one PO draft:** Bilal tried adding `OIL-5L` (Punjab Mills) and `TEA-1KG` (Khyber Tea) to the same draft. We updated `UserState.addPoItem` in the Durable Object to refuse mixed-supplier drafts with a clear message telling the clerk to submit or clear first.
2. **Require exact PO number before cancellation:** Tariq wanted protection against accidental cancellation during a busy shift. We enforced the two-step HMAC-sealed `cancel_purchase_order` confirmation where the manager must type the exact PO number (e.g., `PO-2026-003`).

---

## 5. Client Acceptance Tests (5 Tests in Client's Words)

| # | Acceptance Test (Client's Words) | Verification Method | Result |
| --- | --- | --- | --- |
| 1 | *"When I ask what is running low, show me a clean stock table with low-stock items highlighted at the top."* | `list_stock(lowStockOnly: true)` opens `StockTable` widget in Claude & ChatGPT showing `OIL-5L`, `RICE-10`, `TEA-1KG`, `BOX-LG` with red Low Stock badges. | **PASSED** |
| 2 | *"My clerk can build a draft PO across a few messages, but only a manager can approve it."* | Clerk uses `add_to_po_draft` + `submit_po_draft`; `member` role calling `approve_purchase_order` returns `403 Forbidden`; `admin`/`owner` succeeds and emits `po.approved`. | **PASSED** |
| 3 | *"When a delivery arrives and we mark the PO received, warehouse stock updates automatically in one step."* | `receive_delivery` transitions PO `approved` -> `received`, increments `products.stock_on_hand`, inserts `stock_movements` receipt row, and emits `delivery.received` inside one SQL transaction. | **PASSED** |
| 4 | *"Nobody can accidentally cancel a PO with one click, and our competitor's data can never mix with ours."* | `cancel_purchase_order` requires HMAC-sealed token + exact typed PO number; `scripts/verify-rls-live.mjs` proves 0 cross-tenant leaks between `org_7e6d8b8779bc` and `org_beta_distributors`. | **PASSED** |
| 5 | *"When I ask for our weekly reorder review, the assistant follows our exact $500 approval rule and shows our KPI dashboard."* | `get_reorder_playbook` loads company-private rules + `weekly-reorder-review` skill; `get_inventory_dashboard` opens `InventoryKpiDashboard` with stock value, low-stock alerts, and category bars. | **PASSED** |
