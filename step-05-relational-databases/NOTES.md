https://learn-mcp-step-05.mutahirhps.workers.dev/mcp

# Step 05: Relational Databases and Normal Forms with Neon

## Summary

Replaced the Workers KV notes store with a normalized 3NF sales database on **Neon Postgres** (connected via `@neondatabase/serverless`), while keeping **Cloudflare D1** strictly for Better Auth sign-in and company memberships.

Exposed three read-only MCP tools with fixed, parameterized SQL (never accepting raw SQL from the model):
- `describe_schema`: inspects tables, columns, primary keys, foreign keys, and constraints.
- `answer_business_question`: runs one of ten named analytics queries scoped to the signed-in user's company (`org_id = $1`).
- `compare_designs`: contrasts `staging.flat_sales` against the 3NF tables to show exact spreadsheet anomalies.

## Normalization Walkthrough (Flat -> 1NF -> 2NF -> 3NF)

### Starting Point: `staging.flat_sales` (`0001_staging_flat_sales.sql`)
One row per order line repeating customer details (`customer_name`, `customer_email`, `customer_city`) and product/category details (`product_sku`, `product_name`, `category_name`, `category_tax_rate`, `unit_price`):
- **Update anomaly:** Updating Lahore Traders' city on `ORD-1008` changed only one row to `'Lahore Cantt'`, leaving the same customer with two conflicting cities.
- **Insert anomaly:** Cannot add a new product or customer to the catalog without fabricating a fake order.
- **Delete anomaly:** Deleting `ORD-1014` would erase the only record of `Garam Masala 1kg` (`SPICE-1`).
- **1NF violation:** `ORD-1004` (`OIL-5L, SUGAR-5`) and `ORD-1011` (`RICE-10, TEA-1KG`) pack multiple products into a single cell.

### First Normal Form (`0002_1nf_sales.sql` -> `staging.sales_1nf`)
- **Rule:** Every cell holds one atomic value; no repeating groups.
- **Columns fixed:** `product_sku`, `product_name`, `category_name` on `ORD-1004` and `ORD-1011`.
- **Change:** Split multi-product cells into individual rows with composite primary key `(order_code, line_no)`.

### Second Normal Form (`0003_2nf_sales.sql` -> `orders_2nf`, `products_2nf`, `order_items_2nf`)
- **Rule:** Every non-key column must depend on the *whole* primary key `(order_code, line_no)`, not just part of it.
- **Columns fixed:** `order_date`, `order_status`, and customer fields depended only on `order_code`; `product_name`, `category_name`, `category_tax_rate` depended only on `product_sku`.
- **Change:** Split into `staging.orders_2nf`, `staging.products_2nf`, and `staging.order_items_2nf`.

### Third Normal Form + Multi-Tenant Keys (`0004_3nf_sales.sql`)
- **Rule:** No non-key column may depend on another non-key column (no transitive dependencies).
- **Columns fixed:** `customer_name`, `customer_city` depended on `customer_email` (not `order_id`); `category_tax_rate` depended on `category_name` (not `product_id`).
- **Copy on purpose:** `order_items.unit_price` deliberately copies the sale price at order time so historical invoices remain accurate when `products.unit_price` changes.
- **Multi-tenancy:** Every table carries `org_id`, and every primary key and foreign key includes `org_id` so cross-company foreign keys are structurally impossible.

## Entity-Relationship Diagram (3NF)

```mermaid
erDiagram
    customers {
        text org_id PK
        text customer_id PK
        text name
        text email UK
        text city
        timestamptz created_at
    }
    categories {
        text org_id PK
        text category_id PK
        text name UK
        numeric tax_rate
    }
    products {
        text org_id PK
        text product_id PK
        text category_id FK
        text sku UK
        text name
        numeric unit_price
    }
    orders {
        text org_id PK
        text order_id PK
        text customer_id FK
        date order_date
        text status
        timestamptz created_at
    }
    order_items {
        text org_id PK
        text order_id PK,FK
        int line_no PK
        text product_id FK
        int quantity
        numeric unit_price
    }

    customers ||--o{ orders : "places (org_id, customer_id)"
    categories ||--o{ products : "classifies (org_id, category_id)"
    orders ||--|{ order_items : "contains (org_id, order_id)"
    products ||--o{ order_items : "billed on (org_id, product_id)"
```

## Setup & Verification Notes

- Apply Neon migrations on branch `step-05`: `npm run db:migrate`
- Copy demo data into your signed-in company: `npm run db:seed -- <your-org-id>`
- Screenshots committed: `claude.png`, `claude-2.png`, `chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`, `chatgpt-4.png` (verified live in Claude and ChatGPT against Neon branch `step-05`)

## Reflection
- **What I learned:** Why normalizing flat spreadsheets through 1NF, 2NF, and 3NF with composite `(org_id, ...)` keys eliminates update/insert/delete anomalies for multi-tenant SaaS.
- **What was hard and how I got past it:** Keeping every analytical query strictly parameterized and read-only while proving the flat-vs-3NF anomaly differences; fixed allow-listed SQL queries solved both cleanly.
- **What I will learn next on my own:** Enforcing Forced Row-Level Security, Hyperdrive pooling, cursor pagination, and transactional writes in Step 06.
