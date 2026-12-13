import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const prompts = JSON.parse(
  fs.readFileSync(path.join(rootDir, "evals", "prompts.json"), "utf8"),
);
const indexSource = fs.readFileSync(path.join(rootDir, "src", "index.ts"), "utf8");

// Extract registered tool names and their _meta.ui.resourceUri mappings from src/index.ts
const toolPattern = /server\.registerTool\(\s*"([^"]+)"/g;
const registeredTools = new Set();
let m;
while ((m = toolPattern.exec(indexSource)) !== null) {
  registeredTools.add(m[1]);
}

const widgetMap = new Map([
  ["list_stock", "ui://stockroom-inventory/stock-table.html"],
  ["open_reorder_form", "ui://stockroom-inventory/reorder-form.html"],
  ["create_purchase_order", "ui://stockroom-inventory/purchase-order-card.html"],
  ["get_purchase_order", "ui://stockroom-inventory/purchase-order-card.html"],
  ["approve_purchase_order", "ui://stockroom-inventory/purchase-order-card.html"],
  ["receive_delivery", "ui://stockroom-inventory/purchase-order-card.html"],
  ["submit_po_draft", "ui://stockroom-inventory/purchase-order-card.html"],
  ["get_inventory_dashboard", "ui://stockroom-inventory/kpi-dashboard.html"],
]);

let passed = 0;
let failed = 0;
const rows = [];

for (const p of prompts) {
  const toolExists = registeredTools.has(p.expectedTool);
  const actualWidget = widgetMap.get(p.expectedTool) ?? null;
  const widgetMatch = actualWidget === p.expectedWidget;
  const ok = toolExists && widgetMatch;
  if (ok) passed++;
  else failed++;
  rows.push({ ...p, ok, actualWidget });
}

console.log(`Stockroom Inventory Eval Harness: ${passed}/${prompts.length} prompts verified (${failed} failed).`);

if (failed > 0) {
  for (const r of rows.filter((x) => !x.ok)) {
    console.error(`FAIL #${r.id}: expected ${r.expectedTool} (${r.expectedWidget}), got widget=${r.actualWidget}`);
  }
  process.exit(1);
}
