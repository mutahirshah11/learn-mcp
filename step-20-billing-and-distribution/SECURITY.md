# Security Threat Model & Hardening — `learn-mcp-step-16`

## 1. Assets to Protect
- **Per-company business data** in Neon Postgres (`customers`, `products`, `orders`, `order_items`, `company_settings`, `policy_passages`, `company_playbooks`, `bulk_imports`, `sales_reports`, `event_outbox`).
- **Identity & tenant membership** in Cloudflare D1 (`user`, `organization`, `member`, `jwks`, `tenants`).
- **Per-user & per-company state** in Durable Objects (`UserState` drafts, rate limits, event subscriptions) and KV (`SETTINGS_KV`).
- **Worker secrets**: `BETTER_AUTH_SECRET`, `CONFIRMATION_SECRET`, `CONNECTOR_DATABASE_URL`, `ENTERPRISE_DATABASE_URL`.

## 2. Attackers & Entry Points
- **External unauthenticated attacker** hitting `/mcp`, `/.well-known/*`, `/api/auth/*`.
- **Authenticated user from Company A** attempting cross-tenant reads/writes/replays against Company B (guessed IDs, forged `org_id`, replayed confirmation tokens, shared caches).
- **Demoted or removed employee** with an in-flight queue job, Workflow approval, or webhook subscription.
- **Prompt injection via outsider-written data** (customer names, CSV rows, product descriptions, event payloads).
- **Malicious webhook URL** attempting SSRF against Cloudflare internal or cloud metadata endpoints.

## 3. Ranked Risks, Fixes & Proof Tests

| Rank | Risk | Fix Implemented | Proving Test |
| --- | --- | --- | --- |
| 1 | **Cross-tenant data access / guessed IDs** | Verified JWT -> live D1 `resolveTenantContextFromClaims`; Forced RLS (`forTenant` + `set_config`); identical not-found errors; zero `orgId`/`userId` tool inputs; `cacheScope: "private"` on tenant-scoped responses. | `tests/tenancy/isolation.test.ts`, `test/rls-matrix.test.ts` |
| 2 | **Wrong-audience or expired token replay** | `requireMcpAuth` validates RS256 JWKS signature, exact `iss`, exact `aud` (`<baseUrl>/mcp`), and `exp`; user tokens are never passed through to downstream services. | `test/security.test.ts` ("refuses a JWT issued for a different audience", "refuses an expired JWT") |
| 3 | **Unconfirmed destructive actions & confirmation replay** | Destructive tools (`cancel_order`, `remove_member`) require form-mode elicitation + HMAC-SHA256 sealed `requestState` (`src/security.ts`) bound to `{ orgId, userId, toolName, argsHash, expectedPhrase, exp }` with constant-time verification and 5-minute TTL, plus two-call fallback. | `test/security.test.ts` ("seals and verifies elicitation confirmation state and refuses tampered, expired, modified-args, and cross-company replays") |
| 4 | **Prompt injection via database / CSV / event text (OWASP LLM01)** | `wrapUntrustedText` strips embedded boundary tags and wraps untrusted business records in `<untrusted_data>` with `untrustedData: true`; React widgets render text nodes only (never `dangerouslySetInnerHTML`); destructive tools still require out-of-band confirmation. | `test/security.test.ts` ("wraps outsider-written injected text as untrusted data and prevents unconfirmed destructive writes") |
| 5 | **Stale authority in background work** | Queue consumers (`imports.ts`, `events.ts`) and Workflows (`workflows.ts`) re-check live D1 membership and role (`resolveTenantContextForEnvelope`) right before every consequential write/publish/delivery. | `test/imports.test.ts`, `test/workflows.test.ts`, `test/events.test.ts` |
| 6 | **Webhook SSRF** | `validateWebhookUrl` requires `https://`, blocks `localhost`, `.local`, `.internal`, IPv6 literals, and private/loopback/metadata IPv4 ranges, and sends with `redirect: "manual"`. | `test/events.test.ts` |
| 7 | **Secret leakage in logs/errors** | `redactSecrets` scrubs Postgres URLs, Bearer tokens, Stripe/Anthropic/OpenAI keys, and configured secret values; `writeAuditLog` logs structured JSON metadata only. | `test/security.test.ts` ("redacts secrets, Postgres URLs, Bearer tokens, and API keys") |
| 8 | **Over-privileged tools & abuse** | `checkToolAuthorization` enforces admin/owner role on all admin/destructive tools; `UserState` DO enforces 20 writes/min sliding-window rate limit per user. | `test/security.test.ts`, `test/user-state.test.ts` |

## 4. Secret Rotation Procedure
1. **`CONFIRMATION_SECRET`**: Generate a new 32-byte hex secret and run `npx wrangler secret put CONFIRMATION_SECRET`. In-flight 5-minute confirmation tokens expire naturally and callers re-request confirmation.
2. **`BETTER_AUTH_SECRET`**: Generate a new 32-byte secret and run `npx wrangler secret put BETTER_AUTH_SECRET` (existing browser sessions re-authenticate cleanly).
3. **`CONNECTOR_DATABASE_URL` / `ENTERPRISE_DATABASE_URL`**: Rotate the `stockroom_connector` password in Neon, update via `npx wrangler secret put`, and verify `/mcp` health.
