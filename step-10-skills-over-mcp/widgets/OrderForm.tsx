import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  extractStructuredData,
  useMcpApp,
  type ToolResultPayload,
} from "./shared.js";

interface CustomerOption {
  customer_id: string;
  name: string;
  city: string;
}

interface ProductOption {
  sku: string;
  name: string;
  unit_price: number;
}

interface OrderFormPayload {
  company?: string;
  customers?: CustomerOption[];
  products?: ProductOption[];
}

function OrderFormApp() {
  const { appRef, data } = useMcpApp<OrderFormPayload>("StockroomOrderForm");
  const customers = data?.customers ?? [];
  const products = data?.products ?? [];

  const [customerId, setCustomerId] = useState("");
  const [sku, setSku] = useState("");
  const [quantity, setQuantity] = useState(10);
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  const selectedCustomer = customerId || customers[0]?.customer_id || "";
  const selectedSku = sku || products[0]?.sku || "";
  const activeProduct = products.find((p) => p.sku === selectedSku);
  const estTotal = activeProduct ? activeProduct.unit_price * quantity : 0;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!appRef.current || !selectedCustomer || !selectedSku) return;
    setSubmitting(true);
    setStatus(null);
    try {
      const res = await appRef.current.callServerTool({
        name: "create_order",
        arguments: {
          customerId: selectedCustomer,
          items: [{ sku: selectedSku, quantity }],
        },
      });
      const payload = res as ToolResultPayload;
      if (payload.isError) {
        const msg =
          payload.content?.find((c) => c.type === "text")?.text ??
          "Order creation failed.";
        setStatus({ ok: false, text: msg });
      } else {
        const created = extractStructuredData<{ order?: { orderId?: string; orderTotal?: number } }>(
          payload,
        );
        const orderId = created?.order?.orderId ?? "new order";
        const total = created?.order?.orderTotal ?? estTotal;
        setStatus({
          ok: true,
          text: `Created ${orderId} (total ${Number(total).toLocaleString()}).`,
        });
        await appRef.current.sendMessage({
          role: "user",
          content: [
            {
              type: "text",
              text: `Submitted order ${orderId} via Stockroom Order Form (${quantity} x ${selectedSku} for ${selectedCustomer}).`,
            },
          ],
        });
      }
    } catch {
      setStatus({ ok: false, text: "Network error while creating order." });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="wrap">
      <h2>New Sales Order — {data?.company ?? "Stockroom"}</h2>
      <p className="sub">
        Submits directly through <code>create_order</code> with your verified company token.
      </p>
      <form onSubmit={handleSubmit} className="form">
        <label>
          Customer
          <select
            value={selectedCustomer}
            onChange={(e) => setCustomerId(e.target.value)}
            required
          >
            {customers.map((c) => (
              <option key={c.customer_id} value={c.customer_id}>
                {c.name} ({c.city})
              </option>
            ))}
          </select>
        </label>

        <label>
          Product
          <select
            value={selectedSku}
            onChange={(e) => setSku(e.target.value)}
            required
          >
            {products.map((p) => (
              <option key={p.sku} value={p.sku}>
                {p.name} ({p.sku}) — {p.unit_price}
              </option>
            ))}
          </select>
        </label>

        <label>
          Quantity
          <input
            type="number"
            min={1}
            max={10000}
            value={quantity}
            onChange={(e) => setQuantity(Math.max(1, Number(e.target.value)))}
            required
          />
        </label>

        <div className="estimate">
          Estimated total: <strong>{estTotal.toLocaleString()}</strong>
        </div>

        <button type="submit" disabled={submitting || !selectedCustomer || !selectedSku}>
          {submitting ? "Creating order..." : "Create Order"}
        </button>

        {status && (
          <div className={status.ok ? "ok" : "error"}>{status.text}</div>
        )}
      </form>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<OrderFormApp />);
