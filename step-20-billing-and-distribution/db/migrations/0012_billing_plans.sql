-- Step 20: Billing Plans, Company Subscriptions, Checkout Session Binding & Idempotent Webhook Events

CREATE TABLE IF NOT EXISTS public.billing_plans (
  plan_id TEXT PRIMARY KEY CHECK (plan_id IN ('free', 'pro', 'team')),
  display_name TEXT NOT NULL,
  monthly_price_usd NUMERIC(10, 2) NOT NULL,
  monthly_tool_limit INTEGER NOT NULL,
  allows_background_jobs BOOLEAN NOT NULL DEFAULT FALSE
);

INSERT INTO public.billing_plans (plan_id, display_name, monthly_price_usd, monthly_tool_limit, allows_background_jobs)
VALUES
  ('free', 'Free Starter', 0.00, 100, FALSE),
  ('pro', 'Pro Growth', 29.00, 5000, TRUE),
  ('team', 'Team Scale', 99.00, 25000, TRUE)
ON CONFLICT (plan_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.company_subscriptions (
  org_id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES public.billing_plans(plan_id) DEFAULT 'free',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'past_due', 'cancelled')),
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  last_event_created_at BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.stripe_checkout_sessions (
  session_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  requested_by_user_id TEXT NOT NULL,
  target_plan_id TEXT NOT NULL REFERENCES public.billing_plans(plan_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.stripe_processed_events (
  event_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  event_created BIGINT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.company_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_subscriptions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS company_subscriptions_tenant_isolation ON public.company_subscriptions;
CREATE POLICY company_subscriptions_tenant_isolation ON public.company_subscriptions
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE public.stripe_checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stripe_checkout_sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stripe_checkout_sessions_tenant_isolation ON public.stripe_checkout_sessions;
CREATE POLICY stripe_checkout_sessions_tenant_isolation ON public.stripe_checkout_sessions
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE public.stripe_processed_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stripe_processed_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stripe_processed_events_tenant_isolation ON public.stripe_processed_events;
CREATE POLICY stripe_processed_events_tenant_isolation ON public.stripe_processed_events
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

-- Narrow SECURITY DEFINER lookup for unauthenticated Stripe webhooks:
-- returns ONLY the org_id and target_plan_id recorded server-side when the Checkout session was created.
CREATE OR REPLACE FUNCTION public.lookup_org_for_checkout_session(p_session_id TEXT)
RETURNS TABLE (org_id TEXT, target_plan_id TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.org_id, s.target_plan_id
  FROM public.stripe_checkout_sessions s
  WHERE s.session_id = p_session_id
  LIMIT 1;
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    GRANT SELECT ON TABLE public.billing_plans TO stockroom_connector;
    GRANT SELECT, INSERT, UPDATE ON TABLE public.company_subscriptions TO stockroom_connector;
    GRANT SELECT, INSERT ON TABLE public.stripe_checkout_sessions TO stockroom_connector;
    GRANT SELECT, INSERT ON TABLE public.stripe_processed_events TO stockroom_connector;
    GRANT EXECUTE ON FUNCTION public.lookup_org_for_checkout_session(TEXT) TO stockroom_connector;
  END IF;
END
$$;
