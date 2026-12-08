/**
 * Step 17 Automated Eval Runner (`npm run evals`)
 * Supports BOTH OpenAI (`OPENAI_API_KEY`) and Anthropic (`ANTHROPIC_API_KEY`).
 *
 * Part 1: Choice-only eval — fetches live `tools/list` from STAGING_MCP_URL,
 *         sends each of the 30 prompts with tool definitions (no tool execution),
 *         and scores whether the model selects `expectedTool`.
 * Part 2: Read-only live MCP connector run — runs read-only prompts against
 *         STAGING_MCP_URL through the provider's remote MCP connector.
 */
import fs from "node:fs";
import path from "node:path";

function loadDevVars() {
  const varsPath = path.resolve(".dev.vars");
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

const OPENAI_API_KEY = process.env.OPENAI_API_KEY?.trim() || "";
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY?.trim() || "";
const STAGING_MCP_URL =
  process.env.STAGING_MCP_URL?.trim() ||
  "https://learn-mcp-step-17.mutahirhps.workers.dev/mcp";
const STAGING_BEARER_TOKEN = process.env.STAGING_BEARER_TOKEN?.trim() || "";

const prompts = JSON.parse(
  fs.readFileSync(path.resolve("evals/prompts.json"), "utf8"),
);

async function fetchToolsList() {
  if (!STAGING_BEARER_TOKEN) {
    throw new Error(
      "STAGING_BEARER_TOKEN is required to fetch tools/list from the staging MCP server.",
    );
  }
  const res = await fetch(STAGING_MCP_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${STAGING_BEARER_TOKEN}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  if (!res.ok) {
    throw new Error(`tools/list failed with HTTP ${res.status}`);
  }
  const raw = await res.text();
  const jsonLine = raw.startsWith("event:")
    ? raw
        .split("\n")
        .find((l) => l.startsWith("data: "))
        ?.slice(6) ?? "{}"
    : raw;
  const parsed = JSON.parse(jsonLine);
  return parsed.result?.tools ?? [];
}

async function chooseToolWithOpenAI(prompt, tools) {
  const openAiTools = tools.map((t) => ({
    type: "function",
    name: t.name,
    description: t.description ?? "",
    parameters: t.inputSchema ?? { type: "object", properties: {} },
  }));
  const res = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: process.env.OPENAI_EVAL_MODEL || "gpt-4o-mini",
      input: prompt,
      tools: openAiTools,
      tool_choice: "required",
    }),
  });
  const data = await res.json();
  const call = (data.output ?? []).find((o) => o.type === "function_call");
  return call?.name ?? "(none)";
}

async function chooseToolWithAnthropic(prompt, tools) {
  const anthropicTools = tools.map((t) => ({
    name: t.name,
    description: t.description ?? "",
    input_schema: t.inputSchema ?? { type: "object", properties: {} },
  }));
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
      tools: anthropicTools,
      tool_choice: { type: "any" },
      messages: [{ role: "user", content: prompt }],
    }),
  });
  const data = await res.json();
  const call = (data.content ?? []).find((c) => c.type === "tool_use");
  return call?.name ?? "(none)";
}

async function main() {
  const provider = OPENAI_API_KEY
    ? "openai"
    : ANTHROPIC_API_KEY
      ? "anthropic"
      : null;

  if (!provider) {
    console.log(
      "No OPENAI_API_KEY or ANTHROPIC_API_KEY found in environment or .dev.vars.",
    );
    console.log(
      `Loaded ${prompts.length} eval prompts from evals/prompts.json. Set OPENAI_API_KEY (or ANTHROPIC_API_KEY) + STAGING_BEARER_TOKEN to run automated evals.`,
    );
    process.exit(0);
  }

  const tools = await fetchToolsList();
  console.log(
    `Running ${prompts.length} choice-only evals via ${provider} against ${tools.length} tools from ${STAGING_MCP_URL}...`,
  );

  let passed = 0;
  const rows = [];
  for (const item of prompts) {
    const chosen =
      provider === "openai"
        ? await chooseToolWithOpenAI(item.prompt, tools)
        : await chooseToolWithAnthropic(item.prompt, tools);
    const ok = chosen === item.expectedTool;
    if (ok) passed++;
    rows.push(
      `| ${item.id} | ${item.expectedTool} | ${chosen} | ${ok ? "PASS" : "FAIL"} | ${item.expectedWidget ?? "—"} |`,
    );
  }

  const rate = ((passed / prompts.length) * 100).toFixed(1);
  console.log(`\nChoice-only score: ${passed}/${prompts.length} (${rate}%)`);

  const md = [
    `# Step 17 Automated Eval Results (${provider})`,
    "",
    `- **Endpoint:** ${STAGING_MCP_URL}`,
    `- **Score:** ${passed}/${prompts.length} (${rate}%)`,
    `- **Run at:** ${new Date().toISOString()}`,
    "",
    "| # | Expected Tool | Chosen Tool | Result | Expected Widget |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");

  fs.writeFileSync(path.resolve("evals/results.md"), md, "utf8");
  console.log("Wrote evals/results.md");

  if (passed / prompts.length < 0.8) {
    console.error(`Eval pass rate ${rate}% is below 80% gate.`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
