import type { SqlQueryFn } from "./db.js";

export const BUSINESS_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "orders_by_status",
  "average_order_value",
  "customer_order_counts",
  "low_performing_products",
  "recent_orders",
  "price_change_impact",
] as const;

export type BusinessQuestion = (typeof BUSINESS_QUESTIONS)[number];

export const DESIGN_COMPARISONS = [
  "customer_cities",
  "product_line_count",
  "revenue_comparison",
  "price_history",
] as const;

export type DesignComparison = (typeof DESIGN_COMPARISONS)[number];

export interface FixedQuerySpec {
  title: string;
  description: string;
  sql: string;
}

/**
 * Ten fixed, parameterized read-only queries scoped strictly to $1 (org_id).
 * The model never supplies SQL — only the enum key.
 */
export const QUESTION_QUERIES: Record<BusinessQuestion, FixedQuerySpec> = {
  monthly_revenue: {
    title: "Monthly Revenue (excluding cancelled orders)",
    description: "Total sales revenue and order count grouped by calendar month.",
    sql: `
      SELECT
        TO_CHAR(o.order_date, 'YYYY-MM') AS month,
        COUNT(DISTINCT o.order_id)::int AS order_count,
        ROUND(SUM(oi.quantity * oi.unit_price), 2)::float8 AS revenue
      FROM public.orders o
      JOIN public.order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1 AND o.status <> 'cancelled'
      GROUP BY 1
      ORDER BY 1 ASC
    `,
  },
  top_products: {
    title: "Top Products by Revenue",
    description: "Products ranked by total non-cancelled sales revenue.",
    sql: `
      SELECT
        p.sku,
        p.name AS product_name,
        SUM(oi.quantity)::int AS units_sold,
        ROUND(SUM(oi.quantity * oi.unit_price), 2)::float8 AS revenue
      FROM public.order_items oi
      JOIN public.orders o
        ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      JOIN public.products p
        ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      WHERE oi.org_id = $1 AND o.status <> 'cancelled'
      GROUP BY p.sku, p.name
      ORDER BY revenue DESC
      LIMIT 10
    `,
  },
  best_customers: {
    title: "Best Customers by Spend",
    description: "Customers ranked by total non-cancelled order spend.",
    sql: `
      SELECT
        c.customer_id,
        c.name AS customer_name,
        c.city,
        COUNT(DISTINCT o.order_id)::int AS order_count,
        ROUND(SUM(oi.quantity * oi.unit_price), 2)::float8 AS total_spend
      FROM public.customers c
      JOIN public.orders o
        ON o.org_id = c.org_id AND o.customer_id = c.customer_id
      JOIN public.order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE c.org_id = $1 AND o.status <> 'cancelled'
      GROUP BY c.customer_id, c.name, c.city
      ORDER BY total_spend DESC
      LIMIT 10
    `,
  },
  revenue_by_category: {
    title: "Revenue by Product Category",
    description: "Total revenue and units sold broken down by category.",
    sql: `
      SELECT
        cat.name AS category_name,
        cat.tax_rate::float8 AS tax_rate,
        SUM(oi.quantity)::int AS units_sold,
        ROUND(SUM(oi.quantity * oi.unit_price), 2)::float8 AS revenue
      FROM public.order_items oi
      JOIN public.orders o
        ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      JOIN public.products p
        ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      JOIN public.categories cat
        ON cat.org_id = p.org_id AND cat.category_id = p.category_id
      WHERE oi.org_id = $1 AND o.status <> 'cancelled'
      GROUP BY cat.name, cat.tax_rate
      ORDER BY revenue DESC
    `,
  },
  orders_by_status: {
    title: "Orders by Fulfillment Status",
    description: "Count and dollar value of orders in each status.",
    sql: `
      SELECT
        o.status,
        COUNT(DISTINCT o.order_id)::int AS order_count,
        ROUND(SUM(oi.quantity * oi.unit_price), 2)::float8 AS total_value
      FROM public.orders o
      JOIN public.order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY o.status
      ORDER BY order_count DESC
    `,
  },
  average_order_value: {
    title: "Average Order Value",
    description: "Mean, min, and max order value across non-cancelled orders.",
    sql: `
      WITH order_totals AS (
        SELECT
          o.order_id,
          SUM(oi.quantity * oi.unit_price) AS order_total
        FROM public.orders o
        JOIN public.order_items oi
          ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1 AND o.status <> 'cancelled'
        GROUP BY o.order_id
      )
      SELECT
        COUNT(*)::int AS order_count,
        ROUND(AVG(order_total), 2)::float8 AS avg_order_value,
        ROUND(MIN(order_total), 2)::float8 AS min_order_value,
        ROUND(MAX(order_total), 2)::float8 AS max_order_value
      FROM order_totals
    `,
  },
  customer_order_counts: {
    title: "Customer Order Frequency",
    description: "Number of orders placed and latest order date per customer.",
    sql: `
      SELECT
        c.name AS customer_name,
        c.city,
        COUNT(o.order_id)::int AS order_count,
        MAX(o.order_date)::text AS last_order_date
      FROM public.customers c
      LEFT JOIN public.orders o
        ON o.org_id = c.org_id AND o.customer_id = c.customer_id
      WHERE c.org_id = $1
      GROUP BY c.customer_id, c.name, c.city
      ORDER BY order_count DESC, c.name ASC
    `,
  },
  low_performing_products: {
    title: "Lowest-Revenue Products",
    description: "Bottom 5 products by total non-cancelled revenue.",
    sql: `
      SELECT
        p.sku,
        p.name AS product_name,
        COALESCE(SUM(oi.quantity), 0)::int AS units_sold,
        ROUND(COALESCE(SUM(oi.quantity * oi.unit_price), 0), 2)::float8 AS revenue
      FROM public.products p
      LEFT JOIN public.order_items oi
        ON oi.org_id = p.org_id AND oi.product_id = p.product_id
      LEFT JOIN public.orders o
        ON o.org_id = oi.org_id AND o.order_id = oi.order_id AND o.status <> 'cancelled'
      WHERE p.org_id = $1
      GROUP BY p.sku, p.name
      ORDER BY revenue ASC
      LIMIT 5
    `,
  },
  recent_orders: {
    title: "10 Most Recent Orders",
    description: "Latest 10 orders with customer, status, and line totals.",
    sql: `
      SELECT
        o.order_id,
        o.order_date::text AS order_date,
        o.status,
        c.name AS customer_name,
        COUNT(oi.line_no)::int AS line_count,
        ROUND(SUM(oi.quantity * oi.unit_price), 2)::float8 AS order_total
      FROM public.orders o
      JOIN public.customers c
        ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      JOIN public.order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY o.order_id, o.order_date, o.status, c.name
      ORDER BY o.order_date DESC, o.order_id DESC
      LIMIT 10
    `,
  },
  price_change_impact: {
    title: "Historical Sale Price vs Current Catalog Price",
    description:
      "Demonstrates why order_items.unit_price is copied on purpose: compares actual billed revenue against what revenue would be at current catalog prices.",
    sql: `
      SELECT
        p.sku,
        p.name AS product_name,
        p.unit_price::float8 AS current_catalog_price,
        ROUND(SUM(oi.quantity * oi.unit_price), 2)::float8 AS actual_billed_revenue,
        ROUND(SUM(oi.quantity * p.unit_price), 2)::float8 AS revenue_at_current_price,
        ROUND(SUM(oi.quantity * (p.unit_price - oi.unit_price)), 2)::float8 AS difference
      FROM public.order_items oi
      JOIN public.orders o
        ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      JOIN public.products p
        ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      WHERE oi.org_id = $1 AND o.status <> 'cancelled'
      GROUP BY p.sku, p.name, p.unit_price
      ORDER BY ABS(SUM(oi.quantity * (p.unit_price - oi.unit_price))) DESC
    `,
  },
};

export async function describeSchema(query: SqlQueryFn) {
  const columns = await query<{
    table_name: string;
    column_name: string;
    data_type: string;
    is_nullable: string;
  }>(
    `SELECT table_name, column_name, data_type, is_nullable
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name IN ('customers', 'categories', 'products', 'orders', 'order_items')
     ORDER BY table_name, ordinal_position`,
  );

  const constraints = await query<{
    table_name: string;
    constraint_name: string;
    constraint_type: string;
  }>(
    `SELECT table_name, constraint_name, constraint_type
     FROM information_schema.table_constraints
     WHERE table_schema = 'public'
       AND table_name IN ('customers', 'categories', 'products', 'orders', 'order_items')
     ORDER BY table_name, constraint_type, constraint_name`,
  );

  return {
    normalForm: "3NF with multi-tenant composite keys (org_id in every PK and FK)",
    deliberateCopyOnPurpose:
      "order_items.unit_price stores the price at time of sale so historical invoices never drift when products.unit_price changes.",
    tables: ["customers", "categories", "products", "orders", "order_items"],
    columns,
    constraints,
  };
}

export async function answerBusinessQuestion(
  query: SqlQueryFn,
  orgId: string,
  question: BusinessQuestion,
) {
  const spec = QUESTION_QUERIES[question];
  const rows = await query(spec.sql, [orgId]);
  return {
    question,
    title: spec.title,
    description: spec.description,
    rowCount: rows.length,
    rows,
  };
}

export async function compareDesigns(
  query: SqlQueryFn,
  orgId: string,
  comparison: DesignComparison,
) {
  switch (comparison) {
    case "customer_cities": {
      const flat = await query(
        `SELECT customer_name, ARRAY_AGG(DISTINCT customer_city ORDER BY customer_city) AS cities, COUNT(*)::int AS row_count
         FROM staging.flat_sales
         GROUP BY customer_name
         HAVING COUNT(DISTINCT customer_city) > 1`,
      );
      const normalized = await query(
        `SELECT name AS customer_name, city
         FROM public.customers
         WHERE org_id = $1
         ORDER BY name`,
        [orgId],
      );
      return {
        comparison,
        anomalyType: "Update Anomaly (3NF violation)",
        explanation:
          "In staging.flat_sales, customer_city is repeated on every order line. Updating Lahore Traders on one row left it with two conflicting cities ('Lahore' and 'Lahore Cantt'). In 3NF, city lives once in public.customers.",
        flatResult: flat,
        normalizedResult: normalized,
      };
    }

    case "product_line_count": {
      const flat = await query(
        `SELECT
           COUNT(*)::int AS total_rows,
           COUNT(*) FILTER (WHERE product_sku LIKE '%,%')::int AS multi_product_rows
         FROM staging.flat_sales`,
      );
      const normalized = await query(
        `SELECT COUNT(*)::int AS atomic_order_items
         FROM public.order_items
         WHERE org_id = $1`,
        [orgId],
      );
      return {
        comparison,
        anomalyType: "Repeating Group (1NF violation)",
        explanation:
          "staging.flat_sales packs multiple SKUs into a single cell on 2 rows (ORD-1004 and ORD-1011), making per-product aggregation impossible without brittle string splitting. 1NF/3NF stores each product as one atomic row in public.order_items.",
        flatResult: flat,
        normalizedResult: normalized,
      };
    }

    case "revenue_comparison": {
      const flat = await query(
        `SELECT ROUND(SUM(quantity * unit_price), 2)::float8 AS flat_total_revenue
         FROM staging.flat_sales
         WHERE order_status <> 'cancelled'`,
      );
      const normalized = await query(
        `SELECT ROUND(SUM(oi.quantity * oi.unit_price), 2)::float8 AS normalized_total_revenue
         FROM public.order_items oi
         JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
         WHERE oi.org_id = $1 AND o.status <> 'cancelled'`,
        [orgId],
      );
      return {
        comparison,
        anomalyType: "Multi-Product Line Pricing & Aggregation Drift",
        explanation:
          "Both designs compute total non-cancelled revenue, but staging.flat_sales cannot break down revenue by individual SKU or category for the packed rows (ORD-1004, ORD-1011), whereas 3NF gives exact per-product and per-category totals.",
        flatResult: flat,
        normalizedResult: normalized,
      };
    }

    case "price_history": {
      const flat = await query(
        `SELECT product_sku, ARRAY_AGG(DISTINCT unit_price ORDER BY unit_price) AS prices_seen
         FROM staging.flat_sales
         WHERE product_sku NOT LIKE '%,%'
         GROUP BY product_sku
         HAVING COUNT(DISTINCT unit_price) > 1`,
      );
      const normalized = await query(
        `SELECT
           p.sku,
           p.unit_price::float8 AS current_catalog_price,
           ARRAY_AGG(DISTINCT oi.unit_price ORDER BY oi.unit_price) AS historical_sale_prices
         FROM public.products p
         JOIN public.order_items oi
           ON oi.org_id = p.org_id AND oi.product_id = p.product_id
         WHERE p.org_id = $1
         GROUP BY p.sku, p.unit_price
         ORDER BY p.sku`,
        [orgId],
      );
      return {
        comparison,
        anomalyType: "Deliberate Copy on Purpose (Historical Price Integrity)",
        explanation:
          "Catalog prices live once in public.products.unit_price, while public.order_items.unit_price intentionally copies the sale price at order time so past revenue never changes when catalog prices rise.",
        flatResult: flat,
        normalizedResult: normalized,
      };
    }
  }
}
