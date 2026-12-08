# Architecture Boundaries — `learn-mcp-step-17`

Because coding agents author most changes from this point on, these five boundaries are enforced automatically by `scripts/check-architecture.sh` (and `scripts/check-architecture.mjs`) in CI on every push. Never edit a boundary rule and the code it governs in the same commit.

## Enforced Rules

1. **Single Database Entry Point (`RULE-DB-DRIVER`)**
   - Only `src/db.ts` may import `@neondatabase/serverless` or `pg`, open a database transaction, or call `set_config('app.current_org_id', ...)`.
   - Tools, resources, prompts, and widgets (`src/index.ts`, `src/sales*.ts`, `src/retrieval.ts`, `widgets/*`) must go through `forTenant(env, ctx, fn)`.

2. **Single Tenant Key / DO Name Builder (`RULE-TENANT-KEYS`)**
   - Only `src/tenant.ts` may construct raw `org:` KV keys or Durable Object names. All callers must use `tenantKey()` or `tenantObjectName()`.

3. **Zero Caller-Supplied Tenant/User IDs in Tool Schemas (`RULE-NO-TENANT-INPUT`)**
   - No tool `inputSchema` in `src/` may declare `orgId`, `org_id`, `userId`, or `user_id` fields. Identity always comes from the verified OAuth token + live D1 lookup.

4. **Widget Sandbox Isolation (`RULE-WIDGET-SANDBOX`)**
   - Files under `widgets/` may never import from `../src/`, database drivers, or `cloudflare:workers`, and may never use `dangerouslySetInnerHTML`.

5. **Secret Read Boundaries (`RULE-SECRETS`)**
   - `BETTER_AUTH_SECRET`, `CONFIRMATION_SECRET`, `DATABASE_URL`, `CONNECTOR_DATABASE_URL`, and `ENTERPRISE_DATABASE_URL` may only be referenced in `src/auth.ts`, `src/db.ts`, and `src/security.ts`.

## What Static Checks Cannot Catch
- Runtime logic bugs inside a valid `forTenant` callback (covered by `tests/tenancy/isolation.test.ts` and `test/rls-matrix.test.ts`).
- Prompt-level tool selection regressions (covered by `evals/prompts.json` + `npm run evals`).
- Indirect secret leakage via third-party library error messages (mitigated by `redactSecrets()` and tested in `test/security.test.ts`).
