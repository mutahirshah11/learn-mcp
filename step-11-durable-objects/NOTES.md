https://learn-mcp-step-11.mutahirhps.workers.dev/mcp

# Step 11 Notes: Per-User State with Durable Objects

## Live Server
- **MCP Endpoint:** `https://learn-mcp-step-11.mutahirhps.workers.dev/mcp`
- **OAuth Protected Resource Metadata:** `https://learn-mcp-step-11.mutahirhps.workers.dev/.well-known/oauth-protected-resource`
- **Cloudflare Resources:**
  - Worker: `learn-mcp-step-11`
  - Durable Object: `UserState` (SQLite-backed, bound as `USER_STATE`)
  - D1 Auth DB: `learn-mcp-step-11-auth` (`21ee2374-52a0-4352-aab7-ad16ea7a5173`)
  - KV Namespace: `TENANT_SETTINGS_STEP_11` (`e05e74de2c6640b49541feede056fefc`)
  - Hyperdrive (Shared): `stockroom-step-11-shared` (`c52cb4ca322a4f67ac2d3fc6a72c00b2`, caching disabled)
  - Neon Branch: `step-11` (`br-noisy-forest-bf3ia8fs`, branched from `step-10`)

## Architecture Decisions
- **Stateless `/mcp` handler + stateful `UserState` Durable Object:** The Worker continues to use Cloudflare's stateless `createMcpHandler` (`agents/mcp/server`). Instead of the deprecated `McpAgent` one-DO-per-MCP-session pattern, application state (draft orders and write rate-limit counters) lives in a per-user `UserState` Durable Object behind the verified OAuth identity.
- **Strict Tenant Isolation:** Every `UserState` stub is resolved via `tenantObjectName(ctx, "user")` -> `org:<orgId>:user:<userId>` from the verified `TenantContext`, never from tool input. Two users who happen to share the same `userId` in different companies never touch the same object.
- **Multi-Call Draft Order Flow:**
  - `add_to_draft` — adds or merges SKU quantities, stores optional `customerId`/`orderDate`, and schedules a 24-hour cleanup alarm.
  - `view_draft` — read-only inspection of the current draft and expiry time.
  - `clear_draft` — discards the draft and cancels the alarm.
  - `submit_draft` — validates the draft, creates the order in Neon inside `forTenant` using `createOrder`, and clears the draft **only after** the Postgres transaction commits.
- **Exact Per-User Write Rate Limit:** `enforceWriteRateLimit` checks a sliding 60-second window (max 20 write-tool calls/minute/user) inside `UserState` before any write tool executes. Exceeding the limit returns a clear, recoverable `isError: true` response (`status: 429`) with `retryAfterSeconds` and `resetAt`.
- **24-Hour Stale Draft Alarm:** `addToDraft` schedules a DO alarm 24 hours ahead. When no requests arrive, the Durable Object hibernates/evicts from memory with zero idle compute; Cloudflare wakes it when the alarm fires to delete the stale draft.
- **Cloudflare Dashboard:** Workers & Pages -> `learn-mcp-step-11` -> **Bindings** / **Durable Objects** -> `UserState` to inspect active objects, storage, and alarm metrics.

## Reflection
- **What I learned:** SQLite-backed Durable Objects named via `org:<orgId>:user:<userId>` provide strongly consistent per-user state, automatic 24h draft expiry via alarms, and exact sliding-window rate limiting.
- **What was hard and how I got past it:** Preventing users from passing arbitrary IDs to reach another user's DO; deriving the DO name strictly from verified `TenantContext` eliminated the entire attack class.
- **What I will learn next on my own:** Offloading bulk CSV order imports to asynchronous Cloudflare Queues with runtime authority re-checks in Step 12.
