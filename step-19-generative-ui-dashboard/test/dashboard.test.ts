import { describe, expect, it } from "vitest";
import intents from "../evals/dashboard-intents.json";
import {
  computeNextMonthForecast,
  getDashboardOverview,
} from "../src/dashboard.js";

describe("Step 19: Generative UI Intent-Driven Sales Dashboard", () => {
  it("computes trailing-3-month average forecast cleanly", () => {
    expect(computeNextMonthForecast([])).toBeNull();
    expect(
      computeNextMonthForecast([
        { revenue: 1000 },
        { revenue: 2000 },
        { revenue: 3000 },
        { revenue: 4000 },
      ]),
    ).toBe(3000);
  });

  it("scopes every dashboard query to orgId and combines KPIs with operational counts", async () => {
    const capturedParams: unknown[][] = [];
    let callIdx = 0;
    const mockQuery = async <T = Record<string, unknown>>(
      _sql: string,
      params: unknown[] = [],
    ): Promise<T[]> => {
      capturedParams.push(params);
      callIdx++;
      if (callIdx === 1) {
        return [{ order_count: 10, pending_orders: 2, total_revenue: 15000 }] as T[];
      }
      if (callIdx === 2) {
        return [
          { period: "2026-10", order_count: 3, revenue: 4000 },
          { period: "2026-11", order_count: 4, revenue: 6000 },
          { period: "2026-12", order_count: 3, revenue: 5000 },
        ] as T[];
      }
      if (callIdx === 3) {
        return [{ sku: "OIL-5L", name: "Cooking Oil 5L", units: 200, revenue: 8000 }] as T[];
      }
      return [{ customer_id: "CUST-001", name: "Lahore Traders", orders: 5, revenue: 9000 }] as T[];
    };

    const res = await getDashboardOverview(
      mockQuery,
      "org_dash_1",
      { startDate: "2026-01-01", endDate: "2026-12-31", includeForecast: true },
      { currency: "PKR", draftItemCount: 3, recentEventCount: 4 },
    );

    expect(res.kpis.totalRevenue).toBe(15000);
    expect(res.kpis.averageOrderValue).toBe(1500);
    expect(res.kpis.nextMonthForecast).toBe(5000);
    expect(res.topProduct?.sku).toBe("OIL-5L");
    expect(res.topCustomer?.name).toBe("Lahore Traders");
    expect(res.operations).toEqual({ draftItemCount: 3, recentEventCount: 4 });
    for (const p of capturedParams) {
      expect(p[0]).toBe("org_dash_1");
    }
  });

  it("includes 20 intent-to-widget evaluation prompts in evals/dashboard-intents.json", () => {
    expect(intents.length).toBe(20);
    const widgets = new Set(intents.map((i) => i.expectedWidget).filter(Boolean));
    expect(widgets.has("ui://stockroom/kpi-dashboard.html")).toBe(true);
    expect(widgets.has("ui://stockroom/sales-chart.html")).toBe(true);
    expect(widgets.has("ui://stockroom/orders-table.html")).toBe(true);
    expect(widgets.has("ui://stockroom/order-form.html")).toBe(true);
    expect(widgets.has("ui://stockroom/task-status.html")).toBe(true);
  });
});
