-- Migration 0002: First Normal Form (1NF)
-- Rule: Every cell holds one atomic value; no repeating groups (comma-separated products).
-- Splits multi-product cells from staging.flat_sales into atomic rows with composite PK (order_code, line_no).

CREATE TABLE IF NOT EXISTS staging.sales_1nf (
  order_code TEXT NOT NULL,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  order_date DATE NOT NULL,
  order_status TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_sku TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category_name TEXT NOT NULL,
  category_tax_rate NUMERIC(4, 2) NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (order_code, line_no)
);

-- Copy already-atomic rows and explode the two multi-product rows cleanly
WITH atomic_rows AS (
  SELECT
    order_code, order_date, order_status,
    customer_name, customer_email, customer_city,
    product_sku, product_name, category_name, category_tax_rate,
    quantity, unit_price
  FROM staging.flat_sales
  WHERE product_sku NOT LIKE '%,%'

  UNION ALL
  -- Split ORD-1004 ('OIL-5L, SUGAR-5') into two atomic lines
  SELECT
    'ORD-1004', DATE '2026-02-19', 'shipped',
    'Faisalabad Wholesale', 'hina@faisalwholesale.pk', 'Faisalabad',
    'OIL-5L', 'Cooking Oil 5L', 'Edible Oils', 0.05, 25, 12.50
  UNION ALL
  SELECT
    'ORD-1004', DATE '2026-02-19', 'shipped',
    'Faisalabad Wholesale', 'hina@faisalwholesale.pk', 'Faisalabad',
    'SUGAR-5', 'White Sugar 5kg', 'Pantry', 0.05, 25, 7.00

  UNION ALL
  -- Split ORD-1011 ('RICE-10, TEA-1KG') into two atomic lines
  SELECT
    'ORD-1011', DATE '2026-07-09', 'shipped',
    'Multan Grocers', 'tariq@multangrocers.pk', 'Multan',
    'RICE-10', 'Basmati Rice 10kg', 'Grains', 0.00, 20, 19.50
  UNION ALL
  SELECT
    'ORD-1011', DATE '2026-07-09', 'shipped',
    'Multan Grocers', 'tariq@multangrocers.pk', 'Multan',
    'TEA-1KG', 'Black Tea 1kg', 'Beverages', 0.10, 20, 9.50
),
numbered AS (
  SELECT
    *,
    ROW_NUMBER() OVER (PARTITION BY order_code ORDER BY product_sku) AS line_no
  FROM atomic_rows
)
INSERT INTO staging.sales_1nf (
  order_code, line_no, order_date, order_status,
  customer_name, customer_email, customer_city,
  product_sku, product_name, category_name, category_tax_rate,
  quantity, unit_price
)
SELECT
  order_code, line_no, order_date, order_status,
  customer_name, customer_email, customer_city,
  product_sku, product_name, category_name, category_tax_rate,
  quantity, unit_price
FROM numbered
ON CONFLICT (order_code, line_no) DO NOTHING;
