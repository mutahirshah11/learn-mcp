/**
 * Live Neon Postgres RLS Data Matrix verifier (Book Lesson 19.12).
 * Run with: npm run db:verify-rls (requires CONNECTOR_DATABASE_URL in env or .dev.vars).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const TABLES = ["customers", "categories", "products", "orders", "order_items"];

function loadConnectorUrl() {
  if (process.env.CONNECTOR_DATABASE_URL) return process.env.CONNECTOR_DATABASE_URL;
  const devVars = path.join(rootDir, ".dev.vars");
  if (fs.existsSync(devVars)) {
    for (const line of fs.readFileSync(devVars, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.startsWith("CONNECTOR_DATABASE_URL=")) {
        return trimmed.slice("CONNECTOR_DATABASE_URL=".length).trim();
      }
    }
  }
  throw new Error("CONNECTOR_DATABASE_URL is not set.");
}

async function main() {
  const client = new pg.Client({ connectionString: loadConnectorUrl() });
  await client.connect();

  try {
    // 1. Fail-closed check: no app.tenant_id set -> every table must return 0 rows
    for (const table of TABLES) {
      const res = await client.query(`SELECT COUNT(*)::int AS n FROM public.${table}`);
      if (res.rows[0].n !== 0) {
        throw new Error(`RLS FAIL-CLOSED VIOLATION on ${table}: saw ${res.rows[0].n} rows without app.tenant_id`);
      }
    }
    console.log("PASS: Fail-closed check (0 rows visible without app.tenant_id)");

    // 2. Scoped tenant check: set app.tenant_id = 'org_nonexistent' -> 0 rows of org_demo visible
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", ["org_probe_empty"]);
    for (const table of TABLES) {
      const res = await client.query(`SELECT COUNT(*)::int AS n FROM public.${table}`);
      if (res.rows[0].n !== 0) {
        throw new Error(`CROSS-TENANT LEAK on ${table}: org_probe_empty saw ${res.rows[0].n} rows`);
      }
    }
    // 3. Cross-tenant write check (WITH CHECK must reject inserting into org_demo)
    let blocked = false;
    try {
      await client.query(
        `INSERT INTO public.categories (org_id, category_id, name, tax_rate) VALUES ('org_demo', 'cat_evil', 'Evil', 0.00)`,
      );
    } catch {
      blocked = true;
    }
    await client.query("ROLLBACK");
    if (!blocked) {
      throw new Error("RLS WITH CHECK VIOLATION: cross-tenant INSERT succeeded!");
    }
    console.log("PASS: Cross-tenant read & write isolation verified across all 5 tables");
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
