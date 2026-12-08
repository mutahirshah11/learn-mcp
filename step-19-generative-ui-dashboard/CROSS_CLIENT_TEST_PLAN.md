# Cross-Client Manual Test Plan — `learn-mcp-step-18`

Production URL: `https://learn-mcp-step-18.mutahirhps.workers.dev/mcp`
Staging URL: `https://learn-mcp-step-18-staging.mutahirhps.workers.dev/mcp`

| # | Area | Prompt / Action | claude.ai | Claude Desktop | ChatGPT Plugins |
| --- | --- | --- | --- | --- | --- |
| 1 | OAuth & Discovery | Connect connector, complete Better Auth sign-in & consent | [ ] | [ ] | [ ] |
| 2 | Multi-Tenancy | "Which Stockroom companies do I belong to?" (`list_my_companies`) | [ ] | [ ] | [ ] |
| 3 | Orders Widget | "Show me our 10 most recent orders" (`list_orders` -> `OrdersTable`) | [ ] | [ ] | [ ] |
| 4 | Sales Chart Widget | "Chart monthly sales revenue for 2026" (`get_sales_summary` -> `SalesChart`) | [ ] | [ ] | [ ] |
| 5 | Order Form Widget | "Open the order entry form" (`open_order_form` -> `OrderForm`) | [ ] | [ ] | [ ] |
| 6 | Semantic Search | "What is our discount approval policy?" (`search_sales_policy` with citations) | [ ] | [ ] | [ ] |
| 7 | Skills | "Run a monthly sales review using our company playbook" | [ ] | [ ] | [ ] |
| 8 | Durable Objects | "Add 2 units of OIL-5L to my draft and view my draft" (`add_to_draft`, `view_draft`) | [ ] | [ ] | [ ] |
| 9 | Workflows & Tasks | "Generate a 2026 sales report task" (`generate_sales_report` -> `TaskStatus`) | [ ] | [ ] | [ ] |
| 10 | Events Fallback | "List recent sales events" (`list_recent_events`) | [ ] | [ ] | [ ] |
| 11 | Security Confirmation | "Cancel order ORD-0001" -> must return `input_required` with sealed token, NOT cancel immediately | [ ] | [ ] | [ ] |
| 12 | Observability | Verify structured `mcp_tool_call` & `mcp_span` logs in Cloudflare Dashboard | [ ] | [ ] | [ ] |
