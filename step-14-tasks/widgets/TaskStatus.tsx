import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { extractStructuredData, useMcpApp, type ToolResultPayload } from "./shared.js";

interface TaskStatusPayload {
  company?: string;
  taskId?: string;
  runId?: string;
  status?: string;
  currentStep?: string;
  progressPercent?: number;
  statusMessage?: string;
  refusalReason?: string | null;
  summary?: {
    startDate: string;
    endDate: string;
    orderCount: number;
    totalRevenue: number;
    byMonth?: Array<{ month: string; revenue: number; orders: number }>;
  } | null;
}

function TaskStatusApp() {
  const { appRef, data, setData, connected } =
    useMcpApp<TaskStatusPayload>("stockroom-task-status");
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const taskId = data?.taskId ?? data?.runId ?? null;
  const pct = Math.max(0, Math.min(100, Number(data?.progressPercent ?? 0)));
  const status = data?.status ?? "working";

  async function handleRefresh() {
    if (!appRef.current || !taskId) return;
    setRefreshing(true);
    setError(null);
    try {
      const res = await appRef.current.callServerTool({
        name: "get_report_status",
        arguments: { runId: taskId },
      });
      const parsed = extractStructuredData<TaskStatusPayload>(
        res as ToolResultPayload,
      );
      if (parsed) setData(parsed);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to refresh status");
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="wrap">
      <div className="header">
        <div>
          <h2>Sales Report Task</h2>
          <p className="sub">
            {data?.company ? `${data.company} · ` : ""}
            {taskId ? <span className="mono">{taskId}</span> : "Waiting for task handle..."}
          </p>
        </div>
        <div className="btn-group">
          <span className="pill">{status}</span>
          {taskId && (
            <button
              type="button"
              className="secondary"
              disabled={!connected || refreshing}
              onClick={handleRefresh}
            >
              {refreshing ? "Refreshing..." : "Refresh"}
            </button>
          )}
        </div>
      </div>

      <div className="bar-track" style={{ marginBottom: 10 }}>
        <div className="bar-fill" style={{ width: `${pct}%` }} />
      </div>
      <p className="sub" style={{ marginBottom: 12 }}>
        {pct}% · Step: <strong>{data?.currentStep ?? "queued"}</strong>
        {data?.statusMessage ? ` — ${data.statusMessage}` : ""}
      </p>

      {data?.refusalReason && <p className="error">{data.refusalReason}</p>}
      {error && <p className="error">{error}</p>}

      {data?.summary && (
        <div style={{ marginTop: 12 }}>
          <div className="estimate" style={{ marginBottom: 10 }}>
            <strong>Period:</strong> {data.summary.startDate} to {data.summary.endDate} ·{" "}
            <strong>Orders:</strong> {data.summary.orderCount} ·{" "}
            <strong>Total Revenue:</strong> ${data.summary.totalRevenue.toFixed(2)}
          </div>
          {data.summary.byMonth && data.summary.byMonth.length > 0 && (
            <table>
              <thead>
                <tr>
                  <th>Month</th>
                  <th className="num">Orders</th>
                  <th className="num">Revenue</th>
                </tr>
              </thead>
              <tbody>
                {data.summary.byMonth.map((row) => (
                  <tr key={row.month}>
                    <td className="mono">{row.month}</td>
                    <td className="num">{row.orders}</td>
                    <td className="num">${row.revenue.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<TaskStatusApp />);
}
