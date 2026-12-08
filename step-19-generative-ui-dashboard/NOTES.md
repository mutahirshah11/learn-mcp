Live MCP URL: https://learn-mcp-step-19.mutahirhps.workers.dev/mcp

# Step 19: Generative UI — An Intent-Driven Sales Dashboard

## Composable 5-Widget Library (Approved-Parts Generative UI)
1. **KPI & Forecast Dashboard (`ui://stockroom/kpi-dashboard.html` via `get_dashboard_overview`)**: Executive KPI cards (revenue, orders, AOV, pending orders, trailing-3-month forecast), top product/customer, live draft/event counts, and drill-down buttons.
2. **Sales Chart (`ui://stockroom/sales-chart.html` via `get_sales_summary`)**: Interactive bar chart grouped by month, product, or customer.
3. **Orders Table (`ui://stockroom/orders-table.html` via `list_orders`)**: Paginated, filterable order table.
4. **Order Entry Form (`ui://stockroom/order-form.html` via `open_order_form`)**: Interactive form submitting via `create_order`.
5. **Report Task Status (`ui://stockroom/task-status.html` via `generate_sales_report` / `get_report_status`)**: Live progress bar and summary for long-running Workflow reports.

## Retrospective: Where Generative UI Helped vs Where a Fixed UI Is Better
- **Where Generative UI shines:** Ad-hoc executive questions ("how did Q4 perform and what's next month's forecast?", "show pending orders for Lahore Traders", "chart revenue by product"). Managers get the exact view for their intent without clicking through menus.
- **Where a Fixed UI is better:** High-frequency, repetitive data entry (e.g., warehouse barcode scanning or bulk invoice entry) and strict compliance screens where layout, tab order, and muscle memory matter more than conversational flexibility.
- **Safety:** Using an approved-parts widget library (instead of model-generated arbitrary HTML) keeps XSS impossible and preserves server-side tenant isolation on every drill-down call.

## Reflection
- **What I learned:** Combining a small library of well-described, composable MCP Apps widgets with crisp tool descriptions lets the model assemble the right screen straight from plain-language business questions.
- **What was hard and how I got past it:** Keeping the KPI dashboard fast while pulling from three sources (Neon SQL + `UserState` DO draft + company events DO); running the DO reads in `Promise.all` before the single `forTenant` SQL transaction kept latency low and isolation airtight.
- **What I will learn next on my own:** Monetizing the server with Stripe plans, per-company usage metering, URL-mode checkout elicitation, and directory listing preparation in Step 20.
