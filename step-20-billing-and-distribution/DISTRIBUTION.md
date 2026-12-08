# Directory Distribution & Submission Package — Stockroom Sales Assistant (`learn-mcp-step-20`)

## 1. Public Directory vs Custom Connector Decision
- **Claude Connectors Directory**: Public listing for Stockroom's multi-tenant Sales Assistant (reaches SMB distributors & retailers directly).
- **ChatGPT Plugin Directory**: Public listing with `CHATGPT_LISTING_MODE="true"` configured on the ChatGPT-dedicated environment so monthly limits are enforced while in-chat upgrade links and pricing promotions are omitted per OpenAI Plugin Guidelines section 5.1.
- **Enterprise Custom Connectors**: Dedicated Neon database tier (`tenants.tier = 'enterprise'`) shared as a private custom connector URL.

## 2. Claude Connectors Directory & ChatGPT Plugin Review Checklist
- [x] Streamable HTTP MCP endpoint over HTTPS (`/mcp`) with OAuth 2.1 + PKCE + `/.well-known/oauth-protected-resource`
- [x] Every tool has accurate annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`)
- [x] Destructive tools (`cancel_order`, `remove_member`) require explicit user confirmation (form-mode elicitation + HMAC-sealed `requestState`)
- [x] Payment occurs strictly outside the chat on Stripe Checkout (URL-mode elicitation; zero card collection in chat or widgets)
- [x] Plan & usage enforcement runs server-side per company in Durable Objects (`org:<orgId>:billing`)
- [x] `CHATGPT_LISTING_MODE` toggle removes upgrade links/promos for OpenAI section 5.1 compliance
- [x] Threat model (`SECURITY.md`), observability runbook (`OBSERVABILITY.md`), and automated architecture checks (`ARCHITECTURE.md`)
- [ ] Reviewer test account seeded & verified before actual submission
- [ ] Final production custom domain & public `/privacy` and `/terms` pages hosted

## 3. Privacy Policy (Draft)
Stockroom Sales Assistant accesses only the sales orders, customers, products, policies, and settings belonging to the authenticated user's selected company. Data is isolated per company via Postgres Row-Level Security (`FORCE ROW LEVEL SECURITY`) and tenant-scoped Durable Objects. We do not sell customer data, do not log personal data or secrets in Workers Logs, and process billing exclusively through Stripe (PCI-DSS compliant). Users may request data deletion via their company admin or `privacy@stockroom.example.com`.

## 4. Terms of Service (Draft)
Use of Stockroom Sales Assistant is subject to your company's active plan (`Free Starter`, `Pro Growth`, or `Team Scale`). Monthly tool-call quotas reset on the 1st of each UTC month. Subscriptions may be cancelled at any time; upon cancellation, background jobs halt immediately at their next runtime check.

## 5. Reviewer Test Account Plan
- **Test Account**: `reviewer-demo@stockroom.example.com` (Company: `Stockroom Demo Co`, role: `owner`, seeded with 10 customers, 12 products, 43 orders, and sample policies).
- **Screenshots Required for Submission**:
  1. OAuth sign-in & consent screen showing company binding.
  2. Generative UI `KpiDashboard` widget (`get_dashboard_overview`).
  3. Interactive `OrdersTable` + `SalesChart` widgets.
  4. `PlanUsage` widget (`get_my_plan`) showing usage meter (and Stripe upgrade link in Claude).
  5. Destructive confirmation prompt (`cancel_order`).

## 6. What Is Still Missing Before Submitting Live
1. Configure Stripe test-mode secrets (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_PRO`, `STRIPE_PRICE_TEAM`) in Cloudflare Workers and register `https://learn-mcp-step-20.mutahirhps.workers.dev/api/stripe/webhook` in Stripe Dashboard.
2. Attach a custom domain (e.g. `mcp.stockroom.app`) and publish the Privacy Policy and Terms URLs.
3. Capture final directory screenshots in Claude and ChatGPT.
