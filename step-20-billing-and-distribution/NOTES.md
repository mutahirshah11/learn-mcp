Live MCP URL: https://learn-mcp-step-20.mutahirhps.workers.dev/mcp
Stripe Webhook URL: https://learn-mcp-step-20.mutahirhps.workers.dev/api/stripe/webhook

# Step 20: Billing and Distribution

## What Was Built
- **Three Plans (`db/migrations/0012_billing_plans.sql`, `src/billing.ts`)**:
  - `free` (Free Starter — $0/mo, 100 calls/mo, no background jobs)
  - `pro` (Pro Growth — $29/mo, 5,000 calls/mo, background jobs enabled)
  - `team` (Team Scale — $99/mo, 25,000 calls/mo, background jobs enabled)
- **Server-Side Stripe Checkout & Signed Webhook (`POST /api/stripe/webhook`)**:
  - Rejects `sk_live_` keys (test mode only).
  - Admin/owner-only upgrade (`upgrade_plan`) binds `sessionId -> orgId` server-side; webhook resolves the company ONLY from the stored session record (never Stripe metadata).
  - Verifies `Stripe-Signature` HMAC-SHA256 with 5-minute replay window, deduplicates by `event.id`, and ignores older out-of-order events (`event.created < lastEventCreated`).
- **Per-Company Atomic Usage Metering (`org:<orgId>:billing` DO)**:
  - Every `tools/call` (except `get_my_plan` and `upgrade_plan`) atomically checks and increments the company's monthly counter in a single-threaded Durable Object so concurrent bursts cannot bypass limits.
  - `get_my_plan` renders the `PlanUsage` React widget (no checkout form inside the widget); `upgrade_plan` returns a URL-mode elicitation + plain link fallback.
  - `CHATGPT_LISTING_MODE` env var hides upgrade links/promos for OpenAI Plugin Guidelines section 5.1 compliance.
- **All 6 Billing Attack Tests (`test/billing.test.ts`)**: non-admin upgrade refused (403), cross-company metadata spoofing blocked, duplicate event idempotent, out-of-order older event ignored, 20 concurrent calls capped atomically, and mid-run cancellation halts background work.
- **Directory Package (`DISTRIBUTION.md`)**: Claude Connectors Directory + ChatGPT Plugin Directory checklists, Privacy Policy & Terms drafts, and reviewer test account plan.

## Pending Manual Steps (Requires Your Stripe Test-Mode Account)
1. In your free Stripe account (**Test mode**), create two recurring prices (`Pro Growth $29/mo`, `Team Scale $99/mo`) and a webhook pointing to `https://learn-mcp-step-20.mutahirhps.workers.dev/api/stripe/webhook` for `checkout.session.completed` and `customer.subscription.deleted`.
2. Upload the 4 test-mode secrets to `learn-mcp-step-20`:
   - `npx wrangler secret put STRIPE_SECRET_KEY` (`sk_test_...`)
   - `npx wrangler secret put STRIPE_WEBHOOK_SECRET` (`whsec_...`)
   - `npx wrangler secret put STRIPE_PRICE_PRO` (`price_...`)
   - `npx wrangler secret put STRIPE_PRICE_TEAM` (`price_...`)
3. Run a test-mode upgrade, verify `get_my_plan` in Claude & ChatGPT, and capture `claude.png` + `chatgpt.png`.

## Reflection
- **What I learned:** Billing security in MCP servers means the server owns plan checks, session-to-company binding, idempotency, and monotonic event ordering — never trusting the model, widget, or Stripe metadata.
- **What was hard and how I got past it:** Preventing concurrent tool calls from racing past a monthly quota while keeping per-company isolation; routing monthly counters through a company-scoped Durable Object (`org:<orgId>:billing`) serialized all 20 concurrent test calls cleanly.
- **What I will learn next on my own:** Applying the entire Agent Factory Stack to a brand-new product (Stockroom Inventory) in the Step 21 capstone.
