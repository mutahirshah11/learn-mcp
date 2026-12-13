import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { useMcpApp } from "./shared.js";

interface StockItem {
  sku: string;
  name: string;
  category: string;
  unit: string;
  unitCost: number;
  stockOnHand: number;
  reorderPoint: number;
  reorderQty: number;
  isLowStock: boolean;
  stockValue: number;
  supplierName: string;
  leadTimeDays: number;
}

interface StockTableData {
  company?: string;
  items: StockItem[];
  lowStockOnly?: boolean;
}

function StockTable() {
  const { appRef, data } = useMcpApp<StockTableData>("stockroom-stock-table");
  const [query, setQuery] = useState("");
  const [onlyLow, setOnlyLow] = useState(false);
  const [draftMsg, setDraftMsg] = useState<string | null>(null);
  const [busySku, setBusySku] = useState<string | null>(null);

  const items = data?.items ?? [];
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if ((onlyLow || data?.lowStockOnly) && !item.isLowStock) return false;
      if (!q) return true;
      return (
        item.sku.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.supplierName.toLowerCase().includes(q)
      );
    });
  }, [items, query, onlyLow, data?.lowStockOnly]);

  async function addToDraft(item: StockItem) {
    if (!appRef.current) return;
    setBusySku(item.sku);
    setDraftMsg(null);
    try {
      await appRef.current.callServerTool({
        name: "add_to_po_draft",
        arguments: { sku: item.sku, quantity: item.reorderQty },
      });
      setDraftMsg(`Added ${item.reorderQty} x ${item.sku} to your PO draft.`);
    } catch (e) {
      setDraftMsg(e instanceof Error ? e.message : "Could not add to draft.");
    } finally {
      setBusySku(null);
    }
  }

  return (
    <div className="wrap">
      <div className="header">
        <div>
          <h2>Warehouse Stock — {data?.company ?? "Stockroom Inventory"}</h2>
          <p className="sub">
            Showing {filtered.length} of {items.length} SKU(s)
          </p>
        </div>
        <div className="btn-group">
          <input
            type="search"
            placeholder="Filter SKU, item, supplier..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button
            className={onlyLow ? "active" : "secondary"}
            onClick={() => setOnlyLow((v) => !v)}
          >
            Low Stock Only
          </button>
        </div>
      </div>

      {draftMsg && <p className="ok">{draftMsg}</p>}

      {filtered.length === 0 ? (
        <p className="empty">No matching SKUs found.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>SKU</th>
              <th>Product</th>
              <th>Supplier</th>
              <th className="num">On Hand</th>
              <th className="num">Reorder Pt</th>
              <th className="num">Value</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((item) => (
              <tr key={item.sku}>
                <td className="mono">{item.sku}</td>
                <td>{item.name}</td>
                <td>{item.supplierName}</td>
                <td className="num">
                  {item.stockOnHand} {item.unit}
                </td>
                <td className="num">{item.reorderPoint}</td>
                <td className="num">${item.stockValue.toFixed(2)}</td>
                <td>
                  <span
                    className={`pill ${item.isLowStock ? "pill-cancelled" : "pill-shipped"}`}
                  >
                    {item.isLowStock ? "Low Stock" : "Healthy"}
                  </span>
                </td>
                <td>
                  <button
                    className="secondary"
                    disabled={busySku === item.sku}
                    onClick={() => addToDraft(item)}
                  >
                    {busySku === item.sku ? "Adding..." : `+ Draft (${item.reorderQty})`}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StockTable />);
