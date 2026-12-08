import { z } from "zod";
import type { SqlQueryFn } from "./db.js";

export const ORDER_STATUSES = [
  "pending",
  "confirmed",
  "shipped",
  "cancelled",
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const SUMMARY_GROUP_BY = ["month", "product", "customer"] as const;
export type SummaryGroupBy = (typeof SUMMARY_GROUP_BY)[number];

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

export const ListOrdersInputSchema = z.object({
  startDate: z
    .string()
    .regex(isoDateRegex, "Use YYYY-MM-DD format")
    .optional(),
  endDate: z
    .string()
    .regex(isoDateRegex, "Use YYYY-MM-DD format")
    .optional(),
  customerId: z.string().trim().min(1).max(64).optional(),
  productSku: z.string().trim().min(1).max(64).optional(),
  status: z.enum(ORDER_STATUSES).optional(),
  limit: z.number().int().min(1).max(25).default(10),
  cursor: z.string().trim().min(1).max(200).optional(),
});

export const GetSalesSummaryInputSchema = z.object({
  groupBy: z.enum(SUMMARY_GROUP_BY),
  startDate: z
    .string()
    .regex(isoDateRegex, "Use YYYY-MM-DD format")
    .optional(),
  endDate: z
    .string()
    .regex(isoDateRegex, "Use YYYY-MM-DD format")
    .optional(),
});

export const CreateOrderInputSchema = z.object({
  customerId: z.string().trim().min(1).max(64),
  orderDate: z
    .string()
    .regex(isoDateRegex, "Use YYYY-MM-DD format")
    .optional(),
  items: z
    .array(
      z.object({
        sku: z.string().trim().min(1).max(64),
        quantity: z.number().int().min(1).max(10000),
      }),
    )
    .min(1, "Order must contain at least one item")
    .max(50, "Order cannot exceed 50 line items"),
});

interface OrderCursor {
  orderDate: string;
  orderId: string;
}

export function encodeOrderCursor(cursor: OrderCursor): string {
  return btoa(JSON.stringify(cursor));
}

export function decodeOrderCursor(raw: string): OrderCursor | null {
  try {
    const parsed = JSON.parse(atob(raw)) as Partial<OrderCursor>;
    if (
      typeof parsed.orderDate === "string" &&
      isoDateRegex.test(parsed.orderDate) &&
      typeof parsed.orderId === "string" &&
      parsed.orderId.length > 0
    ) {
      return { orderDate: parsed.orderDate, orderId: parsed.orderId };
    }
    return null;
  } catch {
    return null;
  }
}

export interface OrderListRow {
  order_id: string;
  order_date: string;
  status: OrderStatus;
  customer_id: string;
  customer_name: string;
  line_count: number;
  order_total: number;
}

export async function listOrders(
  query: SqlQueryFn,
  orgId: string,
  input: z.infer<typeof ListOrdersInputSchema>,
): Promise<{
  orders: OrderListRow[];
  hasMore: boolean;
  nextCursor: string | null;
}> {
  const params: unknown[] = [orgId];
  const conditions: string[] = ["o.org_id = $1"];

  if (input.startDate) {
    params.push(input.startDate);
    conditions.push(`o.order_date >= $${params.length}::date`);
  }
  if (input.endDate) {
    params.push(input.endDate);
    conditions.push(`o.order_date <= $${params.length}::date`);
  }
  if (input.customerId) {
    params.push(input.customerId);
    conditions.push(`o.customer_id = $${params.length}`);
  }
  if (input.status) {
    params.push(input.status);
    conditions.push(`o.status = $${params.length}`);
  }
  if (input.productSku) {
    params.push(input.productSku);
    conditions.push(
      `EXISTS (
        SELECT 1
        FROM public.order_items oi_f
        JOIN public.products p_f
          ON p_f.org_id = oi_f.org_id AND p_f.product_id = oi_f.product_id
        WHERE oi_f.org_id = o.org_id
          AND oi_f.order_id = o.order_id
          AND p_f.sku = $${params.length}
      )`,
    );
  }
  if (input.cursor) {
    const decoded = decodeOrderCursor(input.cursor);
    if (!decoded) {
      throw new ValidationError(
        "Invalid pagination cursor. Omit cursor to start from the first page.",
      );
    }
    params.push(decoded.orderDate, decoded.orderId);
    conditions.push(
      `(o.order_date, o.order_id) < ($${params.length - 1}::date, $${params.length})`,
    );
  }

  params.push(input.limit + 1);
  const limitParam = `$${params.length}`;

  const rows = await query<OrderListRow>(
    `SELECT
       o.order_id,
       o.order_date::text AS order_date,
       o.status,
       c.customer_id,
       c.name AS customer_name,
       COUNT(oi.line_no)::int AS line_count,
       ROUND(COALESCE(SUM(oi.quantity * oi.unit_price), 0), 2)::float8 AS order_total
     FROM public.orders o
     JOIN public.customers c
       ON c.org_id = o.org_id AND c.customer_id = o.customer_id
     LEFT JOIN public.order_items oi
       ON oi.org_id = o.org_id AND oi.order_id = o.order_id
     WHERE ${conditions.join(" AND ")}
     GROUP BY o.order_id, o.order_date, o.status, c.customer_id, c.name
     ORDER BY o.order_date DESC, o.order_id DESC
     LIMIT ${limitParam}`,
    params,
  );

  const hasMore = rows.length > input.limit;
  const page = hasMore ? rows.slice(0, input.limit) : rows;
  const last = page[page.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeOrderCursor({
          orderDate: last.order_date,
          orderId: last.order_id,
        })
      : null;

  return { orders: page, hasMore, nextCursor };
}

export async function getSalesSummary(
  query: SqlQueryFn,
  orgId: string,
  input: z.infer<typeof GetSalesSummaryInputSchema>,
) {
  const params: unknown[] = [orgId];
  const dateFilters: string[] = [];

  if (input.startDate) {
    params.push(input.startDate);
    dateFilters.push(`o.order_date >= $${params.length}::date`);
  }
  if (input.endDate) {
    params.push(input.endDate);
    dateFilters.push(`o.order_date <= $${params.length}::date`);
  }
  const extraWhere =
    dateFilters.length > 0 ? ` AND ${dateFilters.join(" AND ")}` : "";

  if (input.groupBy === "month") {
    const rows = await query(
      `SELECT
         TO_CHAR(o.order_date, 'YYYY-MM') AS period,
         COUNT(DISTINCT o.order_id)::int AS order_count,
         SUM(oi.quantity)::int AS units_sold,
         ROUND(SUM(oi.quantity * oi.unit_price), 2)::float8 AS revenue
       FROM public.orders o
       JOIN public.order_items oi
         ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       WHERE o.org_id = $1 AND o.status <> 'cancelled'${extraWhere}
       GROUP BY 1
       ORDER BY 1 ASC
       LIMIT 24`,
      params,
    );
    return { groupBy: input.groupBy, rowCount: rows.length, rows };
  }

  if (input.groupBy === "product") {
    const rows = await query(
      `SELECT
         p.sku,
         p.name AS product_name,
         SUM(oi.quantity)::int AS units_sold,
         ROUND(SUM(oi.quantity * oi.unit_price), 2)::float8 AS revenue
       FROM public.order_items oi
       JOIN public.orders o
         ON o.org_id = oi.org_id AND o.order_id = oi.order_id
       JOIN public.products p
         ON p.org_id = oi.org_id AND p.product_id = oi.product_id
       WHERE oi.org_id = $1 AND o.status <> 'cancelled'${extraWhere}
       GROUP BY p.sku, p.name
       ORDER BY revenue DESC
       LIMIT 25`,
      params,
    );
    return { groupBy: input.groupBy, rowCount: rows.length, rows };
  }

  const rows = await query(
    `SELECT
       c.customer_id,
       c.name AS customer_name,
       c.city,
       COUNT(DISTINCT o.order_id)::int AS order_count,
       ROUND(SUM(oi.quantity * oi.unit_price), 2)::float8 AS revenue
     FROM public.customers c
     JOIN public.orders o
       ON o.org_id = c.org_id AND o.customer_id = c.customer_id
     JOIN public.order_items oi
       ON oi.org_id = o.org_id AND oi.order_id = o.order_id
     WHERE c.org_id = $1 AND o.status <> 'cancelled'${extraWhere}
     GROUP BY c.customer_id, c.name, c.city
     ORDER BY revenue DESC
     LIMIT 25`,
    params,
  );
  return { groupBy: input.groupBy, rowCount: rows.length, rows };
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

/**
 * Transactional order creation inside `forTenant`.
 * Copies the current product catalog price into order_items.unit_price.
 * Returns identical "not found" messages whether a customer/SKU is missing or belongs to another company (Lesson 19.10).
 */
export async function createOrder(
  query: SqlQueryFn,
  orgId: string,
  input: z.infer<typeof CreateOrderInputSchema>,
) {
  // 1. Verify customer exists in caller's company (identical not-found if missing or other tenant)
  const customers = await query<{ customer_id: string; name: string }>(
    `SELECT customer_id, name
     FROM public.customers
     WHERE org_id = $1 AND customer_id = $2
     LIMIT 1`,
    [orgId, input.customerId],
  );
  const customer = customers[0];
  if (!customer) {
    throw new ValidationError(
      `Customer "${input.customerId}" was not found. Call answer_business_question(question="best_customers") to see valid customer IDs.`,
    );
  }

  // 2. Resolve every requested SKU and snapshot its current catalog price
  const skus = [...new Set(input.items.map((item) => item.sku))];
  const products = await query<{
    product_id: string;
    sku: string;
    name: string;
    unit_price: number;
  }>(
    `SELECT product_id, sku, name, unit_price::float8 AS unit_price
     FROM public.products
     WHERE org_id = $1 AND sku = ANY($2::text[])`,
    [orgId, skus],
  );
  const bySku = new Map(products.map((p) => [p.sku, p]));

  for (const item of input.items) {
    if (!bySku.has(item.sku)) {
      throw new ValidationError(
        `Product SKU "${item.sku}" was not found. Call answer_business_question(question="top_products") to see valid SKUs.`,
      );
    }
  }

  const orderId = `ORD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const orderDate = input.orderDate ?? new Date().toISOString().slice(0, 10);

  // 3. Insert order header
  await query(
    `INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
     VALUES ($1, $2, $3, $4::date, 'pending')`,
    [orgId, orderId, customer.customer_id, orderDate],
  );

  // 4. Insert every order line with snapshot of current unit_price
  const createdLines: Array<{
    lineNo: number;
    sku: string;
    productName: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }> = [];

  let orderTotal = 0;
  for (let i = 0; i < input.items.length; i++) {
    const item = input.items[i]!;
    const product = bySku.get(item.sku)!;
    const lineNo = i + 1;
    const lineTotal = Math.round(item.quantity * product.unit_price * 100) / 100;
    orderTotal = Math.round((orderTotal + lineTotal) * 100) / 100;

    await query(
      `INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [orgId, orderId, lineNo, product.product_id, item.quantity, product.unit_price],
    );

    createdLines.push({
      lineNo,
      sku: product.sku,
      productName: product.name,
      quantity: item.quantity,
      unitPrice: product.unit_price,
      lineTotal,
    });
  }

  return {
    orderId,
    orderDate,
    status: "pending" as const,
    customerId: customer.customer_id,
    customerName: customer.name,
    lineCount: createdLines.length,
    orderTotal,
    items: createdLines,
  };
}

/**
 * Destructive transactional order cancellation inside `forTenant`.
 * Returns identical "not found" error whether the order is missing or belongs to another company.
 */
export async function cancelOrder(
  query: SqlQueryFn,
  orgId: string,
  orderId: string,
): Promise<{
  orderId: string;
  previousStatus: OrderStatus;
  status: "cancelled";
}> {
  const existing = await query<{ order_id: string; status: OrderStatus }>(
    `SELECT order_id, status
     FROM public.orders
     WHERE org_id = $1 AND order_id = $2
     LIMIT 1`,
    [orgId, orderId],
  );
  const row = existing[0];
  if (!row) {
    throw new ValidationError(`Order "${orderId}" was not found.`);
  }
  if (row.status === "cancelled") {
    return {
      orderId: row.order_id,
      previousStatus: "cancelled",
      status: "cancelled",
    };
  }
  await query(
    `UPDATE public.orders
     SET status = 'cancelled'
     WHERE org_id = $1 AND order_id = $2`,
    [orgId, orderId],
  );
  return {
    orderId: row.order_id,
    previousStatus: row.status,
    status: "cancelled",
  };
}
