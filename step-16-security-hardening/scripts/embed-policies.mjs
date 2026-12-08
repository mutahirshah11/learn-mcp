/**
 * Embed sample sales policies (policies/sample-policies.json) and load them into Neon
 * under Forced RLS (`set_config('app.tenant_id', $1, true)`).
 * Uses deterministic 1,024-dim embedder when USE_TEST_EMBEDDER=true (default locally).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const DIMS = 1024;

function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const devVars = path.join(rootDir, ".dev.vars");
  if (fs.existsSync(devVars)) {
    for (const line of fs.readFileSync(devVars, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.startsWith("DATABASE_URL=")) {
        return trimmed.slice("DATABASE_URL=".length).trim();
      }
    }
  }
  throw new Error("DATABASE_URL is not set.");
}

function fnv1a(str) {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function deterministicEmbed(text) {
  const vec = new Float64Array(DIMS);
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9%\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (const token of normalized.split(" ").filter((t) => t.length >= 2)) {
    vec[fnv1a(`w:${token}`) % DIMS] += 2.0;
    if (token.length >= 5) vec[fnv1a(`s:${token.slice(0, 5)}`) % DIMS] += 1.5;
    for (let i = 0; i <= token.length - 3; i++) {
      vec[fnv1a(`g:${token.slice(i, i + 3)}`) % DIMS] += 0.5;
    }
  }
  let norm = 0;
  for (let i = 0; i < DIMS; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  return `[${Array.from(vec, (v) => Number((v / norm).toFixed(6))).join(",")}]`;
}

async function main() {
  const policies = JSON.parse(
    fs.readFileSync(path.join(rootDir, "policies", "sample-policies.json"), "utf8"),
  );
  const targetOrgArg = process.argv[2]?.trim();
  const entries = targetOrgArg
    ? [[targetOrgArg, policies.org_demo]]
    : Object.entries(policies);

  const client = new pg.Client({ connectionString: loadDatabaseUrl() });
  await client.connect();
  try {
    for (const [orgId, docs] of entries) {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      let totalPassages = 0;
      for (const doc of docs) {
        await client.query(
          `INSERT INTO public.policy_documents (org_id, document_id, title, updated_at)
           VALUES ($1, $2, $3, now())
           ON CONFLICT (org_id, document_id) DO UPDATE SET title = EXCLUDED.title, updated_at = now()`,
          [orgId, doc.documentId, doc.title],
        );
        await client.query(
          `DELETE FROM public.policy_passages WHERE org_id = $1 AND document_id = $2`,
          [orgId, doc.documentId],
        );
        for (let i = 0; i < doc.rules.length; i++) {
          const line = i + 1;
          const content = doc.rules[i];
          await client.query(
            `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
             VALUES ($1, $2, $3, $4, $5::vector)`,
            [orgId, doc.documentId, line, content, deterministicEmbed(content)],
          );
          totalPassages++;
        }
      }
      await client.query("COMMIT");
      console.log(`Embedded ${totalPassages} passages for company "${orgId}".`);
    }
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
