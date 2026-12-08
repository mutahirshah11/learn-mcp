import React from "react";
import { createRoot } from "react-dom/client";
import { useMcpApp } from "./shared.js";

interface PlanUsagePayload {
  company?: string;
  planId?: string;
  planName?: string;
  status?: string;
  month?: string;
  used?: number;
  limit?: number;
  remaining?: number;
  upgradeUrl?: string | null;
  chatGptListingMode?: boolean;
}

function PlanUsageApp() {
  const { data } = useMcpApp<PlanUsagePayload>("StockroomPlanUsage");
  const used = data?.used ?? 0;
  const limit = Math.max(1, data?.limit ?? 100);
  const pct = Math.min(100, Math.round((used / limit) * 100));

  return (
    <div className="wrap">
      <div className="header">
        <div>
          <h2>Plan &amp; Monthly Usage — {data?.company ?? "Stockroom"}</h2>
          <p className="sub">
            Plan: <strong>{data?.planName ?? data?.planId ?? "Free Starter"}</strong> · Status:{" "}
            <span className="pill">{data?.status ?? "active"}</span> · Period: {data?.month ?? "Current"}
          </p>
        </div>
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Calls Used</div>
          <div className="kpi-value">{used.toLocaleString()}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Monthly Limit</div>
          <div className="kpi-value">{limit.toLocaleString()}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Remaining</div>
          <div className="kpi-value">{(data?.remaining ?? Math.max(0, limit - used)).toLocaleString()}</div>
        </div>
      </div>

      <div style={{ marginTop: 12 }}>
        <div className="bar-track" style={{ height: 16 }}>
          <div className="bar-fill" style={{ width: `${pct}%` }} />
        </div>
        <p className="sub" style={{ marginTop: 6 }}>
          {pct}% of monthly allowance consumed.
        </p>
      </div>

      {!data?.chatGptListingMode && data?.upgradeUrl && (
        <div style={{ marginTop: 12 }}>
          <a
            href={data.upgradeUrl}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: "inline-block",
              padding: "8px 14px",
              borderRadius: 6,
              background: "var(--accent)",
              color: "#fff",
              textDecoration: "none",
              fontWeight: 600,
              fontSize: 13,
            }}
          >
            Manage / Upgrade Plan on Stripe ↗
          </a>
          <p className="sub" style={{ marginTop: 6 }}>
            Payment always happens on Stripe outside the chat. No card details are collected here.
          </p>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<PlanUsageApp />);
