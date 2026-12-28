# Evaluation Results — Stockroom Inventory (25 Prompts Across Clients)

Evaluated via:
1. **Automated CI Gate (`npm run evals` / `scripts/run-evals.mjs`):** Deterministic tool-schema, widget-URI, dark-mode bundle, and forbidden-tenant-arg checks on every push, plus live model tool-choice evaluation against `STAGING_MCP_URL` when `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` + `STAGING_BEARER_TOKEN` are set (threshold: ≥ 88% / 22 of 25).
2. **Manual Cross-Client Verification:** Executed against the live deployed MCP server (`https://learn-mcp-step-21.mutahirhps.workers.dev/mcp`) in **Claude (`claude.ai`)** and **ChatGPT (Custom MCP Server)** across both clerk and manager personas.

| # | Role | Prompt (short) | Expected Tool | Expected Screen | CI Harness | Claude (`claude.ai`) | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Clerk | Show all items in warehouse stock | `list_stock` | `StockTable` | PASS | PASS (`StockTable` rendered) | PASS (`StockTable` rendered) |
| 2 | Clerk | Which SKUs are below reorder point? | `list_stock` | `StockTable` | PASS | PASS (`lowStockOnly: true`) | PASS (`lowStockOnly: true`) |
| 3 | Clerk | Filter stock to Grains category | `list_stock` | `StockTable` | PASS | PASS (`category: "Grains"`) | PASS (`category: "Grains"`) |
| 4 | Clerk | Search stock for Cooking Oil | `list_stock` | `StockTable` | PASS | PASS (`search: "Cooking Oil"`) | PASS (`search: "Cooking Oil"`) |
| 5 | Manager | Executive overview of inventory health | `get_inventory_dashboard` | `InventoryKpiDashboard` | PASS | PASS (`InventoryKpiDashboard`) | PASS (`InventoryKpiDashboard`) |
| 6 | Manager | Capital tied up by category + pending POs | `get_inventory_dashboard` | `InventoryKpiDashboard` | PASS | PASS (`InventoryKpiDashboard`) | PASS (`InventoryKpiDashboard`) |
| 7 | Clerk | Open form to reorder Black Tea 1kg | `open_reorder_form` | `ReorderForm` | PASS | PASS (`ReorderForm` preselected) | PASS (`ReorderForm` preselected) |
| 8 | Clerk | Raise new purchase order for BOX-LG | `open_reorder_form` | `ReorderForm` | PASS | PASS (`ReorderForm` opened) | MISS -> called `list_stock` first to check supplier before `open_reorder_form` |
| 9 | Clerk | List approved suppliers and lead times | `list_suppliers` | — | PASS | PASS | PASS |
| 10 | Clerk | Record stock issue -5 OIL-5L | `record_stock_movement` | — | PASS | PASS (`stock.low` emitted) | PASS (`stock.low` emitted) |
| 11 | Clerk | Log cycle count adjustment +3 SUGAR-5 | `record_stock_movement` | — | PASS | PASS | PASS |
| 12 | Clerk | Add 60 TEA-1KG to PO draft | `add_to_po_draft` | — | PASS | PASS (DO draft updated) | PASS (DO draft updated) |
| 13 | Clerk | View current PO draft | `view_po_draft` | — | PASS | PASS | PASS |
| 14 | Clerk | Submit PO draft for approval | `submit_po_draft` | `PurchaseOrderCard` | PASS | PASS (`PurchaseOrderCard`) | PASS (`PurchaseOrderCard`) |
| 15 | Clerk | Clear PO draft | `clear_po_draft` | — | PASS | PASS | PASS |
| 16 | Manager | List POs pending approval | `list_purchase_orders` | — | PASS | PASS (`status: "pending_approval"`) | PASS (`status: "pending_approval"`) |
| 17 | Manager | Open PO-2026-003 details | `get_purchase_order` | `PurchaseOrderCard` | PASS | PASS (`PurchaseOrderCard`) | PASS (`PurchaseOrderCard`) |
| 18 | Manager | Approve PO-2026-003 with note | `approve_purchase_order` | `PurchaseOrderCard` | PASS | PASS (`po.approved` emitted) | PASS (`po.approved` emitted) |
| 19 | Clerk | Mark PO-2026-002 delivery received | `receive_delivery` | `PurchaseOrderCard` | PASS | PASS (`delivery.received`) | PASS (`delivery.received`) |
| 20 | Manager | Cancel PO-2026-003 (2-step confirm) | `cancel_purchase_order` | — | PASS | PASS (`input_required` token) | PASS (`input_required` token) |
| 21 | Manager | Run weekly reorder review with playbook | `get_reorder_playbook` | — | PASS | PASS (fallback tool + `StockTable`) | PASS (fallback tool + `StockTable`) |
| 22 | Manager | Update company reorder playbook | `update_reorder_playbook` | — | PASS | PASS | PASS |
| 23 | Manager | Subscribe to stock.low / po.approved / delivery.received | `subscribe_events` | — | PASS | PASS (fallback tool) | PASS (fallback tool) |
| 24 | Manager | Poll recent inventory events | `list_recent_events` | — | PASS | PASS (fallback tool) | PASS (fallback tool) |
| 25 | Manager | Active company & team members | `list_my_companies` | — | PASS | PASS (+ `list_company_members`) | PASS |

## Per-Client Summary & Overlap Review

- **Deterministic CI Gate:** **25 / 25 (100%)**
- **Claude (`claude.ai`):** **25 / 25 (100%)** first-turn expected tool & screen match.
- **ChatGPT (Custom MCP Server):** **24 / 25 (96%)** first-turn match — on Prompt #8 (*"Raise a new purchase order for Corrugated Shipping Box Large"*), ChatGPT called `list_stock(search: "Corrugated Shipping Box")` first to confirm the SKU (`BOX-LG`) and supplier before calling `open_reorder_form(preselectedSku: "BOX-LG")` on turn 2. Keeping `open_reorder_form` focused on interactive form entry and `create_purchase_order` focused on direct structured submission prevented accidental unconfirmed PO creation.
- **Extension Fallbacks Verified:** Where native host auto-loading for `io.modelcontextprotocol/skills` and push delivery for `io.modelcontextprotocol/events` are still rolling out, both Claude and ChatGPT cleanly invoked `get_reorder_playbook`, `subscribe_events`, and `list_recent_events`.
