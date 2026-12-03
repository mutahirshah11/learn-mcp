-- Migration 0001: Staging flat spreadsheet table with intentional 1NF/2NF/3NF anomalies
-- Demonstrates update, insert, and delete anomalies before normalization.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
  row_id SERIAL PRIMARY KEY,
  order_code TEXT NOT NULL,
  order_date DATE NOT NULL,
  order_status TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_sku TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category_name TEXT NOT NULL,
  category_tax_rate NUMERIC(4, 2) NOT NULL,
  quantity INTEGER NOT NULL,
  unit_price NUMERIC(10, 2) NOT NULL
);

INSERT INTO staging.flat_sales (
  order_code, order_date, order_status,
  customer_name, customer_email, customer_city,
  product_sku, product_name, category_name, category_tax_rate,
  quantity, unit_price
) VALUES
  -- Q1 2026
  ('ORD-1001', '2026-01-12', 'shipped',   'Lahore Traders',       'bilal@lahoretraders.pk',  'Lahore',       'OIL-5L',  'Cooking Oil 5L',        'Edible Oils', 0.05, 50, 12.50),
  ('ORD-1001', '2026-01-12', 'shipped',   'Lahore Traders',       'bilal@lahoretraders.pk',  'Lahore',       'RICE-10', 'Basmati Rice 10kg',     'Grains',      0.00, 30, 18.00),
  ('ORD-1002', '2026-01-25', 'shipped',   'Karachi Foods',        'sana@karachifoods.pk',    'Karachi',      'FLOUR-20','Wheat Flour 20kg',      'Grains',      0.00, 80, 14.00),
  ('ORD-1003', '2026-02-08', 'shipped',   'Islamabad Mart',       'omar@isbmart.pk',         'Islamabad',    'TEA-1KG', 'Black Tea 1kg',         'Beverages',   0.10, 40,  9.50),
  -- Intentional 1NF violation: multiple products packed into one cell
  ('ORD-1004', '2026-02-19', 'shipped',   'Faisalabad Wholesale', 'hina@faisalwholesale.pk', 'Faisalabad',   'OIL-5L, SUGAR-5', 'Cooking Oil 5L, White Sugar 5kg', 'Edible Oils, Pantry', 0.05, 25, 19.50),
  ('ORD-1005', '2026-03-04', 'shipped',   'Multan Grocers',       'tariq@multangrocers.pk',  'Multan',       'SUGAR-5', 'White Sugar 5kg',       'Pantry',      0.05, 60,  7.00),
  ('ORD-1006', '2026-03-18', 'shipped',   'Lahore Traders',       'bilal@lahoretraders.pk',  'Lahore',       'OIL-5L',  'Cooking Oil 5L',        'Edible Oils', 0.05, 100, 12.50),
  -- Q2 2026 (Cooking Oil price rises from 12.50 to 13.50)
  ('ORD-1007', '2026-04-06', 'shipped',   'Karachi Foods',        'sana@karachifoods.pk',    'Karachi',      'OIL-5L',  'Cooking Oil 5L',        'Edible Oils', 0.05, 70, 13.50),
  ('ORD-1007', '2026-04-06', 'shipped',   'Karachi Foods',        'sana@karachifoods.pk',    'Karachi',      'TEA-1KG', 'Black Tea 1kg',         'Beverages',   0.10, 25,  9.50),
  -- Intentional Update Anomaly: Lahore Traders city updated on only one row ('Lahore Cantt')
  ('ORD-1008', '2026-05-14', 'shipped',   'Lahore Traders',       'bilal@lahoretraders.pk',  'Lahore Cantt', 'RICE-10', 'Basmati Rice 10kg',     'Grains',      0.00, 45, 18.00),
  ('ORD-1009', '2026-05-29', 'cancelled', 'Islamabad Mart',       'omar@isbmart.pk',         'Islamabad',    'FLOUR-20','Wheat Flour 20kg',      'Grains',      0.00, 20, 14.00),
  ('ORD-1010', '2026-06-11', 'shipped',   'Faisalabad Wholesale', 'hina@faisalwholesale.pk', 'Faisalabad',   'SUGAR-5', 'White Sugar 5kg',       'Pantry',      0.05, 90,  7.00),
  -- Q3 2026 (Intentional 1NF violation #2 + Basmati Rice price rises from 18.00 to 19.50)
  ('ORD-1011', '2026-07-09', 'shipped',   'Multan Grocers',       'tariq@multangrocers.pk',  'Multan',       'RICE-10, TEA-1KG', 'Basmati Rice 10kg, Black Tea 1kg', 'Grains, Beverages', 0.05, 20, 29.00),
  ('ORD-1012', '2026-07-22', 'shipped',   'Karachi Foods',        'sana@karachifoods.pk',    'Karachi',      'OIL-5L',  'Cooking Oil 5L',        'Edible Oils', 0.05, 120, 13.50),
  ('ORD-1013', '2026-08-15', 'shipped',   'Lahore Traders',       'bilal@lahoretraders.pk',  'Lahore',       'RICE-10', 'Basmati Rice 10kg',     'Grains',      0.00, 60, 19.50),
  ('ORD-1014', '2026-08-27', 'confirmed', 'Islamabad Mart',       'omar@isbmart.pk',         'Islamabad',    'SPICE-1', 'Garam Masala 1kg',      'Pantry',      0.05, 35, 11.00),
  ('ORD-1015', '2026-09-10', 'shipped',   'Faisalabad Wholesale', 'hina@faisalwholesale.pk', 'Faisalabad',   'FLOUR-20','Wheat Flour 20kg',      'Grains',      0.00, 110, 14.50),
  -- Q4 2026
  ('ORD-1016', '2026-10-05', 'shipped',   'Lahore Traders',       'bilal@lahoretraders.pk',  'Lahore',       'OIL-5L',  'Cooking Oil 5L',        'Edible Oils', 0.05, 150, 13.50),
  ('ORD-1016', '2026-10-05', 'shipped',   'Lahore Traders',       'bilal@lahoretraders.pk',  'Lahore',       'SPICE-1', 'Garam Masala 1kg',      'Pantry',      0.05, 20, 11.00),
  ('ORD-1017', '2026-10-19', 'shipped',   'Karachi Foods',        'sana@karachifoods.pk',    'Karachi',      'RICE-10', 'Basmati Rice 10kg',     'Grains',      0.00, 75, 19.50),
  ('ORD-1018', '2026-11-03', 'confirmed', 'Multan Grocers',       'tariq@multangrocers.pk',  'Multan',       'OIL-5L',  'Cooking Oil 5L',        'Edible Oils', 0.05, 85, 14.00),
  ('ORD-1019', '2026-11-18', 'pending',   'Islamabad Mart',       'omar@isbmart.pk',         'Islamabad',    'TEA-1KG', 'Black Tea 1kg',         'Beverages',   0.10, 55, 10.00),
  ('ORD-1020', '2026-11-26', 'pending',   'Lahore Traders',       'bilal@lahoretraders.pk',  'Lahore',       'OIL-5L',  'Cooking Oil 5L',        'Edible Oils', 0.05, 200, 14.00);
