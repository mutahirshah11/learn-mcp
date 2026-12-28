Live MCP URL (Production): https://learn-mcp-step-18.mutahirhps.workers.dev/mcp
Staging MCP URL: https://learn-mcp-step-18-staging.mutahirhps.workers.dev/mcp

# Step 18: Deploying and Testing on claude.ai, Claude Desktop and ChatGPT

## What Was Built
- **Multi-Environment Wrangler Config (`wrangler.jsonc`)**:
  - Production: `learn-mcp-step-18` (`ENVIRONMENT=production`, KV `bc8930727eda4fa3b9b9050240df2d62`, Workflow `generate-sales-report-step-18`, Queue `stockroom-events-step-18`).
  - Staging: `learn-mcp-step-18-staging` (`ENVIRONMENT=staging`, separate KV `05dbc3a7eab14c9e8ab28a7cbfbf43bf`, separate Workflow `generate-sales-report-step-18-staging`).
  - Secrets (`BETTER_AUTH_SECRET`, `CONFIRMATION_SECRET`, `CONNECTOR_DATABASE_URL`, `ENTERPRISE_DATABASE_URL`) configured separately in both environments.
- **CI/CD Pipeline (`.github/workflows/step-18-deploy.yml`)**:
  - Runs `typecheck`, `check-architecture.sh`, and full Vitest + cross-tenant isolation suite on every push/PR.
  - Deploys to staging on `main`, runs the Step 17 eval gate (`npm run evals`), and gates production deploys behind manual approval (`environment: production`).
- **Cross-Client Manual Test Plan (`CROSS_CLIENT_TEST_PLAN.md`)** and **Release Checklist & Rollback Runbook (`RELEASE_CHECKLIST.md`)**.

## Practice Rollback Verification
Executed a live one-step rollback on `learn-mcp-step-18`:
- Rolled back from `0fc3fdaf-1a83-43fa-abd8-ef1279bc731f` -> `637b1965-b51f-4c58-b1e1-7199f25100b2` via `npx wrangler rollback --yes --message "Step 18 practice rollback verification"` (`SUCCESS: Worker Version 637b1965-b51f-4c58-b1e1-7199f25100b2 has been deployed to 100% of traffic`).
- Then restored `0fc3fdaf-1a83-43fa-abd8-ef1279bc731f` (with all 4 secrets active) as the live production version.

## Project Defence Video
- **Defence video link:** https://drive.google.com/file/d/1Anwyxatz4mobvgWXhFsFEp54JyINvw7V/view?usp=drive_link

## Reflection
- **What I learned:** Separating staging and production bindings, gating releases behind automated tests + evals + manual approval, and rehearsing a real `wrangler rollback` turn a working prototype into a reliable client service.
- **What was hard and how I got past it:** Remembering that `wrangler secret put` creates a new Worker version, so rolling back one step during the drill reverted before the final secret; restoring the latest version ID cleanly completed the drill while keeping all 4 secrets live.
- **What I will learn next on my own:** Refactoring our widgets into a composable generative UI dashboard library in Step 19.
