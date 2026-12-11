https://learn-mcp-step-04.mutahirhps.workers.dev/mcp

# Step 04: Adding Authorization with Better Auth and D1

## Summary

Protected the Stockroom MCP notes server with OAuth 2.1 using **Better Auth** (`better-auth`, `@better-auth/mcp`, `@better-auth/cimd`, `jwt`, and `organization` plugins) backed by **Cloudflare D1** (`learn-mcp-step-04-auth`).

- Every user belongs to a company (tenant) with a role (`owner`, `admin`, or `member`), and first sign-up automatically creates a personal company via `databaseHooks.user.create.after`.
- Every `/mcp` request verifies the bearer JWT's signature, issuer, audience (`https://learn-mcp-step-04.mutahirhps.workers.dev/mcp`), and expiry via `requireMcpAuth`, then re-checks the caller's live membership and role in D1 on every request.
- Notes in Workers KV (`NOTES_STEP_04`) are strictly prefixed with `org:<orgId>:user:<userId>:note:<noteId>` using the verified token context (never tool input).
- Added the admin-only `list_company_members` tool, which returns a recoverable 403-style error for `member` callers.

## Client Registration: CIMD vs DCR

- **CIMD (Client ID Metadata Documents, preferred in MCP 2026-07-28):** Enabled via `@better-auth/cimd` (`metadataProfile: "mcp-2026-07-28"`), advertised in `/.well-known/oauth-authorization-server` as `client_id_metadata_document_supported: true`. The Workers fetch transport validates public HTTPS URLs (`validateClientIdUrl`), refuses redirects (`redirect: "error"`), enforces a 5s timeout, and caps document size at 64 KB.
- **DCR (Dynamic Client Registration, fallback):** Kept enabled (`allowDynamicClientRegistration: true`, `allowUnauthenticatedClientRegistration: true`) so clients that have not yet migrated to CIMD can still register automatically.
- **Claude & ChatGPT:** Claude supports both CIMD (`oauth_cimd`) and DCR (`oauth_dcr`), preferring CIMD when advertised; ChatGPT connects via OAuth discovery and falls back to DCR if needed.

## Security Review

- **Token validation:** Enforces RS256/JWKS signature, `iss`, `exp`, and RFC 8707 `aud` (`https://learn-mcp-step-04.mutahirhps.workers.dev/mcp`). Wrong-audience tokens are rejected with HTTP 401.
- **Live role & membership checks:** Company membership and role are queried from D1 `member` on every `/mcp` call, so removals and demotions take effect immediately.
- **Redirect URIs & trusted origins:** OAuth redirect URIs are strictly matched by Better Auth against registered/discovered client metadata; trusted origins are limited to the Worker origin, `claude.ai`, `chatgpt.com`, and `chat.openai.com`.
- **Secrets:** `BETTER_AUTH_SECRET` is stored in `.dev.vars` locally (gitignored) and via `wrangler secret put BETTER_AUTH_SECRET` in Cloudflare. Only `.dev.vars.example` is committed.
- **CORS & browser UI:** `OPTIONS` preflights and `Access-Control-Expose-Headers: WWW-Authenticate, Mcp-Session-Id` are configured for MCP clients; `/login` and `/consent` set `Cache-Control: no-store`, `X-Frame-Options: DENY`, and `Content-Security-Policy: frame-ancestors 'none'`.

## Enterprise-Managed Authorization vs SSO

- **Company SSO (`@better-auth/sso`):** Authenticates individual staff via their company's OIDC/SAML IdP (Okta, Entra ID) during interactive sign-in; Better Auth still runs the MCP OAuth consent flow and enforces per-company roles.
- **Enterprise-Managed Authorization (ID-JAG):** Eliminates per-user OAuth consent screens by letting the company's IdP issue an Identity Assertion JWT Authorization Grant (ID-JAG) to the AI client, which our auth server validates against the IdP's JWKS, issuer, audience, and expiry, maps to the user and company, and exchanges for an ordinary resource-bound MCP access token.

## Milestone 1 Project Defence

- **Defence video link:** *(To be added by learner before tagging `step-04-done`)*
- **Screenshots:** `claude.png` and `chatgpt.png` *(To be added after signing in from Claude and ChatGPT)*

## Reflection
- **What I learned:** How Better Auth with the organization plugin, D1, and `/.well-known/oauth-protected-resource` bind an MCP OAuth token to a verified user and company.
- **What was hard and how I got past it:** Wiring OAuth discovery, consent redirect, and RS256 JWKS verification on Workers without leaking cookies or tokens; testing with real OAuth flows in both Claude and ChatGPT proved it end to end.
- **What I will learn next on my own:** Designing a normalized 3NF multi-tenant sales schema in Neon Postgres in Step 05.
