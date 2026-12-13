import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { extractStructuredData, useMcpApp, type ToolResultPayload } from "./shared.js";

interface ReorderFormData {
  company?: string;
  suppliers: Array<{ id: string; name: string; leadTimeDays: number }>;
  products: Array<{
    sku: string;
    name: string;
    unitCost: number;
    reorderQty: number;
    defaultSupplierId: string;
    stockOnHand: number;
    reorderPoint: number;
  }>;
  preselectedSku?: string;
}

function ReorderForm() {
  const { appRef, data } = useMcpApp<ReorderFormData>("stockroom-reorder-form");
  const [supplierId, setSupplierId] = useState("");
  const [sku, setSku] = useState("");
  const [quantity, setQuantity] = useState(50);
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    const initialProd =
      data.products.find((p) => p.sku === data.preselectedSku) ??
      data.products.find((p) => p.stockOnHand <= p.reorderPoint) ??
      data.products[0];
    if (initialProd) {
      setSku(initialProd.sku);
      setSupplierId(initialProd.defaultSupplierId);
      setQuantity(initialProd.reorderQty);
    } else if (data.suppliers[0]) {
      setSupplierId(data.suppliers[0].id);
    }
  }, [data]);

  const selectedProduct = data?.products.find((p) => p.sku === sku);
  const estimatedTotal = selectedProduct
    ? (selectedProduct.unitCost * quantity).toFixed(2)
    : "0.00";

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!appRef.current || !supplierId || !sku) return;
    setSubmitting(true);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const res = (await appRef.current.callServerTool({
        name: "create_purchase_order",
        arguments: {
          supplierId,
          items: [{ sku, quantity: Number(quantity) }],
          notes: notes.trim() || undefined,
        },
      })) as ToolResultPayload;
      if (res.isError) {
        setErrorMsg(res.content?.[0]?.text ?? "Failed to create Purchase Order.");
      } else {
        const parsed = extractStructuredData<{ poNumber?: string; totalCost?: number }>(res);
        setStatusMsg(
          `Created ${parsed?.poNumber ?? "Purchase Order"} ($${parsed?.totalCost?.toFixed(2) ?? estimatedTotal}) — pending manager approval.`,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to submit PO.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="wrap">
      <div className="header">
        <div>
          <h2>New Purchase Order — {data?.company ?? "Stockroom Inventory"}</h2>
          <p className="sub">Select a SKU and supplier to raise a replenishment PO</p>
        </div>
      </div>

      <form className="form" onSubmit={onSubmit}>
        <label>
          Product (SKU)
          <select
            value={sku}
            onChange={(e) => {
              const nextSku = e.target.value;
              setSku(nextSku);
              const prod = data?.products.find((p) => p.sku === nextSku);
              if (prod) {
                setSupplierId(prod.defaultSupplierId);
                setQuantity(prod.reorderQty);
              }
            }}
          >
            {(data?.products ?? []).map((p) => (
              <option key={p.sku} value={p.sku}>
                {p.sku} — {p.name} (On hand: {p.stockOnHand})
              </option>
            ))}
          </select>
        </label>

        <label>
          Supplier
          <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            {(data?.suppliers ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.leadTimeDays}d lead time)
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
            onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))}
          />
        </label>

        <label>
          Notes (optional)
          <input
            type="text"
            placeholder="e.g. Rush delivery before weekend"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </label>

        <div className="estimate">
          Estimated PO Total: <strong>${estimatedTotal}</strong>
        </div>

        <button type="submit" disabled={submitting || !sku || !supplierId}>
          {submitting ? "Creating PO..." : "Create Purchase Order"}
        </button>

        {statusMsg && <p className="ok">{statusMsg}</p>}
        {errorMsg && <p className="error">{errorMsg}</p>}
      </form>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<ReorderForm />);
