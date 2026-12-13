import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

function loadDevVars() {
  const varsPath = path.join(rootDir, ".dev.vars");
  if (!fs.existsSync(varsPath)) return {};
  const out = {};
  for (const line of fs.readFileSync(varsPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx > 0) out[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
  }
  return out;
}

const env = { ...loadDevVars(), ...process.env };
const connectionString = env.DATABASE_URL || env.CONNECTOR_DATABASE_URL;
if (!connectionString) {
  console.error("Missing DATABASE_URL or CONNECTOR_DATABASE_URL");
  process.exit(1);
}

const ORG_A = "org_7e6d8b8779bc"; // Primary signed-in company (Mutahir Hussain Shah's Company)
const ORG_B = "org_beta_distributors"; // Second tenant for cross-tenant isolation proof

async function seedCompany(client, orgId, data) {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

  for (const s of data.suppliers) {
    await client.query(
      `INSERT INTO suppliers (id, organization_id, name, contact_email, lead_time_days, payment_terms, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (organization_id, id) DO UPDATE SET
         name = EXCLUDED.name,
         contact_email = EXCLUDED.contact_email,
         lead_time_days = EXCLUDED.lead_time_days,
         payment_terms = EXCLUDED.payment_terms,
         notes = EXCLUDED.notes`,
      [s.id, orgId, s.name, s.email, s.leadTime, s.terms, s.notes],
    );
  }

  for (const p of data.products) {
    await client.query(
      `INSERT INTO products (id, organization_id, sku, name, category, unit, unit_cost, stock_on_hand, reorder_point, reorder_qty, default_supplier_id, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (organization_id, id) DO UPDATE SET
         name = EXCLUDED.name,
         unit_cost = EXCLUDED.unit_cost,
         stock_on_hand = EXCLUDED.stock_on_hand,
         reorder_point = EXCLUDED.reorder_point,
         reorder_qty = EXCLUDED.reorder_qty,
         default_supplier_id = EXCLUDED.default_supplier_id`,
      [p.id, orgId, p.sku, p.name, p.category, p.unit, p.unitCost, p.stockOnHand, p.reorderPoint, p.reorderQty, p.supplierId, p.notes],
    );
  }

  for (const m of data.movements) {
    await client.query(
      `INSERT INTO stock_movements (id, organization_id, product_id, movement_type, quantity_delta, reference_id, reason, recorded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (organization_id, id) DO NOTHING`,
      [m.id, orgId, m.productId, m.type, m.delta, m.ref, m.reason, m.recordedBy],
    );
  }

  for (const po of data.purchaseOrders) {
    await client.query(
      `INSERT INTO purchase_orders (id, organization_id, po_number, supplier_id, status, total_cost, expected_date, notes, created_by, approved_by, approved_at, received_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (organization_id, id) DO NOTHING`,
      [
        po.id,
        orgId,
        po.poNumber,
        po.supplierId,
        po.status,
        po.totalCost,
        po.expectedDate,
        po.notes,
        po.createdBy,
        po.approvedBy ?? null,
        po.approvedAt ?? null,
        po.receivedAt ?? null,
      ],
    );
    for (const item of po.items) {
      await client.query(
        `INSERT INTO purchase_order_items (id, organization_id, po_id, product_id, quantity, unit_cost, line_total)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (organization_id, id) DO NOTHING`,
        [item.id, orgId, po.id, item.productId, item.qty, item.unitCost, item.lineTotal],
      );
    }
  }

  await client.query(
    `INSERT INTO company_reorder_playbooks (organization_id, content_md, updated_by)
     VALUES ($1, $2, 'seed')
     ON CONFLICT (organization_id) DO UPDATE SET content_md = EXCLUDED.content_md`,
    [orgId, data.playbook],
  );

  await client.query("COMMIT");
  console.log(`Seeded company ${orgId}: ${data.suppliers.length} suppliers, ${data.products.length} products, ${data.purchaseOrders.length} POs`);
}

const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } });
await client.connect();
try {
  await seedCompany(client, ORG_A, {
    suppliers: [
      { id: "sup_punjab_mills", name: "Punjab Edible Oils & Mills", email: "orders@punjabmills.pk", leadTime: 3, terms: "Net 15", notes: "Primary cooking oil & ghee supplier; delivers Tuesdays & Fridays." },
      { id: "sup_indus_grains", name: "Indus Grain Traders", email: "dispatch@indusgrains.pk", leadTime: 5, terms: "Net 30", notes: "Basmati rice & wheat flour bulk sacks." },
      { id: "sup_khyber_tea", name: "Khyber Tea & Spices Co.", email: "wholesale@khybertea.pk", leadTime: 4, terms: "Net 15", notes: "Tea cartons and whole spices; minimum 25 cartons per PO." },
      { id: "sup_sindh_sugar", name: "Sindh Sugar & Packaging", email: "sales@sindhsugar.pk", leadTime: 2, terms: "Net 7", notes: "Fast 2-day replenishment for sugar and corrugated boxes." },
    ],
    products: [
      { id: "prod_oil_5l", sku: "OIL-5L", name: "Cooking Oil 5L Tin", category: "Oils", unit: "tin", unitCost: 11.50, stockOnHand: 18, reorderPoint: 40, reorderQty: 120, supplierId: "sup_punjab_mills", notes: "Fastest-moving SKU; keep >= 40 tins." },
      { id: "prod_rice_10kg", sku: "RICE-10", name: "Super Basmati Rice 10kg", category: "Grains", unit: "bag", unitCost: 15.00, stockOnHand: 12, reorderPoint: 30, reorderQty: 80, supplierId: "sup_indus_grains", notes: "Low stock alert active." },
      { id: "prod_flour_20kg", sku: "FLOUR-20", name: "Chakki Wheat Flour 20kg", category: "Grains", unit: "sack", unitCost: 11.00, stockOnHand: 65, reorderPoint: 25, reorderQty: 60, supplierId: "sup_indus_grains", notes: "Healthy buffer." },
      { id: "prod_tea_1kg", sku: "TEA-1KG", name: "Black Tea 1kg Pack", category: "Beverages", unit: "pack", unitCost: 7.50, stockOnHand: 9, reorderPoint: 25, reorderQty: 60, supplierId: "sup_khyber_tea", notes: "Below reorder point; prioritize." },
      { id: "prod_sugar_5kg", sku: "SUGAR-5", name: "Refined White Sugar 5kg", category: "Staples", unit: "bag", unitCost: 5.50, stockOnHand: 90, reorderPoint: 35, reorderQty: 100, supplierId: "sup_sindh_sugar", notes: "Well stocked." },
      { id: "prod_masala_1kg", sku: "MASALA-1", name: "Garam Masala 1kg Jar", category: "Spices", unit: "jar", unitCost: 8.20, stockOnHand: 28, reorderPoint: 15, reorderQty: 40, supplierId: "sup_khyber_tea", notes: "Steady demand." },
      { id: "prod_box_lg", sku: "BOX-LG", name: "Corrugated Shipping Box (Large)", category: "Packaging", unit: "pack-25", unitCost: 12.00, stockOnHand: 6, reorderPoint: 15, reorderQty: 40, supplierId: "sup_sindh_sugar", notes: "Critical packaging low stock." },
      { id: "prod_ghee_5kg", sku: "GHEE-5KG", name: "Banaspati Ghee 5kg Tin", category: "Oils", unit: "tin", unitCost: 12.40, stockOnHand: 44, reorderPoint: 20, reorderQty: 60, supplierId: "sup_punjab_mills", notes: "Normal stock." },
    ],
    movements: [
      { id: "mov_001", productId: "prod_oil_5l", type: "receipt", delta: 100, ref: "PO-2026-001", reason: "Initial December replenishment", recordedBy: "seed" },
      { id: "mov_002", productId: "prod_oil_5l", type: "issue", delta: -82, ref: "DISPATCH-DEC-W1", reason: "Wholesale dispatch to Lahore Traders", recordedBy: "seed" },
      { id: "mov_003", productId: "prod_rice_10kg", type: "issue", delta: -28, ref: "DISPATCH-DEC-W2", reason: "Retail store restock", recordedBy: "seed" },
      { id: "mov_004", productId: "prod_tea_1kg", type: "issue", delta: -16, ref: "DISPATCH-DEC-W2", reason: "Karachi Foods shipment", recordedBy: "seed" },
    ],
    purchaseOrders: [
      {
        id: "po_2026_001",
        poNumber: "PO-2026-001",
        supplierId: "sup_punjab_mills",
        status: "received",
        totalCost: 1150.00,
        expectedDate: "2026-12-03",
        notes: "Delivered on time, 100 tins inspected.",
        createdBy: "seed",
        approvedBy: "seed",
        approvedAt: "2026-12-01T09:00:00Z",
        receivedAt: "2026-12-03T14:30:00Z",
        items: [{ id: "poi_001", productId: "prod_oil_5l", qty: 100, unitCost: 11.50, lineTotal: 1150.00 }],
      },
      {
        id: "po_2026_002",
        poNumber: "PO-2026-002",
        supplierId: "sup_indus_grains",
        status: "approved",
        totalCost: 1200.00,
        expectedDate: "2026-12-16",
        notes: "Approved rush order for Super Basmati Rice.",
        createdBy: "seed",
        approvedBy: "seed",
        approvedAt: "2026-12-10T10:15:00Z",
        items: [{ id: "poi_002", productId: "prod_rice_10kg", qty: 80, unitCost: 15.00, lineTotal: 1200.00 }],
      },
      {
        id: "po_2026_003",
        poNumber: "PO-2026-003",
        supplierId: "sup_khyber_tea",
        status: "pending_approval",
        totalCost: 450.00,
        expectedDate: "2026-12-18",
        notes: "Awaiting manager approval for Black Tea restock.",
        createdBy: "seed",
        items: [{ id: "poi_003", productId: "prod_tea_1kg", qty: 60, unitCost: 7.50, lineTotal: 450.00 }],
      },
    ],
    playbook: `# Reorder Playbook — Mutahir Hussain Shah's Company

1. **Approval threshold:** Any purchase order above **$500** (or any PO for a new supplier) must be approved by a manager/owner via \`approve_purchase_order\`.
2. **Safety stock rule:** Flag any SKU whose \`stock_on_hand <= reorder_point\`, prioritizing items with lead time >= 4 days first (Indus Grain Traders, Khyber Tea).
3. **Batching:** Combine low-stock items from the same supplier into one Purchase Order draft (\`add_to_po_draft\`) before calling \`submit_po_draft\`.
4. **Delivery verification:** Never mark a PO received until the physical count matches; record discrepancies via \`record_stock_movement\` (type: \`adjustment\`).
`,
  });

  await seedCompany(client, ORG_B, {
    suppliers: [
      { id: "sup_beta_pharma", name: "Karachi ColdChain Packaging", email: "ops@coldchain.pk", leadTime: 2, terms: "Net 30", notes: "Confidential Beta supplier." },
    ],
    products: [
      { id: "prod_beta_ice", sku: "BETA-GEL-1", name: "Medical Ice Gel Pack (Case)", category: "ColdChain", unit: "case", unitCost: 22.00, stockOnHand: 5, reorderPoint: 20, reorderQty: 50, supplierId: "sup_beta_pharma", notes: "Beta-only SKU." },
    ],
    movements: [
      { id: "mov_beta_001", productId: "prod_beta_ice", type: "receipt", delta: 25, ref: "PO-BETA-001", reason: "Beta initial stock", recordedBy: "seed_beta" },
    ],
    purchaseOrders: [
      {
        id: "po_beta_001",
        poNumber: "PO-BETA-001",
        supplierId: "sup_beta_pharma",
        status: "pending_approval",
        totalCost: 1100.00,
        expectedDate: "2026-12-20",
        notes: "Beta confidential reorder.",
        createdBy: "seed_beta",
        items: [{ id: "poi_beta_001", productId: "prod_beta_ice", qty: 50, unitCost: 22.00, lineTotal: 1100.00 }],
      },
    ],
    playbook: `# Reorder Playbook — Karachi ColdChain Ltd.

- Confidential Beta company rule: keep at least 20 cases of BETA-GEL-1 on hand at all times.
`,
  });
} finally {
  await client.end();
}
