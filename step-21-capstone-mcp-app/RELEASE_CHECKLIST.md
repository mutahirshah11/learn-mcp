# Release Checklist — Stockroom Inventory (Step 21 Capstone)

1. **Pre-release gates (local & CI):**
   - `npm run build:widgets` succeeds (4 React widgets + skill bundled).
   - `npm run typecheck` passes with 0 errors.
   - `npm run check:arch` passes (tenant boundary, RLS, SDK v2, lean bindings).
   - `npm test` passes (Vitest Workers runtime + security + DO + tenancy suite).
   - `npm run evals` passes (25/25 prompts mapped to expected tools and widgets).
   - `node scripts/verify-rls-live.mjs` confirms 0 cross-tenant leaks on Neon.
2. **Staging deploy & smoke test:**
   - `npm run deploy:staging` -> verify `GET https://learn-mcp-step-21-staging.mutahirhps.workers.dev/health` returns `200` with `environment: "staging"`.
   - Verify `/.well-known/oauth-protected-resource` returns valid metadata and unauthenticated `POST /mcp` returns `401`.
3. **Production deploy:**
   - `npm run deploy:production` -> verify `GET https://learn-mcp-step-21.mutahirhps.workers.dev/health` returns `200`.
   - Smoke-test 4 screens (`StockTable`, `ReorderForm`, `PurchaseOrderCard`, `InventoryKpiDashboard`) in both Claude and ChatGPT.
4. **Rollback procedure:**
   - Run `npm run versions:list` to inspect recent Cloudflare Worker version IDs.
   - Run `npm run rollback` (or `wrangler rollback <version-id>`) to immediately restore the last known good version.
   - Database migrations are strictly additive (`IF NOT EXISTS`), so rollbacks never break schema compatibility.
