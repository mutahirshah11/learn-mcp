---
name: weekly-reorder-review
description: Run a structured weekly inventory reorder review for a Stockroom Inventory warehouse — check low-stock SKUs, apply the company's private reorder playbook, draft grouped purchase orders, and flag items needing manager approval.
---

# Weekly Reorder Review (Stockroom Inventory)

Follow these steps whenever a user asks for a weekly stock check, reorder plan, or low-stock review:

1. **Read the company's private reorder playbook first** using `get_reorder_playbook` (or resource `skill://stockroom/company-playbook`). Never invent approval thresholds or safety-stock rules.
2. **Pull current low-stock items** using `list_stock` with `lowStockOnly: true`, and call `list_suppliers` to check lead times.
3. **Prioritize by urgency**:
   - Critical: `stock_on_hand <= reorder_point * 0.5` or supplier lead time >= 4 days.
   - Standard: `stock_on_hand <= reorder_point`.
4. **Group by supplier**: Combine items sharing the same `default_supplier_id` into a single Purchase Order draft using `add_to_po_draft` (do not submit yet unless the user explicitly asks).
5. **Apply approval thresholds**: Flag any proposed PO whose total exceeds the company's playbook threshold so a manager/owner knows it will require `approve_purchase_order`.
6. **Summarize clearly**: Present a short table of SKU, current stock, reorder point, suggested qty, supplier, lead time, and estimated cost, and offer to open `open_reorder_form` or `submit_po_draft`.
