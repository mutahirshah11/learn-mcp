# Architecture — Stockroom Inventory (Step 21 Capstone)

## Design Principles
1. **Lean by default:** Only the required Core + 3 justified Extras (Durable Objects, Skills over MCP, Events). Zero unused bindings (no AI/pgvector, no Queues, no Workflows, no Stripe).
2. **Single tenant boundary:** Every Postgres query runs inside `forTenant()` in `src/db.ts`, which opens a transaction and sets `app.tenant_id` locally (`set_config('app.tenant_id', $1, true)`). Direct `pg` imports outside `src/db.ts` are forbidden and blocked in CI by `scripts/check-architecture.mjs`.
3. **Stateless MCP server:** Built with Cloudflare's `createMcpHandler` (`agents/mcp/server`) and MCP SDK v2 (`@modelcontextprotocol/server`), created once at module level.
4. **Portable Generative UI:** 4 self-contained React widgets built with `@modelcontextprotocol/ext-apps` (light & dark mode) — zero client-specific APIs.
5. **Graceful extension fallbacks:**
   - **Skills over MCP:** Served as MCP Resources (`skill://stockroom/weekly-reorder-review`, `skill://stockroom/company-playbook`) AND via `get_reorder_playbook` tool for clients without native Skills loading.
   - **Events:** Recorded in a transactional Postgres outbox (`event_outbox`) and accessible via `list_recent_events` poll fallback for clients without native MCP Events push.
