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

## Live Stripe Test-Mode Verification (Completed)
- Created Stripe test-mode recurring prices (`price_1UlFxSDHfpD7HUdIdL0Vdm3H` Pro Growth $29/mo, `price_1UlFxTDHfpD7HUdI2xJnO8sQ` Team Scale $99/mo) and registered signed webhook `we_1UlFxTDHfpD7HUdIUNuLMFY5` → `https://learn-mcp-step-20.mutahirhps.workers.dev/api/stripe/webhook`.
- Verified `get_my_plan` before upgrade (`Free Starter`, 0/100 calls) in both Claude and ChatGPT (`claude-before-upgrade.png`, `chatgpt-before-upgrade.png`).
- Triggered `upgrade_plan(targetPlan="pro")` → opened real Stripe Test-Mode Checkout outside chat → completed test card payment (`4242...`) → Stripe delivered signed `checkout.session.completed` webhook → `get_my_plan` confirmed **Pro Growth (5,000 monthly calls)** live in both Claude (`claude.png`) and ChatGPT (`chatgpt.png`).

## Reflection
- **What I learned:** Billing security in MCP servers means the server owns plan checks, session-to-company binding, idempotency, and monotonic event ordering — never trusting the model, widget, or Stripe metadata.
- **What was hard and how I got past it:** Preventing concurrent tool calls from racing past a monthly quota while keeping per-company isolation; routing monthly counters through a company-scoped Durable Object (`org:<orgId>:billing`) serialized all 20 concurrent test calls cleanly.
- **What I will learn next on my own:** Applying the entire Agent Factory Stack to a brand-new product (Stockroom Inventory) in the Step 21 capstone.
