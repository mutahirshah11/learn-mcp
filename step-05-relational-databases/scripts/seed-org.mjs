import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "@neondatabase/serverless";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const devVarsPath = path.join(rootDir, ".dev.vars");
  if (fs.existsSync(devVarsPath)) {
    const content = fs.readFileSync(devVarsPath, "utf8");
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const idx = trimmed.indexOf("=");
      if (idx > 0 && trimmed.slice(0, idx).trim() === "DATABASE_URL") {
        return trimmed.slice(idx + 1).trim();
      }
    }
  }
  throw new Error(
    "DATABASE_URL is not set. Export DATABASE_URL or add it to .dev.vars.",
  );
}

async function main() {
  const targetOrgId = process.argv[2]?.trim();
  if (!targetOrgId) {
    console.error("Usage: npm run db:seed -- <org_id>");
    process.exit(1);
  }

  const pool = new Pool({ connectionString: loadDatabaseUrl() });
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    await client.query(
      `INSERT INTO public.customers (org_id, customer_id, name, email, city)
       SELECT $1, customer_id, name, email, city
       FROM public.customers WHERE org_id = 'org_demo'
       ON CONFLICT (org_id, customer_id) DO NOTHING`,
      [targetOrgId],
    );

    await client.query(
      `INSERT INTO public.categories (org_id, category_id, name, tax_rate)
       SELECT $1, category_id, name, tax_rate
       FROM public.categories WHERE org_id = 'org_demo'
       ON CONFLICT (org_id, category_id) DO NOTHING`,
      [targetOrgId],
    );

    await client.query(
      `INSERT INTO public.products (org_id, product_id, category_id, sku, name, unit_price)
       SELECT $1, product_id, category_id, sku, name, unit_price
       FROM public.products WHERE org_id = 'org_demo'
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [targetOrgId],
    );

    await client.query(
      `INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
       SELECT $1, order_id, customer_id, order_date, status
       FROM public.orders WHERE org_id = 'org_demo'
       ON CONFLICT (org_id, order_id) DO NOTHING`,
      [targetOrgId],
    );

    await client.query(
      `INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       SELECT $1, order_id, line_no, product_id, quantity, unit_price
       FROM public.order_items WHERE org_id = 'org_demo'
       ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
      [targetOrgId],
    );

    await client.query("COMMIT");
    console.log(`Seeded demo sales data into company "${targetOrgId}".`);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
