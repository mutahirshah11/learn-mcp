-- Migration 0006: Per-company settings table with Forced Row-Level Security
-- Stored in Neon (both shared and enterprise databases) and cached in Workers KV under org:<orgId>:settings.

CREATE TABLE IF NOT EXISTS public.company_settings (
  org_id TEXT PRIMARY KEY NOT NULL,
  currency TEXT NOT NULL DEFAULT 'PKR' CHECK (currency IN ('PKR', 'USD', 'EUR', 'GBP', 'AED')),
  fiscal_year_start_month INTEGER NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold NUMERIC(12, 2) NOT NULL DEFAULT 5000.00 CHECK (sales_threshold >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

REVOKE ALL ON public.company_settings FROM PUBLIC, stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_settings TO stockroom_connector;
REVOKE TRUNCATE ON public.company_settings FROM PUBLIC, stockroom_connector;

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE  ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.company_settings;
CREATE POLICY tenant_isolation ON public.company_settings
  FOR ALL
  TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));
