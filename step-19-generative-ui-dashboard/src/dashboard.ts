import { z } from "zod";
import type { SqlQueryFn } from "./db.js";

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

export const DashboardOverviewInputSchema = z.object({
  startDate: z.string().regex(isoDateRegex, "Use YYYY-MM-DD").optional(),
  endDate: z.string().regex(isoDateRegex, "Use YYYY-MM-DD").optional(),
  includeForecast: z.boolean().default(true),
});

export interface DashboardOverviewData {
  periodLabel: string;
  currency: string;
  kpis: {
    totalRevenue: number;
    orderCount: number;
    averageOrderValue: number;
    pendingOrders: number;
    nextMonthForecast: number | null;
  };
  topProduct: { sku: string; name: string; revenue: number; units: number } | null;
  topCustomer: { customerId: string; name: string; revenue: number; orders: number } | null;
  recentMonthlyTrend: Array<{ period: string; revenue: number; orderCount: number }>;
  operations: {
    draftItemCount: number;
    recentEventCount: number;
  };
}

/**
 * Compute a simple trailing-3-month average forecast for next month's revenue.
 */
export function computeNextMonthForecast(
  monthlyRows: Array<{ revenue: number }>,
): number | null {
  if (monthlyRows.length === 0) return null;
  const recent = monthlyRows.slice(-3);
  const avg = recent.reduce((sum, r) => sum + Number(r.revenue || 0), 0) / recent.length;
  return Math.round(avg * 100) / 100;
}

/**
 * Live tenant-scoped KPI & forecast aggregation for the Generative UI Dashboard.
 * Executed strictly inside `forTenant(env, ctx, ...)`.
 */
export async function getDashboardOverview(
  query: SqlQueryFn,
  orgId: string,
  input: z.infer<typeof DashboardOverviewInputSchema>,
  meta: {
    currency: string;
    draftItemCount: number;
    recentEventCount: number;
  },
): Promise<DashboardOverviewData> {
  const params: unknown[] = [orgId];
  const dateClauses: string[] = [];
  if (input.startDate) {
    params.push(input.startDate);
    dateClauses.push(`o.order_date >= $${params.length}::date`);
  }
  if (input.endDate) {
    params.push(input.endDate);
    dateClauses.push(`o.order_date <= $${params.length}::date`);
  }
  const extraWhere =
    dateClauses.length > 0 ? ` AND ${dateClauses.join(" AND ")}` : "";

  const totals = await query<{
    order_count: number;
    pending_orders: number;
    total_revenue: number;
  }>(
    `SELECT
       COUNT(DISTINCT o.order_id)::int AS order_count,
       COUNT(DISTINCT CASE WHEN o.status = 'pending' THEN o.order_id END)::int AS pending_orders,
       ROUND(COALESCE(SUM(CASE WHEN o.status <> 'cancelled' THEN oi.quantity * oi.unit_price ELSE 0 END), 0), 2)::float8 AS total_revenue
     FROM public.orders o
     LEFT JOIN public.order_items oi
       ON oi.org_id = o.org_id AND oi.order_id = o.order_id
     WHERE o.org_id = $1${extraWhere}`,
    params,
  );

  const monthly = await query<{
    period: string;
    order_count: number;
    revenue: number;
  }>(
    `SELECT
       TO_CHAR(o.order_date, 'YYYY-MM') AS period,
       COUNT(DISTINCT o.order_id)::int AS order_count,
       ROUND(COALESCE(SUM(oi.quantity * oi.unit_price), 0), 2)::float8 AS revenue
     FROM public.orders o
     JOIN public.order_items oi
       ON oi.org_id = o.org_id AND oi.order_id = o.order_id
     WHERE o.org_id = $1 AND o.status <> 'cancelled'${extraWhere}
     GROUP BY 1
     ORDER BY 1 ASC
     LIMIT 12`,
    params,
  );

  const topProducts = await query<{
    sku: string;
    name: string;
    units: number;
    revenue: number;
  }>(
    `SELECT
       p.sku,
       p.name,
       SUM(oi.quantity)::int AS units,
       ROUND(SUM(oi.quantity * oi.unit_price), 2)::float8 AS revenue
     FROM public.order_items oi
     JOIN public.orders o
       ON o.org_id = oi.org_id AND o.order_id = oi.order_id
     JOIN public.products p
       ON p.org_id = oi.org_id AND p.product_id = oi.product_id
     WHERE oi.org_id = $1 AND o.status <> 'cancelled'${extraWhere}
     GROUP BY p.sku, p.name
     ORDER BY revenue DESC
     LIMIT 1`,
    params,
  );

  const topCustomers = await query<{
    customer_id: string;
    name: string;
    orders: number;
    revenue: number;
  }>(
    `SELECT
       c.customer_id,
       c.name,
       COUNT(DISTINCT o.order_id)::int AS orders,
       ROUND(SUM(oi.quantity * oi.unit_price), 2)::float8 AS revenue
     FROM public.customers c
     JOIN public.orders o
       ON o.org_id = c.org_id AND o.customer_id = c.customer_id
     JOIN public.order_items oi
       ON oi.org_id = o.org_id AND oi.order_id = o.order_id
     WHERE c.org_id = $1 AND o.status <> 'cancelled'${extraWhere}
     GROUP BY c.customer_id, c.name
     ORDER BY revenue DESC
     LIMIT 1`,
    params,
  );

  const t = totals[0] ?? { order_count: 0, pending_orders: 0, total_revenue: 0 };
  const totalRevenue = Number(t.total_revenue ?? 0);
  const orderCount = Number(t.order_count ?? 0);
  const aov =
    orderCount > 0 ? Math.round((totalRevenue / orderCount) * 100) / 100 : 0;

  const recentMonthlyTrend = monthly.map((m) => ({
    period: m.period,
    revenue: Number(m.revenue),
    orderCount: Number(m.order_count),
  }));

  const periodLabel =
    input.startDate || input.endDate
      ? `${input.startDate ?? "Start"} to ${input.endDate ?? "Today"}`
      : "All Time";

  return {
    periodLabel,
    currency: meta.currency,
    kpis: {
      totalRevenue,
      orderCount,
      averageOrderValue: aov,
      pendingOrders: Number(t.pending_orders ?? 0),
      nextMonthForecast: input.includeForecast
        ? computeNextMonthForecast(recentMonthlyTrend)
        : null,
    },
    topProduct: topProducts[0]
      ? {
          sku: topProducts[0].sku,
          name: topProducts[0].name,
          revenue: Number(topProducts[0].revenue),
          units: Number(topProducts[0].units),
        }
      : null,
    topCustomer: topCustomers[0]
      ? {
          customerId: topCustomers[0].customer_id,
          name: topCustomers[0].name,
          revenue: Number(topCustomers[0].revenue),
          orders: Number(topCustomers[0].orders),
        }
      : null,
    recentMonthlyTrend,
    operations: {
      draftItemCount: meta.draftItemCount,
      recentEventCount: meta.recentEventCount,
    },
  };
}
