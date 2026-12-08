-- Migration 0008: Per-company sales playbooks table with Forced Row-Level Security
-- Powers the per-company `company-playbook` skill served via Skills over MCP.

CREATE TABLE IF NOT EXISTS public.company_playbooks (
  org_id TEXT PRIMARY KEY NOT NULL,
  monthly_target TEXT NOT NULL DEFAULT 'Achieve steady month-over-month wholesale growth.',
  product_terms TEXT NOT NULL DEFAULT 'Standard catalog pricing; verify discounts via search_sales_policy.',
  signoff_rules TEXT NOT NULL DEFAULT 'Orders above company salesThreshold require manager sign-off.',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

REVOKE ALL ON public.company_playbooks FROM PUBLIC, stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_playbooks TO stockroom_connector;
REVOKE TRUNCATE ON public.company_playbooks FROM PUBLIC, stockroom_connector;

ALTER TABLE public.company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbooks FORCE  ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.company_playbooks;
CREATE POLICY tenant_isolation ON public.company_playbooks
  FOR ALL
  TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));
