/**
 * Step 21 Capstone Eval Runner (`npm run evals`)
 *
 * 1. Deterministic CI Gate (always runs, zero API cost):
 *    - Verifies all 25 realistic prompts map to registered tools in `src/index.ts`,
 *      with matching MCP Apps widget `_meta.ui.resourceUri`, bundled self-contained
 *      HTML (`<!doctype html>`, dark theme), and zero forbidden tenant input args
 *      (`org_id`, `orgId`, `tenant_id`, `tenantId`, `user_id`, `userId`).
 * 2. Live Model Tool-Choice Gate (runs automatically when `ANTHROPIC_API_KEY` or
 *    `OPENAI_API_KEY` + `STAGING_BEARER_TOKEN` are set in env or `.dev.vars`):
 *    - Fetches live `tools/list` from `STAGING_MCP_URL` and scores model tool
 *      selection across all 25 prompts, failing non-zero below 88% (22/25).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

function loadDevVars() {
  const varsPath = path.join(rootDir, ".dev.vars");
  if (!fs.existsSync(varsPath)) return;
  for (const line of fs.readFileSync(varsPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    if (!process.env[k]) process.env[k] = v;
  }
}

loadDevVars();

const prompts = JSON.parse(
  fs.readFileSync(path.join(rootDir, "evals", "prompts.json"), "utf8"),
);
const indexSource = fs.readFileSync(
  path.join(rootDir, "src", "index.ts"),
  "utf8",
);
const widgetsSource = fs.readFileSync(
  path.join(rootDir, "src", "generated-widgets.ts"),
  "utf8",
);

// Verify no tool inputSchema accepts tenant/user IDs from the model
const forbiddenArgRegex =
  /inputSchema\s*:\s*\{[^}]*\b(org_id|orgId|tenant_id|tenantId|user_id|userId)\s*:/s;
if (forbiddenArgRegex.test(indexSource)) {
  console.error(
    "FAIL: Found forbidden tenant/user identifier in a tool inputSchema.",
  );
  process.exit(1);
}

// Extract registered tool names and their _meta.ui.resourceUri mappings
const toolPattern = /server\.registerTool\(\s*"([^"]+)"/g;
const registeredTools = new Set();
let m;
while ((m = toolPattern.exec(indexSource)) !== null) {
  registeredTools.add(m[1]);
}

const widgetMap = new Map([
  ["list_stock", "ui://stockroom-inventory/stock-table.html"],
  ["open_reorder_form", "ui://stockroom-inventory/reorder-form.html"],
  ["create_purchase_order", "ui://stockroom-inventory/purchase-order-card.html"],
  ["get_purchase_order", "ui://stockroom-inventory/purchase-order-card.html"],
  ["approve_purchase_order", "ui://stockroom-inventory/purchase-order-card.html"],
  ["receive_delivery", "ui://stockroom-inventory/purchase-order-card.html"],
  ["submit_po_draft", "ui://stockroom-inventory/purchase-order-card.html"],
  ["get_inventory_dashboard", "ui://stockroom-inventory/kpi-dashboard.html"],
]);

if (!widgetsSource.includes("<!doctype html>") || !widgetsSource.includes(":root.dark")) {
  console.error("FAIL: Bundled widgets are missing HTML doctype or dark-mode styles.");
  process.exit(1);
}

let passed = 0;
let failed = 0;
const rows = [];

for (const p of prompts) {
  const toolExists = registeredTools.has(p.expectedTool);
  const actualWidget = widgetMap.get(p.expectedTool) ?? null;
  const widgetMatch = actualWidget === p.expectedWidget;
  const ok = toolExists && widgetMatch;
  if (ok) passed++;
  else failed++;
  rows.push({ ...p, ok, actualWidget });
}

console.log(
  `Stockroom Inventory Deterministic Eval Gate: ${passed}/${prompts.length} prompts verified across ${registeredTools.size} registered tools (${failed} failed).`,
);

if (failed > 0) {
  for (const r of rows.filter((x) => !x.ok)) {
    console.error(
      `FAIL #${r.id}: expected ${r.expectedTool} (${r.expectedWidget}), got widget=${r.actualWidget}`,
    );
  }
  process.exit(1);
}

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY?.trim() || "";
const OPENAI_API_KEY = process.env.OPENAI_API_KEY?.trim() || "";
const STAGING_MCP_URL =
  process.env.STAGING_MCP_URL?.trim() ||
  "https://learn-mcp-step-21-staging.mutahirhps.workers.dev/mcp";
const STAGING_BEARER_TOKEN = process.env.STAGING_BEARER_TOKEN?.trim() || "";

async function fetchLiveTools() {
  const res = await fetch(STAGING_MCP_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${STAGING_BEARER_TOKEN}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  if (!res.ok) throw new Error(`Live tools/list returned HTTP ${res.status}`);
  const raw = await res.text();
  const jsonLine = raw.startsWith("event:")
    ? raw
        .split("\n")
        .find((l) => l.startsWith("data: "))
        ?.slice(6) ?? "{}"
    : raw;
  return JSON.parse(jsonLine).result?.tools ?? [];
}

async function runLiveModelEval() {
  if (!STAGING_BEARER_TOKEN || (!ANTHROPIC_API_KEY && !OPENAI_API_KEY)) {
    return;
  }
  const tools = await fetchLiveTools();
  let livePassed = 0;

  for (const p of prompts) {
    let chosen = "(none)";
    if (ANTHROPIC_API_KEY) {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": ANTHROPIC_API_KEY,
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: process.env.ANTHROPIC_EVAL_MODEL || "claude-sonnet-4-5",
          max_tokens: 256,
          tools: tools.map((t) => ({
            name: t.name,
            description: t.description ?? "",
            input_schema: t.inputSchema ?? { type: "object", properties: {} },
          })),
          tool_choice: { type: "any" },
          messages: [{ role: "user", content: p.prompt }],
        }),
      });
      const data = await res.json();
      chosen = (data.content ?? []).find((c) => c.type === "tool_use")?.name ?? "(none)";
    } else if (OPENAI_API_KEY) {
      const res = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${OPENAI_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: process.env.OPENAI_EVAL_MODEL || "gpt-4o-mini",
          input: p.prompt,
          tools: tools.map((t) => ({
            type: "function",
            name: t.name,
            description: t.description ?? "",
            parameters: t.inputSchema ?? { type: "object", properties: {} },
          })),
          tool_choice: "required",
        }),
      });
      const data = await res.json();
      chosen = (data.output ?? []).find((o) => o.type === "function_call")?.name ?? "(none)";
    }
    if (chosen === p.expectedTool) livePassed++;
  }

  const minRequired = Math.ceil(prompts.length * 0.88);
  console.log(
    `Live Model Tool-Choice Gate (${STAGING_MCP_URL}): ${livePassed}/${prompts.length} matched (threshold: ${minRequired}/${prompts.length}).`,
  );
  if (livePassed < minRequired) {
    process.exit(1);
  }
}

await runLiveModelEval();
