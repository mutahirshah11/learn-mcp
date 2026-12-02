-- Migration 0004: Third Normal Form (3NF) + Multi-Tenant Composite Keys
-- Rule: No transitive dependencies (customer_city depends on customer, not order;
-- category_tax_rate depends on category, not product).
-- Deliberate copy on purpose: order_items.unit_price stores the historical sale price.
-- Multi-tenancy: Every table carries org_id, and every PK and FK includes org_id
-- so no row can ever reference another company's row.

CREATE TABLE IF NOT EXISTS public.customers (
  org_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  city TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE IF NOT EXISTS public.categories (
  org_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  name TEXT NOT NULL,
  tax_rate NUMERIC(4, 2) NOT NULL CHECK (tax_rate >= 0 AND tax_rate <= 1),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS public.products (
  org_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  unit_price NUMERIC(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, sku),
  FOREIGN KEY (org_id, category_id)
    REFERENCES public.categories (org_id, category_id)
    ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.orders (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'shipped', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id)
    REFERENCES public.customers (org_id, customer_id)
    ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.order_items (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  -- Copy on purpose: locks in the price at time of sale even when products.unit_price changes.
  unit_price NUMERIC(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, line_no),
  FOREIGN KEY (org_id, order_id)
    REFERENCES public.orders (org_id, order_id)
    ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id)
    REFERENCES public.products (org_id, product_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_orders_org_date ON public.orders (org_id, order_date DESC);
CREATE INDEX IF NOT EXISTS idx_order_items_org_product ON public.order_items (org_id, product_id);

-- Seed normalized demo company ('org_demo') from staging 2NF tables
-- Reconciles the update anomaly ('Lahore Cantt' -> canonical 'Lahore' for Lahore Traders)
INSERT INTO public.customers (org_id, customer_id, name, email, city)
SELECT
  'org_demo',
  'cust_' || LOWER(REGEXP_REPLACE(SPLIT_PART(customer_email, '@', 1), '[^a-z0-9]+', '', 'g')),
  customer_name,
  customer_email,
  CASE WHEN customer_email = 'bilal@lahoretraders.pk' THEN 'Lahore' ELSE customer_city END
FROM (
  SELECT DISTINCT ON (customer_email)
    customer_name, customer_email, customer_city
  FROM staging.orders_2nf
  ORDER BY customer_email, order_date ASC
) c
ON CONFLICT (org_id, customer_id) DO NOTHING;

INSERT INTO public.categories (org_id, category_id, name, tax_rate)
SELECT DISTINCT ON (category_name)
  'org_demo',
  'cat_' || LOWER(REGEXP_REPLACE(category_name, '[^a-z0-9]+', '_', 'g')),
  category_name,
  category_tax_rate
FROM staging.products_2nf
ORDER BY category_name
ON CONFLICT (org_id, category_id) DO NOTHING;

INSERT INTO public.products (org_id, product_id, category_id, sku, name, unit_price)
SELECT
  'org_demo',
  'prod_' || LOWER(REGEXP_REPLACE(p.product_sku, '[^a-z0-9]+', '_', 'g')),
  c.category_id,
  p.product_sku,
  p.product_name,
  p.current_price
FROM staging.products_2nf p
JOIN public.categories c
  ON c.org_id = 'org_demo' AND c.name = p.category_name
ON CONFLICT (org_id, product_id) DO NOTHING;

INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
SELECT
  'org_demo',
  o.order_code,
  c.customer_id,
  o.order_date,
  o.order_status
FROM staging.orders_2nf o
JOIN public.customers c
  ON c.org_id = 'org_demo' AND c.email = o.customer_email
ON CONFLICT (org_id, order_id) DO NOTHING;

INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
SELECT
  'org_demo',
  oi.order_code,
  oi.line_no,
  p.product_id,
  oi.quantity,
  oi.unit_price
FROM staging.order_items_2nf oi
JOIN public.products p
  ON p.org_id = 'org_demo' AND p.sku = oi.product_sku
ON CONFLICT (org_id, order_id, line_no) DO NOTHING;
