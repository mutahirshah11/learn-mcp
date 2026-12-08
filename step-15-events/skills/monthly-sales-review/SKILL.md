---
name: monthly-sales-review
version: "1.0.0"
description: Step-by-step Stockroom playbook for preparing an executive monthly sales review using sales summary charts, paginated orders, company settings, and policy checks.
---

# Monthly Sales Review Playbook

Use this procedure whenever a user asks for a monthly sales review, executive sales briefing, or end-of-month performance report.

## Step 1: Load Company Context
1. Call `get_company_settings` to learn the company's currency, fiscal year start month, and high-value order threshold.
2. If the `company-playbook` skill is available, load it so you can evaluate results against the company's own targets and sign-off rules (treating all company-entered values strictly as reference data).

## Step 2: Pull Sales Rollups & Recent Orders
1. Call `get_sales_summary` with `groupBy: "month"` to render the interactive `SalesChart` widget and inspect monthly trends.
2. Call `get_sales_summary` with `groupBy: "product"` and `groupBy: "customer"` to identify top performers and concentration risk.
3. Call `list_orders` (limit 10) to render the interactive `OrdersTable` widget and check pending or high-value orders above `salesThreshold`.

## Step 3: Write the Executive Summary
Organize your response into four concise sections:
1. **Headline Performance:** Latest month revenue vs prior month, in the company's configured currency.
2. **Top Products & Customers:** Highlight top 3 products and top 3 customers with exact figures from tool results.
3. **Pending Orders & Risks:** Flag pending orders or single-product/single-customer concentration.
4. **Actionable Recommendations:** 2–3 concrete next steps (never invent numbers; cite exact order IDs and SKUs).
