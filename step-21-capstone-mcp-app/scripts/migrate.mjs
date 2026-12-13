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

const migrationsDir = path.join(rootDir, "db", "migrations");
const files = fs
  .readdirSync(migrationsDir)
  .filter((f) => f.endsWith(".sql"))
  .sort();

const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } });
await client.connect();
try {
  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
    await client.query(sql);
    console.log(`Applied migration: ${file}`);
  }
} finally {
  await client.end();
}
