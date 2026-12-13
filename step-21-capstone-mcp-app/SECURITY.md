# Security & Threat Model — Stockroom Inventory (Step 21 Capstone)

## 1. Threat Model

| # | Threat | Impact | Mitigation | Automated Test |
| --- | --- | --- | --- | --- |
| T1 | **Unauthenticated MCP access** | Unauthorized reads/writes to warehouse stock and POs | Better Auth OAuth 2.1 + CIMD + `requireMcpAuth` checking audience `resource: <baseUrl>/mcp` on every `/mcp` call | `test/inventory.test.ts` (401 + `WWW-Authenticate`) |
| T2 | **Cross-tenant data leak (IDOR)** | Company A queries Company B's supplier, SKU, or PO number | Forced Postgres RLS on all 8 tables (`NULLIF(current_setting('app.tenant_id', true), '')`) + composite FKs `(organization_id, id)` + tenant-scoped KV/DO keys | `tests/tenancy/isolation.test.ts`, `scripts/verify-rls-live.mjs` |
| T3 | **Stale role / removed staff** | Demoted or removed employee approves a PO using an unexpired JWT | `resolveTenantContextFromClaims` re-queries D1 `member` table on every request; `TOOL_ADMIN_ONLY` blocks `member` role on `approve_purchase_order`, `cancel_purchase_order`, `update_reorder_playbook` | `test/inventory.test.ts` (`checkToolAuthorization`) |
| T4 | **Accidental or malicious PO cancellation** | Model cancels an active PO without explicit human approval | Two-step HMAC-SHA256 sealed `requestState` token (`sealRequestState` / `verifyRequestState`) bound to `orgId`, `userId`, `toolName`, `argsHash`, 5-min TTL, and exact typed `poNumber` | `test/inventory.test.ts` (valid, wrong phrase, cross-org replay, expired, tampered) |
| T5 | **Indirect prompt injection via supplier/PO notes** | Malicious note in DB tricks model into cancelling POs or exfiltrating data | All outsider-written supplier, product, and PO notes are wrapped in `<untrusted_data>...</untrusted_data>` with nested closing tags stripped | `test/inventory.test.ts` (`wrapUntrustedText`) |
| T6 | **SSRF via event webhook URLs** | Attacker registers `http://169.254.169.254` or `https://localhost` | `validateWebhookUrl` enforces HTTPS and rejects localhost, loopback, link-local, RFC1918, and `.internal` hosts | `test/inventory.test.ts` (`validateWebhookUrl`) |
| T7 | **Secret leakage in logs & write flooding** | DB credentials or tokens appear in Cloudflare Logs; runaway loops spam writes | `redactSecrets()` scrubs Postgres URLs, Bearer tokens, and API keys before logging; per-user Durable Object enforces sliding-window write rate limit (20 writes/min) | `test/inventory.test.ts` (`redactSecrets`, `UserState` rate limit) |
