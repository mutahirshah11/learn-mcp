import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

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

  const client = new pg.Client({ connectionString: loadDatabaseUrl() });
  await client.connect();

  try {
    // 1. Read org_demo rows under forced RLS by setting app.tenant_id = 'org_demo'
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [
      "org_demo",
    ]);
    const customers = (
      await client.query(
        "SELECT customer_id, name, email, city FROM public.customers",
      )
    ).rows;
    const categories = (
      await client.query(
        "SELECT category_id, name, tax_rate FROM public.categories",
      )
    ).rows;
    const products = (
      await client.query(
        "SELECT product_id, category_id, sku, name, unit_price FROM public.products",
      )
    ).rows;
    const orders = (
      await client.query(
        "SELECT order_id, customer_id, order_date, status FROM public.orders",
      )
    ).rows;
    const orderItems = (
      await client.query(
        "SELECT order_id, line_no, product_id, quantity, unit_price FROM public.order_items",
      )
    ).rows;
    await client.query("COMMIT");

    // 2. Insert into targetOrgId under forced RLS by setting app.tenant_id = targetOrgId
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [
      targetOrgId,
    ]);

    for (const c of customers) {
      await client.query(
        `INSERT INTO public.customers (org_id, customer_id, name, email, city)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (org_id, customer_id) DO NOTHING`,
        [targetOrgId, c.customer_id, c.name, c.email, c.city],
      );
    }
    for (const cat of categories) {
      await client.query(
        `INSERT INTO public.categories (org_id, category_id, name, tax_rate)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (org_id, category_id) DO NOTHING`,
        [targetOrgId, cat.category_id, cat.name, cat.tax_rate],
      );
    }
    for (const p of products) {
      await client.query(
        `INSERT INTO public.products (org_id, product_id, category_id, sku, name, unit_price)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (org_id, product_id) DO NOTHING`,
        [targetOrgId, p.product_id, p.category_id, p.sku, p.name, p.unit_price],
      );
    }
    for (const o of orders) {
      await client.query(
        `INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (org_id, order_id) DO NOTHING`,
        [targetOrgId, o.order_id, o.customer_id, o.order_date, o.status],
      );
    }
    for (const oi of orderItems) {
      await client.query(
        `INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
        [
          targetOrgId,
          oi.order_id,
          oi.line_no,
          oi.product_id,
          oi.quantity,
          oi.unit_price,
        ],
      );
    }

    await client.query("COMMIT");
    console.log(
      `Seeded ${customers.length} customers, ${products.length} products, ${orders.length} orders, ${orderItems.length} order items into company "${targetOrgId}".`,
    );
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
