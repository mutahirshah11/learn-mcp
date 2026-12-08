Live MCP URL: https://learn-mcp-step-16.mutahirhps.workers.dev/mcp

# Step 16: Security Hardening

## What Was Built
- **Threat Model (`SECURITY.md`)**: Ranked risks, fixes, secret rotation guide, and exact test proofs covering cross-tenant attacks, wrong-audience tokens, confirmation replay, prompt injection, stale background authority, SSRF, and secret redaction.
- **Sealed Elicitation Confirmations (`src/security.ts`)**: HMAC-SHA256 `sealRequestState` / `verifyRequestState` bound to `{ orgId, userId, toolName, argsHash, expectedPhrase, exp }` with constant-time signature comparison and 5-minute TTL, applied to `cancel_order` and `remove_member` with a two-call fallback.
- **Prompt Injection & Output Safety**: Untrusted database records are wrapped via `wrapUntrustedText()` with `untrustedData: true`, React widgets escape all text safely, and destructive tools cannot run without a sealed confirmation token.
- **Secret Hygiene & Audit Logging**: `redactSecrets()` scrubs Postgres URLs, Bearer tokens, and API keys; `writeAuditLog()` emits structured JSON audit entries without secrets or PII.

## Reflection
- **What I learned:** Binding a sealed confirmation token to `orgId`, `userId`, `toolName`, `argsHash`, and a short expiry prevents both cross-company replay and argument-swapping attacks on stateless Workers.
- **What was hard and how I got past it:** Designing elicitation confirmations that work both for clients with native form elicitation and clients without it; returning both `elicitation` metadata and a sealed `confirmationToken` solved both cleanly.
- **What I will learn next on my own:** Building a 30-prompt automated eval harness, Workers runtime observability spans, and an enforceable architecture check in Step 17.
