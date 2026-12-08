Live MCP URL: https://learn-mcp-step-17.mutahirhps.workers.dev/mcp

# Step 17: Testing, Evals and Observability

## What Was Built
- **Workers Runtime Test Suite (`vitest` + `@cloudflare/vitest-plugin`)**: 13 test files covering tools, resources, prompts, widgets, Durable Objects, Queues, Workflows, Tasks, Events, Security Hardening, Observability, and Cross-Tenant Isolation (`tests/tenancy/isolation.test.ts`).
- **30-Prompt Eval Set (`evals/prompts.json`, `evals/results.md`, `scripts/run-evals.mjs`)**:
  - `npm run evals` supports **both** `OPENAI_API_KEY` (OpenAI Responses API) and `ANTHROPIC_API_KEY` (Claude Messages API) so automated evals can run with $0 Anthropic API credits (per Quratulain Zero-Cost AI Workflow).
  - Includes a whole-tool-set overlap review in `evals/results.md`.
- **Observability (`src/observability.ts`, `OBSERVABILITY.md`, `wrangler.jsonc`)**:
  - Enabled Workers Logs and Traces (`head_sampling_rate: 1`).
  - Added `withSpan()` custom spans and `logToolCall()` structured JSON logs (secrets redacted, zero PII).
- **Architecture Boundaries & CI Gate (`ARCHITECTURE.md`, `scripts/check-architecture.sh`, `scripts/check-architecture.mjs`, `.github/workflows/step-17-ci.yml`)**:
  - Enforces 5 strict boundaries (`RULE-DB-DRIVER`, `RULE-TENANT-KEYS`, `RULE-NO-TENANT-INPUT`, `RULE-WIDGET-SANDBOX`, `RULE-SECRETS`) on every push in GitHub Actions CI.

## Deliberate Architecture Check Failure Proof
Temporarily added `import { Pool } from 'pg';` to line 1 of `src/sales.ts` (without committing) and ran `npm run check:arch`:

```text
FAIL [RULE-DB-DRIVER] src/sales.ts:1 -> import { Pool } from 'pg';
Architecture check FAILED with 1 violation(s).
```

After undoing the edit, `npm run check:arch` returned:

```text
Architecture check PASSED (all 5 boundaries intact).
```

## Pending Manual Items
- Run `npm run evals` with `OPENAI_API_KEY` + `STAGING_BEARER_TOKEN` in `.dev.vars` (or complete the manual 30-prompt pass in Claude & ChatGPT).
- Capture CI, eval results, and Cloudflare trace screenshots (`claude.png`, `chatgpt.png`).

## Reflection
- **What I learned:** Automated tests prove code correctness, evals prove the model picks the right tool from descriptions, and executable architecture checks keep coding agents inside tenant-isolation boundaries on every commit.
- **What was hard and how I got past it:** Making the eval harness work at $0 extra spend without Anthropic API credits; adding dual OpenAI Responses API + Anthropic Messages API support in `scripts/run-evals.mjs` lets us run the exact same 30-prompt suite with an OpenAI key or manual fallback.
- **What I will learn next on my own:** Multi-environment staging/production deploys, CI/CD release gates, and one-step rollbacks in Step 18.
