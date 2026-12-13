import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const errors = [];

// 1. No direct `pg` imports outside src/db.ts
const srcDir = path.join(rootDir, "src");
for (const file of fs.readdirSync(srcDir)) {
  if (!file.endsWith(".ts")) continue;
  const content = fs.readFileSync(path.join(srcDir, file), "utf8");
  if (file !== "db.ts" && /from\s+["']pg["']/.test(content)) {
    errors.push(`Forbidden direct pg import in src/${file} — all DB access must go through forTenant() in src/db.ts`);
  }
  if (/McpAgent/.test(content)) {
    errors.push(`Deprecated McpAgent referenced in src/${file}`);
  }
  if (/@modelcontextprotocol\/sdk/.test(content)) {
    errors.push(`Deprecated v1 @modelcontextprotocol/sdk referenced in src/${file}`);
  }
}

// 2. Migration enforces ENABLE + FORCE ROW LEVEL SECURITY on all tables
const migSql = fs.readFileSync(
  path.join(rootDir, "db", "migrations", "0001_stockroom_inventory.sql"),
  "utf8",
);
if (!migSql.includes("ENABLE ROW LEVEL SECURITY") || !migSql.includes("FORCE ROW LEVEL SECURITY")) {
  errors.push("0001_stockroom_inventory.sql must enable and force Row-Level Security on every table");
}
if (!migSql.includes("current_setting(''app.tenant_id'', true)")) {
  errors.push("RLS policies must bind to current_setting('app.tenant_id', true)");
}

// 3. No unused Cloudflare bindings (no AI, Queues, Workflows in this lean capstone)
const wrangler = fs.readFileSync(path.join(rootDir, "wrangler.jsonc"), "utf8");
for (const forbidden of ['"queues"', '"workflows"', '"ai"']) {
  if (wrangler.includes(forbidden)) {
    errors.push(`Unused binding ${forbidden} found in wrangler.jsonc — capstone must only keep chosen extras`);
  }
}

if (errors.length > 0) {
  console.error("Architecture check FAILED:");
  for (const e of errors) console.error(" -", e);
  process.exit(1);
}

console.log("Architecture check PASSED: tenant boundary, RLS, SDK v2, and lean bindings verified.");
