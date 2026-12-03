/**
 * Apply numbered SQL migrations in db/migrations/ across EVERY configured tenant database
 * (shared DATABASE_URL and any dedicated enterprise ENTERPRISE_DATABASE_URL).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

function loadEnvMap() {
  const vars = { ...process.env };
  const devVarsPath = path.join(rootDir, ".dev.vars");
  if (fs.existsSync(devVarsPath)) {
    for (const line of fs.readFileSync(devVarsPath, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const idx = trimmed.indexOf("=");
      if (idx > 0) {
        const key = trimmed.slice(0, idx).trim();
        if (!vars[key]) vars[key] = trimmed.slice(idx + 1).trim();
      }
    }
  }
  return vars;
}

async function migrateTarget(name, connectionString, files, migrationsDir) {
  console.log(`\n=== Migrating ${name} ===`);
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    const appliedRes = await client.query(
      "SELECT filename FROM public.schema_migrations",
    );
    const applied = new Set(appliedRes.rows.map((r) => r.filename));

    for (const file of files) {
      if (applied.has(file)) {
        console.log(`  skip  ${file}`);
        continue;
      }
      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO public.schema_migrations (filename) VALUES ($1)",
          [file],
        );
        await client.query("COMMIT");
        console.log(`  apply ${file} OK`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
  } finally {
    await client.end();
  }
}

async function main() {
  const envMap = loadEnvMap();
  const targets = [];
  if (envMap.DATABASE_URL) {
    targets.push({ name: "shared (DATABASE_URL)", url: envMap.DATABASE_URL });
  }
  if (envMap.ENTERPRISE_DATABASE_URL) {
    targets.push({
      name: "enterprise (ENTERPRISE_DATABASE_URL)",
      url: envMap.ENTERPRISE_DATABASE_URL,
    });
  }
  if (targets.length === 0) {
    throw new Error("No DATABASE_URL or ENTERPRISE_DATABASE_URL configured.");
  }

  const migrationsDir = path.join(rootDir, "db", "migrations");
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const target of targets) {
    await migrateTarget(target.name, target.url, files, migrationsDir);
  }
  console.log("\nAll tenant databases up to date.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
