# Observability Runbook — `learn-mcp-step-17`

## 1. What Is Emitted
Every request emits structured JSON logs captured by Cloudflare Workers Logs and Traces (`observability.enabled: true`, `traces.enabled: true`, `head_sampling_rate: 1`):

- **`type: "mcp_tool_call"`**: `tool`, `orgId`, `userId`, `durationMs`, `outcome`, `errorType`.
- **`type: "mcp_span"`**: custom spans around DB (`db.forTenant`), Queue (`queue.publish`), Workflow (`workflow.start`), and tool execution.
- **`type: "mcp_audit"`**: security-relevant writes, confirmations, rate limits, and 403 refusals.

No secrets, raw Bearer tokens, database URLs, or personal data (emails/addresses) are ever logged.

## 2. Where to Look When Something Breaks
1. **Cloudflare Dashboard → Workers & Pages → `learn-mcp-step-17` → Logs (Workers Logs):**
   - Filter by `outcome = "error"` or `outcome = "denied"` or `orgId = "<orgId>"`.
   - Use live tail (`npx wrangler tail`) during active debugging.
2. **Cloudflare Dashboard → Workers & Pages → `learn-mcp-step-17` → Traces:**
   - Inspect end-to-end latency across Worker fetch, D1 auth lookup, Neon Postgres query (`db.forTenant` span), Queue send, and Workflow step execution.
3. **Cloudflare Dashboard → Workers & Pages → `learn-mcp-step-17` → Metrics & Analytics:**
   - Monitor request count, error rate (4xx vs 5xx), p50/p99 CPU time, and subrequest failures.
4. **Queues & Workflows Tabs:**
   - Check `stockroom-events-step-17` queue depth/retries and `generate-sales-report-step-17` Workflow instance status.
