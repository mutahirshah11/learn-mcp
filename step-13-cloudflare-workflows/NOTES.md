https://learn-mcp-step-13.mutahirhps.workers.dev/mcp

# Step 13 Notes: Durable Jobs with Cloudflare Workflows

## Live Server
- **MCP Endpoint:** `https://learn-mcp-step-13.mutahirhps.workers.dev/mcp`
- **OAuth Protected Resource Metadata:** `https://learn-mcp-step-13.mutahirhps.workers.dev/.well-known/oauth-protected-resource`
- **Cloudflare Workflow:** `generate-sales-report` (binding `GENERATE_SALES_REPORT`, class `GenerateSalesReportWorkflow`)
- **Neon Branch:** `step-13` (branched from `step-12`, migrated with `0010_sales_reports.sql` with Forced RLS on `public.sales_reports`). Connected via `CONNECTOR_DATABASE_URL` secret.

## Architecture Decisions
- **Durable Multi-Step Execution:** `GenerateSalesReportWorkflow` breaks a year-end sales report into 5 named, idempotent steps:
  1. `init-report-record` — idempotent `INSERT ... ON CONFLICT DO UPDATE` in `public.sales_reports`.
  2. `read-and-summarize-orders` — paged read (`LIMIT 200 OFFSET ...`) through `forTenant` computing monthly, product, and customer totals.
  3. `save-draft-report` — idempotent `UPDATE` saving `summary_json` and moving status to `awaiting_approval`.
  4. `wait-for-manager-approval` — `step.waitForEvent("manager-approval", { timeout: "7 days" })` pauses the Workflow instance with zero CPU until an admin calls `approve_report`.
  5. `verify-and-publish-report` — re-verifies live D1 membership and admin role right before publishing.
- **Authority at Run Time:** If the approving admin is demoted to `member` (or removed) between approval and publish, or if the starter is removed, `verifyAndPublishReport` marks the report `refused` with a clear reason and never publishes it.
- **Tenant Isolation:** Every Workflow run carries `TenantEnvelope` (`orgId`, `userId`, `requestId`), runs every Postgres query through `forTenant`, and `get_report_status` / `approve_report` refuse any `runId` that does not belong to the caller's verified company.
- **Cloudflare Dashboard:** Workers & Pages -> **Workflows** -> `generate-sales-report` to inspect live runs, step history, retries, and waiting instances.

## Reflection
- **What I learned:** Cloudflare Workflows let an MCP server run durable, multi-step jobs with `step.do` and pause indefinitely on `step.waitForEvent` with zero CPU until a human admin approves, while still re-checking live D1 roles before publishing.
- **What was hard & how I got past it:** Keeping every Workflow step idempotent and respecting Cloudflare's single-consumer Queue rule plus Hyperdrive free-tier limits required keeping the Queue producer-only in Step 13 and routing Neon queries through `CONNECTOR_DATABASE_URL` with Forced RLS.
- **What I will learn next on my own:** How to expose this durable Workflow directly through the MCP Tasks protocol (`tasks/get`, `tasks/update`, `tasks/cancel`) with interactive elicitation and a live progress widget in Step 14.
