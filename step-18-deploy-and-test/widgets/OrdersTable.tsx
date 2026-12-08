import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  extractStructuredData,
  useMcpApp,
  type ToolResultPayload,
} from "./shared.js";

interface OrderRow {
  order_id: string;
  order_date: string;
  status: string;
  customer_id: string;
  customer_name: string;
  line_count: number;
  order_total: number;
}

interface OrdersPayload {
  company?: string;
  count?: number;
  hasMore?: boolean;
  nextCursor?: string | null;
  orders?: OrderRow[];
}

function OrdersTableApp() {
  const { appRef, data, setData } = useMcpApp<OrdersPayload>("StockroomOrdersTable");
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const orders = data?.orders ?? [];
  const visible = filter.trim()
    ? orders.filter(
        (o) =>
          o.customer_name.toLowerCase().includes(filter.toLowerCase()) ||
          o.order_id.toLowerCase().includes(filter.toLowerCase()) ||
          o.status.toLowerCase().includes(filter.toLowerCase()),
      )
    : orders;

  async function loadNextPage() {
    if (!appRef.current || !data?.nextCursor) return;
    setLoading(true);
    setError(null);
    try {
      const res = await appRef.current.callServerTool({
        name: "list_orders",
        arguments: { cursor: data.nextCursor, limit: 10 },
      });
      const parsed = extractStructuredData<OrdersPayload>(
        res as ToolResultPayload,
      );
      if (parsed) setData(parsed);
    } catch {
      setError("Could not load next page.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="wrap">
      <div className="header">
        <div>
          <h2>Orders — {data?.company ?? "Stockroom"}</h2>
          <p className="sub">Showing {visible.length} order(s)</p>
        </div>
        <input
          type="search"
          placeholder="Filter customer, ID, status..."
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>

      {error && <div className="error">{error}</div>}

      {visible.length === 0 ? (
        <p className="empty">Waiting for orders or no rows match your filter.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Order</th>
              <th>Date</th>
              <th>Customer</th>
              <th>Status</th>
              <th className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((o) => (
              <tr key={o.order_id}>
                <td className="mono">{o.order_id}</td>
                <td>{o.order_date}</td>
                <td>{o.customer_name}</td>
                <td>
                  <span className={`pill pill-${o.status}`}>{o.status}</span>
                </td>
                <td className="num">{Number(o.order_total).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {data?.hasMore && data.nextCursor && (
        <div className="footer">
          <button type="button" onClick={loadNextPage} disabled={loading}>
            {loading ? "Loading..." : "Next page →"}
          </button>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<OrdersTableApp />);
