# Tenancy Architecture Decision Record (Step 07)

## Isolation Model Comparison

| Dimension | Shared Schema + Forced RLS (Pool) | Schema per Tenant (Bridge) | Dedicated Database / Neon Project (Silo) |
| --- | --- | --- | --- |
| **Data isolation** | Logical + Postgres-enforced (`ENABLE` + `FORCE ROW LEVEL SECURITY` + `org_id` in every PK/FK) | Separate Postgres schemas; still shares one DB catalog and compute | Strongest physical/logical boundary; separate DB & Hyperdrive config |
| **Cost** | Lowest — one Neon branch + one Hyperdrive config serves hundreds of small companies | Moderate — catalog bloat above a few hundred schemas | Highest — dedicated compute/storage + dedicated Hyperdrive config per enterprise tenant |
| **Migrations** | One migration run updates all shared tenants atomically | Must loop across every schema (`search_path` drift risk) | `npm run db:migrate:all` applies identical numbered SQL across shared + each dedicated DB |
| **Noisy neighbours** | Shared compute; mitigated with per-company rate limits and pagination | Shared compute | Isolated compute & connection pool per enterprise customer |
| **Backups & restore** | Point-in-time restore affects all tenants unless exported per `org_id` | Per-schema dump/restore | Instant per-tenant Neon branch/snapshot restore |
| **Compliance** | Fits SMB distributors & retailers | Partial | Meets enterprise residency, audit, and dedicated-DB contract clauses |

## Decision for Stockroom

1. **Default tier (`shared`):** Small distributors and retailers share one Neon Postgres database behind `HYPERDRIVE` (caching OFF), protected by `org_id` in every PK/FK, least-privilege `stockroom_connector` (`NOBYPASSRLS`), and `ENABLE` + `FORCE ROW LEVEL SECURITY` set per transaction inside `forTenant()`.
2. **Enterprise tier (`enterprise`):** Large retailers that require their own database get a dedicated Neon database behind `HYPERDRIVE_ENTERPRISE` (caching OFF), registered in D1 `tenants (org_id, tier, db_binding)`.
3. **Transparent routing:** `src/db.ts` (`routeTenantConnection` + `forTenant`) resolves the right binding from the verified `TenantContext` — **tool handlers never know which tier they are running on** and never accept `org_id` or `user_id` as input.

## Touchpoint Audit

- **Token & Auth (`src/auth-tenant.ts`):** `orgId` comes strictly from the verified JWT (`org_id` claim); D1 `member` + `tenants` tables are re-checked on EVERY `/mcp` call so removed members and demoted admins lose access immediately.
- **Postgres (`src/db.ts`):** Every tool executes inside `forTenant(env, ctx, fn)` with `set_config('app.tenant_id', $1, true)`.
- **Workers KV (`src/settings.ts`):** Keys are built exclusively with `tenantKey(ctx, "settings")` -> `org:<orgId>:settings`; cache is invalidated immediately on update.
- **Future primitives (`src/tenant.ts`):** `tenantObjectName(ctx)` and `TenantEnvelope` (`{ orgId, userId, requestId }`) standardize naming for Durable Objects (Step 11), Queues (Step 12), Workflows (Step 13), Tasks (Step 14), and Events (Step 15).

## Cross-Tenant Isolation Test Results (`tests/tenancy/isolation.test.ts`)

All cross-tenant tests pass via `npm test`:
- Shared-tier Company A vs Enterprise-tier Company B route to separate database bindings (`HYPERDRIVE` vs `HYPERDRIVE_ENTERPRISE`).
- Guessed order IDs, cross-company KV keys, and queries with missing `WHERE` clauses return zero rows from another company.
- Removed member's valid JWT is immediately rejected with HTTP `403 Forbidden`.
- Demoted admin's valid JWT is immediately rejected with a `403` error on admin tools (`update_company_settings`, `invite_member`, `remove_member`, `list_company_members`).
- Automated schema audit confirms **zero tools** accept `org_id`, `orgId`, `user_id`, or `userId` as input.
