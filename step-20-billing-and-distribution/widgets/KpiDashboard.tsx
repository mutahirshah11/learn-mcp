import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { useMcpApp } from "./shared.js";

interface DashboardPayload {
  company?: string;
  periodLabel?: string;
  currency?: string;
  kpis?: {
    totalRevenue: number;
    orderCount: number;
    averageOrderValue: number;
    pendingOrders: number;
    nextMonthForecast: number | null;
  };
  topProduct?: { sku: string; name: string; revenue: number; units: number } | null;
  topCustomer?: { customerId: string; name: string; revenue: number; orders: number } | null;
  recentMonthlyTrend?: Array<{ period: string; revenue: number; orderCount: number }>;
  operations?: {
    draftItemCount: number;
    recentEventCount: number;
  };
}

function KpiDashboardApp() {
  const { appRef, data } = useMcpApp<DashboardPayload>("StockroomKpiDashboard");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const currency = data?.currency ?? "PKR";
  const kpis = data?.kpis;
  const trend = data?.recentMonthlyTrend ?? [];
  const maxRev = Math.max(1, ...trend.map((t) => t.revenue));

  async function triggerDrillDown(toolName: string, args: Record<string, unknown>) {
    if (!appRef.current) return;
    setStatusMsg(`Opening ${toolName}...`);
    try {
      await appRef.current.callServerTool({ name: toolName, arguments: args });
      setStatusMsg(`Loaded ${toolName}.`);
    } catch {
      setStatusMsg(`Ask the assistant to run ${toolName}.`);
    }
  }

  return (
    <div className="wrap">
      <div className="header">
        <div>
          <h2>Sales KPI Dashboard — {data?.company ?? "Stockroom"}</h2>
          <p className="sub">Period: {data?.periodLabel ?? "Loading..."}</p>
        </div>
        <div className="btn-group">
          <button
            className="secondary"
            onClick={() => triggerDrillDown("list_orders", { limit: 10 })}
          >
            Orders Table
          </button>
          <button
            className="secondary"
            onClick={() => triggerDrillDown("get_sales_summary", { groupBy: "month" })}
          >
            Sales Chart
          </button>
          <button onClick={() => triggerDrillDown("open_order_form", {})}>
            + New Order
          </button>
        </div>
      </div>

      {!kpis ? (
        <p className="empty">Loading live sales KPIs...</p>
      ) : (
        <>
          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">Total Revenue</div>
              <div className="kpi-value">
                {currency} {kpis.totalRevenue.toLocaleString(undefined, { minimumFractionDigits: 2 })}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Orders (Pending)</div>
              <div className="kpi-value">
                {kpis.orderCount} <span className="sub">({kpis.pendingOrders} pending)</span>
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Avg Order Value</div>
              <div className="kpi-value">
                {currency} {kpis.averageOrderValue.toLocaleString(undefined, { minimumFractionDigits: 2 })}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Next-Month Forecast</div>
              <div className="kpi-value">
                {kpis.nextMonthForecast !== null
                  ? `${currency} ${kpis.nextMonthForecast.toLocaleString(undefined, { minimumFractionDigits: 2 })}`
                  : "—"}
              </div>
            </div>
          </div>

          <div className="kpi-grid" style={{ marginTop: 10 }}>
            <div className="kpi-card">
              <div className="kpi-label">Top Product</div>
              <div className="sub">
                {data?.topProduct
                  ? `${data.topProduct.name} (${data.topProduct.sku}) — ${currency} ${data.topProduct.revenue.toFixed(2)}`
                  : "No sales yet"}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Top Customer</div>
              <div className="sub">
                {data?.topCustomer
                  ? `${data.topCustomer.name} (${data.topCustomer.orders} orders) — ${currency} ${data.topCustomer.revenue.toFixed(2)}`
                  : "No sales yet"}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Live Operations</div>
              <div className="sub">
                Draft items: {data?.operations?.draftItemCount ?? 0} · Recent events:{" "}
                {data?.operations?.recentEventCount ?? 0}
              </div>
            </div>
          </div>

          {trend.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <div className="kpi-label" style={{ marginBottom: 6 }}>
                Monthly Revenue Trend
              </div>
              <div className="bars">
                {trend.map((row) => (
                  <div className="bar-row" key={row.period}>
                    <span className="bar-label mono">{row.period}</span>
                    <div className="bar-track">
                      <div
                        className="bar-fill"
                        style={{ width: `${Math.max(4, (row.revenue / maxRev) * 100)}%` }}
                      />
                    </div>
                    <span className="bar-val">{row.revenue.toFixed(0)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {statusMsg && <p className="sub" style={{ marginTop: 8 }}>{statusMsg}</p>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<KpiDashboardApp />);
