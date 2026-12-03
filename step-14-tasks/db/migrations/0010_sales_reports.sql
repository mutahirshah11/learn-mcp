-- Migration 0010: Durable sales_reports table with Forced Row-Level Security
-- Powers Step 13 Cloudflare Workflows (and Step 14 MCP Tasks).

CREATE TABLE IF NOT EXISTS public.sales_reports (
  org_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'input_required', 'awaiting_approval', 'published', 'refused', 'failed', 'cancelled')),
  current_step TEXT NOT NULL DEFAULT 'queued',
  progress_percent INTEGER NOT NULL DEFAULT 0 CHECK (progress_percent >= 0 AND progress_percent <= 100),
  summary_json JSONB,
  approved_by_user_id TEXT,
  published_at TIMESTAMPTZ,
  refusal_reason TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, run_id)
);

REVOKE ALL ON public.sales_reports FROM PUBLIC, stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sales_reports TO stockroom_connector;
REVOKE TRUNCATE ON public.sales_reports FROM PUBLIC, stockroom_connector;

ALTER TABLE public.sales_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_reports FORCE  ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.sales_reports;
CREATE POLICY tenant_isolation ON public.sales_reports
  FOR ALL
  TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));
