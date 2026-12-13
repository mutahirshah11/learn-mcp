# Observability — Stockroom Inventory (Step 21 Capstone)

## Structured Telemetry
- **Workers Logs & Traces:** Enabled at 100% head sampling (`observability.enabled = true`, `logs.invocation_logs = true`, `traces.enabled = true`) in `wrangler.jsonc`.
- **Spans (`mcp_span`):** Emitted around every Neon transaction (`db.list_stock`, `db.record_stock_movement`, `db.create_purchase_order`, `db.get_inventory_dashboard`) with `spanId`, `orgId`, `tool`, `durationMs`, and `status`.
- **Tool Calls (`mcp_tool_call`):** Structured JSON log per tool invocation with `tool`, `orgId`, `userId`, `durationMs`, and `outcome`.
- **Security Audit (`mcp_audit`):** Structured JSON log for every manager approval, destructive confirmation prompt, 403 refusal, and 429 rate-limit block. All error strings pass through `redactSecrets()` so Postgres URLs and Bearer tokens never enter logs.

## Alert Thresholds (Production)
- **5xx error rate > 1%** over 5 minutes -> investigate Neon connectivity or D1 latency.
- **403 / 429 spike (> 20/min per org)** -> inspect `mcp_audit` logs for credential stuffing or runaway prompt loop.
- **P95 tool latency > 1,500 ms** -> check Neon compute wake-up / connection pooling.
