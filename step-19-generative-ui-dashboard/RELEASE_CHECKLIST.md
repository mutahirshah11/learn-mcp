# Release Checklist & Rollback Runbook — `learn-mcp-step-18`

## Pre-Release Gate
1. `npm run check:arch` passes (all 5 architecture boundaries intact).
2. `npm run typecheck` passes with 0 TypeScript errors.
3. `npm test` passes (all Workers runtime unit, integration, security, and cross-tenant isolation tests).
4. Deploy to staging (`npm run deploy:staging`) and verify `GET https://learn-mcp-step-18-staging.mutahirhps.workers.dev/` returns `environment: "staging"`.
5. Run automated evals (`npm run evals`) against staging; pass rate must remain >= 80%.

## Gradual Rollout (Production)
1. Upload a new Worker version without shifting 100% traffic immediately:
   ```bash
   npx wrangler versions upload
   ```
2. Route 10% of production traffic to the new version and watch Workers Logs + Traces for 5 minutes:
   ```bash
   npx wrangler versions deploy <NEW_VERSION_ID>@10 <PREV_VERSION_ID>@90 --yes
   ```
3. Promote to 100% once error rate, p99 CPU time, and 401/403 counts look healthy.

## One-Step Rollback
If errors spike or a tool regression appears after deploy:
```bash
npx wrangler rollback --yes
```
Verify immediately with:
```bash
curl -s https://learn-mcp-step-18.mutahirhps.workers.dev/
npx wrangler versions list
```

## Post-Release Watchlist (First 15 Minutes)
- **Workers Logs**: Filter `outcome = "error"` or `statusCode >= 500`.
- **Workers Traces**: Verify `db.forTenant.*` span latencies stay within normal p95 bounds.
- **Metrics**: Check request volume, error rate, and Queue consumer lag on `stockroom-events-step-18`.
