import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  extractStructuredData,
  useMcpApp,
  type ToolResultPayload,
} from "./shared.js";

interface SummaryRow {
  period?: string;
  product_name?: string;
  customer_name?: string;
  revenue?: number;
  order_count?: number;
  units_sold?: number;
}

interface SummaryPayload {
  company?: string;
  groupBy?: "month" | "product" | "customer";
  rows?: SummaryRow[];
}

function rowLabel(row: SummaryRow): string {
  return row.period ?? row.product_name ?? row.customer_name ?? "Unknown";
}

function SalesChartApp() {
  const { appRef, data, setData } = useMcpApp<SummaryPayload>("StockroomSalesChart");
  const [loading, setLoading] = useState(false);

  const rows = data?.rows ?? [];
  const maxVal = Math.max(...rows.map((r) => Number(r.revenue ?? 0)), 1);
  const currentGroup = data?.groupBy ?? "month";

  async function switchGroup(groupBy: "month" | "product" | "customer") {
    if (!appRef.current) return;
    setLoading(true);
    try {
      const res = await appRef.current.callServerTool({
        name: "get_sales_summary",
        arguments: { groupBy },
      });
      const parsed = extractStructuredData<SummaryPayload>(
        res as ToolResultPayload,
      );
      if (parsed) setData(parsed);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="wrap">
      <div className="header">
        <div>
          <h2>Sales Summary — {data?.company ?? "Stockroom"}</h2>
          <p className="sub">Grouped by {currentGroup}</p>
        </div>
        <div className="btn-group">
          {(["month", "product", "customer"] as const).map((g) => (
            <button
              key={g}
              type="button"
              className={currentGroup === g ? "active" : "secondary"}
              disabled={loading}
              onClick={() => switchGroup(g)}
            >
              {g}
            </button>
          ))}
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="empty">No sales data available for this selection.</p>
      ) : (
        <div className="bars">
          {rows.map((r, i) => {
            const rev = Number(r.revenue ?? 0);
            const pct = Math.max(2, Math.round((rev / maxVal) * 100));
            return (
              <div className="bar-row" key={`${rowLabel(r)}-${i}`}>
                <span className="bar-label">{rowLabel(r)}</span>
                <div className="bar-track">
                  <div className="bar-fill" style={{ width: `${pct}%` }} />
                </div>
                <span className="bar-val">{rev.toLocaleString()}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<SalesChartApp />);
