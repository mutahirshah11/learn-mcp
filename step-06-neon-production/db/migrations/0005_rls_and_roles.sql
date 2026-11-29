-- Migration 0005: Least-privilege connector role & Forced Row-Level Security (RLS)
-- Implements Book Lessons 19.8, 19.9, and 19.10:
--   1. Least-privilege role (stockroom_connector) with NOBYPASSRLS, no DDL, no TRUNCATE.
--   2. ENABLE + FORCE ROW LEVEL SECURITY on every business table.
--   3. USING and WITH CHECK policies bound to current_setting('app.tenant_id', true),
--      failing closed (returns NULL -> matches zero rows) whenever app.tenant_id is unset.
--   4. Revokes TRUNCATE (RLS does not apply to TRUNCATE) and restricts SECURITY DEFINER / views.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    CREATE ROLE stockroom_connector
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS;
  ELSE
    ALTER ROLE stockroom_connector
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS;
  END IF;
END
$$;

-- Least-privilege grants: DML only on business tables, read-only on staging.flat_sales, no DDL, no TRUNCATE
REVOKE ALL ON SCHEMA public FROM stockroom_connector;
GRANT USAGE ON SCHEMA public TO stockroom_connector;
GRANT USAGE ON SCHEMA staging TO stockroom_connector;

REVOKE ALL ON public.customers, public.categories, public.products, public.orders, public.order_items
  FROM PUBLIC, stockroom_connector;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.customers, public.categories, public.products, public.orders, public.order_items
  TO stockroom_connector;

GRANT SELECT ON staging.flat_sales TO stockroom_connector;

-- Explicitly revoke TRUNCATE (RLS does not apply to TRUNCATE)
REVOKE TRUNCATE ON public.customers, public.categories, public.products, public.orders, public.order_items
  FROM PUBLIC, stockroom_connector;

-- Ensure no future views/functions accidentally grant elevated access to connector
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM stockroom_connector;

-- Enable AND Force Row-Level Security on every business table
ALTER TABLE public.customers   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers   FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.categories  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories  FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.products    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products    FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.orders      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders      FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items FORCE  ROW LEVEL SECURITY;

-- Policies: USING controls reads/updates/deletes; WITH CHECK controls inserts/updates.
-- Fails closed when app.tenant_id is unset or empty.
DROP POLICY IF EXISTS tenant_isolation ON public.customers;
CREATE POLICY tenant_isolation ON public.customers
  FOR ALL
  TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

DROP POLICY IF EXISTS tenant_isolation ON public.categories;
CREATE POLICY tenant_isolation ON public.categories
  FOR ALL
  TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

DROP POLICY IF EXISTS tenant_isolation ON public.products;
CREATE POLICY tenant_isolation ON public.products
  FOR ALL
  TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

DROP POLICY IF EXISTS tenant_isolation ON public.orders;
CREATE POLICY tenant_isolation ON public.orders
  FOR ALL
  TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

DROP POLICY IF EXISTS tenant_isolation ON public.order_items;
CREATE POLICY tenant_isolation ON public.order_items
  FOR ALL
  TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));
