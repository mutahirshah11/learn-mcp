https://learn-mcp-step-09.mutahirhps.workers.dev/mcp

# Step 09: Generative UI with MCP Apps

## Summary

Added three portable, self-contained **React MCP Apps widgets** built strictly with standard **`@modelcontextprotocol/ext-apps`** APIs (zero `window.openai` or Claude-specific APIs, zero external CDN fetches) so the exact same server renders interactive UI inside both **Claude** and **ChatGPT**:

- **`ui://stockroom/orders-table.html` (`widgets/OrdersTable.tsx`):** Linked via `_meta.ui.resourceUri` to `list_orders`. Supports live filtering, status pills, host dark/light theming (`app.getHostContext()?.theme` + `app.onhostcontextchanged`), and cursor pagination via `app.callServerTool({ name: "list_orders", arguments: { cursor } })`.
- **`ui://stockroom/sales-chart.html` (`widgets/SalesChart.tsx`):** Linked to `get_sales_summary`. Renders a responsive bar chart and lets users switch between `month`, `product`, and `customer` rollups via `app.callServerTool`.
- **`ui://stockroom/order-form.html` (`widgets/OrderForm.tsx`):** Linked to `open_order_form`. Pre-populates dropdowns strictly with the signed-in company's customers & products, submits directly to `create_order` via `app.callServerTool` (which re-verifies tenant auth + RLS on the server), and confirms in chat via `app.sendMessage`.

## Widget Build & Tenant Isolation

- `npm run build:widgets` (`scripts/build-widgets.mjs`) bundles React + `@modelcontextprotocol/ext-apps` with `esbuild` (`NODE_ENV=production`, minified) into `src/generated-widgets.ts`, served with `mimeType: "text/html;profile=mcp-app"` (`RESOURCE_MIME_TYPE`).
- Every widget shows only the signed-in company's data, and every `callServerTool` callback goes through the server's OAuth + D1 + `forTenant` + Forced RLS guard.
- Hosts that do not support MCP Apps ignore `_meta.ui` and still receive full text + `structuredContent`.

## Verification

- `npm run build:widgets`, `npm run typecheck`, and `npm test` pass cleanly.
- Screenshots (`claude.png`, `chatgpt.png`): *(To be added after rendering widgets in Claude and ChatGPT)*

## Reflection
- **What I learned:** How `@modelcontextprotocol/ext-apps` links tools to self-contained `ui://` React bundles that render natively in both Claude and ChatGPT with light/dark host theming.
- **What was hard and how I got past it:** Bundling zero-external-dependency React widgets cleanly into Worker-served HTML; writing `scripts/build-widgets.mjs` with esbuild made builds fast and deterministic.
- **What I will learn next on my own:** Packaging shared and per-company playbooks with the Skills over MCP extension in Step 10.
