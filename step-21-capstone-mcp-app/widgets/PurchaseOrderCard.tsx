import { useState } from "react";
import { createRoot } from "react-dom/client";
import { extractStructuredData, useMcpApp, type ToolResultPayload } from "./shared.js";

interface PoLine {
  sku: string;
  productName: string;
  quantity: number;
  unitCost: number;
  lineTotal: number;
}

interface PoCardData {
  company?: string;
  poNumber: string;
  supplierName: string;
  status: "pending_approval" | "approved" | "received" | "cancelled";
  totalCost: number;
  expectedDate: string;
  notes?: string;
  items: PoLine[];
}

function statusPillClass(status: string): string {
  if (status === "received") return "pill-shipped";
  if (status === "approved") return "pill-confirmed";
  if (status === "cancelled") return "pill-cancelled";
  return "pill-pending";
}

function PurchaseOrderCard() {
  const { appRef, data, setData } = useMcpApp<PoCardData>("stockroom-po-card");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function runAction(toolName: "approve_purchase_order" | "receive_delivery") {
    if (!appRef.current || !data) return;
    setBusy(true);
    setFeedback(null);
    setError(null);
    try {
      const res = (await appRef.current.callServerTool({
        name: toolName,
        arguments: { poNumber: data.poNumber },
      })) as ToolResultPayload;
      if (res.isError) {
        setError(res.content?.[0]?.text ?? "Action failed.");
      } else {
        const updated = extractStructuredData<PoCardData>(res);
        if (updated?.poNumber) setData(updated);
        setFeedback(
          toolName === "approve_purchase_order"
            ? `Approved ${data.poNumber} and emitted po.approved event.`
            : `Received delivery for ${data.poNumber} — warehouse stock updated.`,
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed.");
    } finally {
      setBusy(false);
    }
  }

  if (!data) {
    return (
      <div className="wrap">
        <p className="empty">Waiting for Purchase Order details...</p>
      </div>
    );
  }

  return (
    <div className="wrap">
      <div className="header">
        <div>
          <h2>
            {data.poNumber} — {data.supplierName}
          </h2>
          <p className="sub">
            {data.company ?? "Stockroom Inventory"} · Expected {data.expectedDate}
          </p>
        </div>
        <span className={`pill ${statusPillClass(data.status)}`}>
          {data.status.replace("_", " ")}
        </span>
      </div>

      <table>
        <thead>
          <tr>
            <th>SKU</th>
            <th>Product</th>
            <th className="num">Qty</th>
            <th className="num">Unit Cost</th>
            <th className="num">Line Total</th>
          </tr>
        </thead>
        <tbody>
          {(data.items ?? []).map((item) => (
            <tr key={item.sku}>
              <td className="mono">{item.sku}</td>
              <td>{item.productName}</td>
              <td className="num">{item.quantity}</td>
              <td className="num">${item.unitCost.toFixed(2)}</td>
              <td className="num">${item.lineTotal.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="footer" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <strong>Total: ${Number(data.totalCost).toFixed(2)}</strong>
        <div className="btn-group">
          {data.status === "pending_approval" && (
            <button disabled={busy} onClick={() => runAction("approve_purchase_order")}>
              {busy ? "Approving..." : "Approve PO (Manager)"}
            </button>
          )}
          {data.status === "approved" && (
            <button disabled={busy} onClick={() => runAction("receive_delivery")}>
              {busy ? "Recording..." : "Mark Delivery Received"}
            </button>
          )}
        </div>
      </div>

      {feedback && <p className="ok">{feedback}</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<PurchaseOrderCard />);
