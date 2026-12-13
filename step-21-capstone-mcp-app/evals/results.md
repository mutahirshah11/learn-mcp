# Evaluation Results — Stockroom Inventory (25 Prompts)

Evaluated via `npm run evals` (`scripts/run-evals.mjs`) against `evals/prompts.json` (25 realistic prompts from stockroom clerks and warehouse managers) plus live cross-client verification in Claude and ChatGPT.

| # | Role | Prompt (short) | Expected Tool | Expected Screen | Harness |
| --- | --- | --- | --- | --- | --- |
| 1 | Clerk | Show all items in warehouse stock | `list_stock` | `StockTable` | PASS |
| 2 | Clerk | Which SKUs are below reorder point? | `list_stock` | `StockTable` | PASS |
| 3 | Clerk | Filter stock to Grains category | `list_stock` | `StockTable` | PASS |
| 4 | Clerk | Search stock for Cooking Oil | `list_stock` | `StockTable` | PASS |
| 5 | Manager | Executive overview of inventory health | `get_inventory_dashboard` | `InventoryKpiDashboard` | PASS |
| 6 | Manager | Capital tied up by category + pending POs | `get_inventory_dashboard` | `InventoryKpiDashboard` | PASS |
| 7 | Clerk | Open form to reorder Black Tea 1kg | `open_reorder_form` | `ReorderForm` | PASS |
| 8 | Clerk | Raise new purchase order for BOX-LG | `open_reorder_form` | `ReorderForm` | PASS |
| 9 | Clerk | List approved suppliers and lead times | `list_suppliers` | — | PASS |
| 10 | Clerk | Record stock issue -5 OIL-5L | `record_stock_movement` | — | PASS |
| 11 | Clerk | Log cycle count adjustment +3 SUGAR-5 | `record_stock_movement` | — | PASS |
| 12 | Clerk | Add 60 TEA-1KG to PO draft | `add_to_po_draft` | — | PASS |
| 13 | Clerk | View current PO draft | `view_po_draft` | — | PASS |
| 14 | Clerk | Submit PO draft for approval | `submit_po_draft` | `PurchaseOrderCard` | PASS |
| 15 | Clerk | Clear PO draft | `clear_po_draft` | — | PASS |
| 16 | Manager | List POs pending approval | `list_purchase_orders` | — | PASS |
| 17 | Manager | Open PO-2026-003 details | `get_purchase_order` | `PurchaseOrderCard` | PASS |
| 18 | Manager | Approve PO-2026-003 with note | `approve_purchase_order` | `PurchaseOrderCard` | PASS |
| 19 | Clerk | Mark PO-2026-002 delivery received | `receive_delivery` | `PurchaseOrderCard` | PASS |
| 20 | Manager | Cancel PO-2026-003 (2-step confirm) | `cancel_purchase_order` | — | PASS |
| 21 | Manager | Run weekly reorder review with playbook | `get_reorder_playbook` | — | PASS |
| 22 | Manager | Update company reorder playbook | `update_reorder_playbook` | — | PASS |
| 23 | Manager | Subscribe to stock.low / po.approved / delivery.received | `subscribe_events` | — | PASS |
| 24 | Manager | Poll recent inventory events | `list_recent_events` | — | PASS |
| 25 | Manager | Active company & team members | `list_my_companies` | — | PASS |

**Summary:** 25/25 deterministic harness checks passed (100% tool & widget registration coverage across all 4 Generative UI screens and all 3 Extras).
