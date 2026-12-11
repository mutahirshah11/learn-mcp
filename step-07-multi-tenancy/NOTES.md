https://learn-mcp-step-07.mutahirhps.workers.dev/mcp

# Step 07: Multi-Tenant MCP Servers and Databases

## Summary

Upgraded Stockroom's MCP server to a full multi-tenant architecture serving both **shared-tier** (Neon + Forced RLS) and **enterprise-tier** (dedicated Neon DB) companies from one deployment:

- **Decision record:** [TENANCY.md](./TENANCY.md) compares shared+RLS, schema-per-tenant, and dedicated-DB isolation models and documents all cross-tenant test results.
- **Central tenant module (`src/tenant.ts`):** Resolves `{ orgId, orgName, userId, role, tier, dbBinding }` once per request from the verified token + live D1 lookup, and provides `tenantKey()`, `tenantObjectName()`, and `TenantEnvelope` for all later steps.
- **Tenant router (`src/db.ts`):** Routes shared tenants to `HYPERDRIVE` and enterprise tenants to `HYPERDRIVE_ENTERPRISE` transparently inside `forTenant()`. `npm run db:migrate:all` applies numbered SQL migrations across every tenant database.
- **New company tools:** `list_my_companies` (reconnect to switch; no switch-company tool), `get_company_settings`, `update_company_settings` (admin-only, Neon + KV cache invalidated on update), `invite_member` (admin-only), and `remove_member` (admin-only; immediate revocation on next request).
- **Cross-tenant test suite (`tests/tenancy/isolation.test.ts`):** Proves isolation across shared and enterprise tiers, removed members, demoted admins, KV keys, and tool input schemas.

## Verification

- `npm run typecheck` and `npm test` pass cleanly.
- Screenshots (`claude.png`, `chatgpt.png`): *(To be added after testing two companies in Claude and ChatGPT)*

## Reflection
- **What I learned:** Resolving `TenantContext` once per request from the verified token + live D1 membership check lets removed or demoted staff lose access on their very next tool call.
- **What was hard and how I got past it:** Keeping tools completely unaware of whether a company runs on shared RLS tables or a dedicated enterprise database; centralizing routing in `forTenant()` and tenant key helpers in `src/tenant.ts` kept boundaries clean.
- **What I will learn next on my own:** Adding tenant-scoped semantic search with `pgvector` and Workers AI `bge-m3` embeddings in Step 08.
