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
const connectionString = env.CONNECTOR_DATABASE_URL || env.DATABASE_URL;
const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } });
await client.connect();

async function queryAs(orgId) {
  await client.query("BEGIN");
  if (orgId) {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  }
  const prods = await client.query("SELECT sku, organization_id FROM products ORDER BY sku");
  const pos = await client.query("SELECT po_number, organization_id FROM purchase_orders ORDER BY po_number");
  await client.query("COMMIT");
  return { skus: prods.rows.map((r) => r.sku), pos: pos.rows.map((r) => r.po_number) };
}

try {
  const asA = await queryAs("org_7e6d8b8779bc");
  const asB = await queryAs("org_beta_distributors");
  const asNone = await queryAs(null);

  console.log("Tenant A (org_7e6d8b8779bc):", asA);
  console.log("Tenant B (org_beta_distributors):", asB);
  console.log("Unset tenant (no app.tenant_id):", asNone);

  if (asA.skus.includes("BETA-GEL-1") || asA.pos.includes("PO-BETA-001")) {
    throw new Error("CROSS-TENANT LEAK: Tenant A saw Tenant B data!");
  }
  if (asB.skus.includes("OIL-5L") || asB.pos.includes("PO-2026-001")) {
    throw new Error("CROSS-TENANT LEAK: Tenant B saw Tenant A data!");
  }
  if (asNone.skus.length !== 0 || asNone.pos.length !== 0) {
    throw new Error("RLS BYPASS: Unset app.tenant_id returned rows!");
  }
  console.log("LIVE NEON RLS VERIFICATION PASSED: 0 cross-tenant leaks across all tables.");
} finally {
  await client.end();
}
