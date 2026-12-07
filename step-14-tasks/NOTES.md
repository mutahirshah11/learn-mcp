https://learn-mcp-step-14.mutahirhps.workers.dev/mcp

# Step 14 Notes: Long-Running Work with Tasks

## Live Server
- **MCP Endpoint:** `https://learn-mcp-step-14.mutahirhps.workers.dev/mcp`
- **OAuth Protected Resource Metadata:** `https://learn-mcp-step-14.mutahirhps.workers.dev/.well-known/oauth-protected-resource`
- **Cloudflare Workflow:** `generate-sales-report-step-14` (binding `GENERATE_SALES_REPORT`, class `GenerateSalesReportWorkflow`)
- **MCP Apps Widget:** `ui://stockroom/task-status.html` (`TaskStatus` React widget showing progress bar, current step, refresh button, and finished report summary)
- **Neon Branch:** Shares `step-13` (`br-billowing-mountain-bf5ydmqw`, connected via `CONNECTOR_DATABASE_URL` secret) because Neon's Free plan caps projects at 10 branches and Step 14 requires zero schema changes beyond `0010_sales_reports.sql`.

## Client Support Matrix Status (December 2026)
- **Claude & Claude Code:** `io.modelcontextprotocol/tasks` (Beta) is generally available on Pro, Max, and Ultra plans and rolling out to Team/Enterprise.
- **ChatGPT (Custom MCP Server):** Tasks extension support is still rolling out; the Step 13 fallback tools (`start_sales_report`, `get_report_status`, `approve_report`) remain registered and fully functional in both Claude and ChatGPT.

## Architecture Decisions
- **Task Handle = Workflow Instance ID:** Calling `generate_sales_report` creates a `GenerateSalesReportWorkflow` instance with ID `tsk_<12 hex>` and returns a standard task handle right away.
- **Standard MCP Tasks Protocol Methods:**
  - `tasks/get` — verifies `(ctx.orgId, taskId)` in Postgres under forced RLS and maps Workflow/DB state to `working`, `input_required`, `completed`, `failed`, or `cancelled`.
  - `tasks/update` — handles `input_required` elicitation confirmations for large reports (> 366 days). Verifies caller is the exact same `(orgId, userId)` who started the task AND re-verifies live D1 membership (Authority at run time). If the starter was removed while waiting, cancels the task and terminates the Workflow instead of continuing.
  - `tasks/cancel` — verifies company ownership, terminates the Cloudflare Workflow instance, and marks the task `cancelled`.
- **Tenant Isolation:** Any `tasks/get`, `tasks/update`, or `tasks/cancel` call referencing another company's `taskId` is refused with `-32602` (`Task not found`).

## Reflection
- **What I learned:** Mapping an MCP Task handle directly to a Cloudflare Workflow instance lets the server return immediately, stream progress into a portable `TaskStatus` React widget, and pause multi-year reports in `input_required` while keeping Step 13 fallback tools working across both Claude and ChatGPT.
- **What was hard & how I got past it:** Hitting both the 10-database D1 free limit and 10-branch Neon free limit meant sharing `learn-mcp-step-13-auth` and Neon branch `step-13` cleanly (zero schema changes needed), while verifying `tasks/update` runtime membership checks in automated Vitest tests since client-side `tasks/update` UI is still rolling out.
- **What I will learn next on my own:** How the MCP Events extension (Step 15) pushes server-side state changes to subscribed clients without polling.
