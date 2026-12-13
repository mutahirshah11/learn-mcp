import { createRoot } from "react-dom/client";
import { useMcpApp } from "./shared.js";

interface DashboardPayload {
  companyName: string;
  kpis: {
    totalSkus: number;
    totalUnitsOnHand: number;
    totalStockValue: number;
    lowStockCount: number;
    pendingApprovalPos: number;
    approvedAwaitingDeliveryPos: number;
    openPoValue: number;
  };
  lowStockItems: Array<{
    sku: string;
    name: string;
    stockOnHand: number;
    reorderPoint: number;
    reorderQty: number;
    supplierName: string;
    leadTimeDays: number;
  }>;
  categoryBreakdown: Array<{
    category: string;
    skuCount: number;
    units: number;
    value: number;
  }>;
}

function InventoryKpiDashboard() {
  const { appRef, data } = useMcpApp<DashboardPayload>("stockroom-inventory-kpi");

  if (!data) {
    return (
      <div className="wrap">
        <p className="empty">Loading Stockroom Inventory KPI dashboard...</p>
      </div>
    );
  }

  const maxCatVal = Math.max(1, ...data.categoryBreakdown.map((c) => c.value));

  return (
    <div className="wrap">
      <div className="header">
        <div>
          <h2>Inventory KPI Dashboard — {data.companyName}</h2>
          <p className="sub">Real-time warehouse stock health and open purchasing pipeline</p>
        </div>
        <div className="btn-group">
          <button
            className="secondary"
            onClick={() =>
              appRef.current?.callServerTool({
                name: "list_stock",
                arguments: { lowStockOnly: true },
              })
            }
          >
            Low Stock Table
          </button>
          <button
            onClick={() =>
              appRef.current?.callServerTool({
                name: "open_reorder_form",
                arguments: {},
              })
            }
          >
            + New PO
          </button>
        </div>
      </div>

      <div className="kpi-grid" style={{ marginBottom: 14 }}>
        <div className="kpi-card">
          <div className="kpi-label">Stock Value</div>
          <div className="kpi-value">${data.kpis.totalStockValue.toLocaleString()}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Low-Stock Alerts</div>
          <div className="kpi-value" style={{ color: data.kpis.lowStockCount > 0 ? "#dc2626" : "#16a34a" }}>
            {data.kpis.lowStockCount} / {data.kpis.totalSkus} SKUs
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Pending Approval</div>
          <div className="kpi-value">{data.kpis.pendingApprovalPos} PO(s)</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Open PO Value</div>
          <div className="kpi-value">${data.kpis.openPoValue.toLocaleString()}</div>
        </div>
      </div>

      <div style={{ marginBottom: 14 }}>
        <div className="kpi-label" style={{ marginBottom: 6 }}>
          Inventory Value by Category
        </div>
        <div className="bars">
          {data.categoryBreakdown.map((cat) => (
            <div className="bar-row" key={cat.category}>
              <div className="bar-label">{cat.category}</div>
              <div className="bar-track">
                <div
                  className="bar-fill"
                  style={{ width: `${Math.max(4, (cat.value / maxCatVal) * 100)}%` }}
                />
              </div>
              <div className="bar-val">${cat.value.toFixed(0)}</div>
            </div>
          ))}
        </div>
      </div>

      {data.lowStockItems.length > 0 && (
        <div>
          <div className="kpi-label" style={{ marginBottom: 6 }}>
            Priority Reorders
          </div>
          <table>
            <thead>
              <tr>
                <th>SKU</th>
                <th>Item</th>
                <th className="num">Stock / Reorder Pt</th>
                <th>Supplier</th>
              </tr>
            </thead>
            <tbody>
              {data.lowStockItems.map((item) => (
                <tr key={item.sku}>
                  <td className="mono">{item.sku}</td>
                  <td>{item.name}</td>
                  <td className="num">
                    {item.stockOnHand} / {item.reorderPoint}
                  </td>
                  <td>
                    {item.supplierName} ({item.leadTimeDays}d)
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<InventoryKpiDashboard />);
