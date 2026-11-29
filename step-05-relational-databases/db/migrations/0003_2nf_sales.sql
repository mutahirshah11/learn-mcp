-- Migration 0003: Second Normal Form (2NF)
-- Rule: Every non-key column must depend on the WHOLE primary key (order_code, line_no),
-- not just part of it. Order-level facts depend only on order_code; product facts depend only on product_sku.

CREATE TABLE IF NOT EXISTS staging.orders_2nf (
  order_code TEXT PRIMARY KEY,
  order_date DATE NOT NULL,
  order_status TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS staging.products_2nf (
  product_sku TEXT PRIMARY KEY,
  product_name TEXT NOT NULL,
  category_name TEXT NOT NULL,
  category_tax_rate NUMERIC(4, 2) NOT NULL,
  current_price NUMERIC(10, 2) NOT NULL CHECK (current_price >= 0)
);

CREATE TABLE IF NOT EXISTS staging.order_items_2nf (
  order_code TEXT NOT NULL REFERENCES staging.orders_2nf(order_code) ON DELETE CASCADE,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  product_sku TEXT NOT NULL REFERENCES staging.products_2nf(product_sku),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (order_code, line_no)
);

INSERT INTO staging.orders_2nf (order_code, order_date, order_status, customer_name, customer_email, customer_city)
SELECT DISTINCT ON (order_code)
  order_code, order_date, order_status, customer_name, customer_email, customer_city
FROM staging.sales_1nf
ORDER BY order_code, line_no
ON CONFLICT (order_code) DO NOTHING;

INSERT INTO staging.products_2nf (product_sku, product_name, category_name, category_tax_rate, current_price)
SELECT DISTINCT ON (product_sku)
  product_sku, product_name, category_name, category_tax_rate, unit_price
FROM staging.sales_1nf
ORDER BY product_sku, order_date DESC
ON CONFLICT (product_sku) DO NOTHING;

INSERT INTO staging.order_items_2nf (order_code, line_no, product_sku, quantity, unit_price)
SELECT order_code, line_no, product_sku, quantity, unit_price
FROM staging.sales_1nf
ON CONFLICT (order_code, line_no) DO NOTHING;
