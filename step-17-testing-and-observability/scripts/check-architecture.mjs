/**
 * Cross-platform Architecture Boundary Check (mirrors scripts/check-architecture.sh).
 * Enforces all 5 rules in ARCHITECTURE.md and fails loudly if any folder is missing.
 */
import fs from "node:fs";
import path from "node:path";

for (const dir of ["src", "widgets"]) {
  if (!fs.existsSync(path.resolve(dir))) {
    console.error(`FAIL [MISSING-DIR]: Required folder '${dir}' does not exist.`);
    process.exit(1);
  }
}

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const rules = [
  {
    id: "RULE-DB-DRIVER",
    dir: "src",
    pattern: /from ['"](pg|@neondatabase\/serverless)['"]|set_config\('app\.current_org_id'/,
    allow: /^src[\/\\]db\.ts$/,
  },
  {
    id: "RULE-TENANT-KEYS",
    dir: "src",
    pattern: /`org:\$\{/,
    allow: /^src[\/\\]tenant\.ts$/,
  },
  {
    id: "RULE-NO-TENANT-INPUT",
    dir: "src",
    pattern: /(orgId|org_id|userId|user_id)\s*:\s*z\./,
    allow: null,
  },
  {
    id: "RULE-WIDGET-SANDBOX",
    dir: "widgets",
    pattern: /from ['"](\.\.\/src\/|pg|@neondatabase\/serverless|cloudflare:workers)|dangerouslySetInnerHTML/,
    allow: null,
  },
  {
    id: "RULE-SECRETS",
    dir: "src",
    pattern: /\b(BETTER_AUTH_SECRET|CONFIRMATION_SECRET|DATABASE_URL|CONNECTOR_DATABASE_URL|ENTERPRISE_DATABASE_URL)\b/,
    allow: /^src[\/\\](auth|db|security)\.ts$/,
  },
];

let failures = 0;

for (const rule of rules) {
  for (const file of walkFiles(rule.dir)) {
    const rel = file.replace(/\\/g, "/");
    if (rule.allow && rule.allow.test(rel)) continue;
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (rule.pattern.test(line)) {
        console.error(`FAIL [${rule.id}] ${rel}:${idx + 1} -> ${line.trim()}`);
        failures++;
      }
    });
  }
}

if (failures > 0) {
  console.error(`Architecture check FAILED with ${failures} violation(s).`);
  process.exit(1);
}

console.log("Architecture check PASSED (all 5 boundaries intact).");
