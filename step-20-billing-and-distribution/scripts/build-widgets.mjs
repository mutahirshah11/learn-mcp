import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const WIDGET_CSS = `
:root {
  --bg: #ffffff;
  --fg: #111827;
  --muted: #6b7280;
  --border: #e5e7eb;
  --accent: #2563eb;
  --surface: #f9fafb;
  color-scheme: light;
}
:root.dark {
  --bg: #111827;
  --fg: #f9fafb;
  --muted: #9ca3af;
  --border: #374151;
  --accent: #60a5fa;
  --surface: #1f2937;
  color-scheme: dark;
}
* { box-sizing: border-box; }
body { margin: 0; font: 14px/1.45 system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--fg); }
.wrap { padding: 14px; }
.header { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
h2 { margin: 0; font-size: 16px; }
.sub { margin: 2px 0 0; font-size: 12px; color: var(--muted); }
input, select { padding: 6px 10px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--fg); font-size: 13px; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid var(--border); }
th { font-size: 12px; color: var(--muted); font-weight: 600; }
.num { text-align: right; font-variant-numeric: tabular-nums; }
.mono { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px; }
.pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; background: var(--surface); border: 1px solid var(--border); }
.pill-shipped { color: #16a34a; border-color: #16a34a55; }
.pill-pending { color: #d97706; border-color: #d9770655; }
.pill-confirmed { color: #2563eb; border-color: #2563eb55; }
.pill-cancelled { color: #dc2626; border-color: #dc262655; }
button { padding: 7px 12px; border-radius: 6px; border: 0; background: var(--accent); color: #fff; font-weight: 600; font-size: 13px; cursor: pointer; }
button.secondary { background: var(--surface); color: var(--fg); border: 1px solid var(--border); }
button.active { background: var(--accent); color: #fff; }
button:disabled { opacity: 0.55; cursor: not-allowed; }
.btn-group { display: flex; gap: 6px; }
.bars { display: flex; flex-direction: column; gap: 8px; }
.bar-row { display: grid; grid-template-columns: 130px 1fr 80px; align-items: center; gap: 10px; font-size: 13px; }
.bar-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bar-track { height: 14px; background: var(--surface); border-radius: 7px; overflow: hidden; border: 1px solid var(--border); }
.bar-fill { height: 100%; background: var(--accent); border-radius: 7px; }
.bar-val { text-align: right; font-variant-numeric: tabular-nums; }
.form { display: flex; flex-direction: column; gap: 10px; max-width: 420px; }
.form label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; font-weight: 600; }
.estimate { font-size: 13px; padding: 8px 10px; background: var(--surface); border-radius: 6px; border: 1px solid var(--border); }
.footer { margin-top: 10px; display: flex; justify-content: flex-end; }
.empty { color: var(--muted); font-size: 13px; }
.error { color: #dc2626; font-size: 13px; margin-top: 4px; }
.ok { color: #16a34a; font-size: 13px; font-weight: 600; margin-top: 4px; }
.kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
.kpi-card { padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); }
.kpi-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); font-weight: 600; }
.kpi-value { font-size: 18px; font-weight: 700; margin-top: 4px; font-variant-numeric: tabular-nums; }
`;

function wrapHtml(title, jsCode) {
  const safeJs = jsCode.replaceAll("</script>", "<\\/script>");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<style>${WIDGET_CSS}</style>
</head>
<body>
<div id="root"></div>
<script type="module">${safeJs}</script>
</body>
</html>`;
}

async function bundleWidget(entryFile, title) {
  const res = await build({
    entryPoints: [path.join(rootDir, "widgets", entryFile)],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    minify: true,
  });
  const js = res.outputFiles[0].text;
  return wrapHtml(title, js);
}

async function main() {
  const ordersHtml = await bundleWidget("OrdersTable.tsx", "Stockroom Orders");
  const chartHtml = await bundleWidget("SalesChart.tsx", "Stockroom Sales Chart");
  const formHtml = await bundleWidget("OrderForm.tsx", "Stockroom Order Form");
  const taskStatusHtml = await bundleWidget("TaskStatus.tsx", "Stockroom Task Status");
  const kpiDashboardHtml = await bundleWidget("KpiDashboard.tsx", "Stockroom Sales KPI Dashboard");
  const planUsageHtml = await bundleWidget("PlanUsage.tsx", "Stockroom Plan & Usage");
  const sharedSkillMd = fs.readFileSync(
    path.join(rootDir, "skills", "monthly-sales-review", "SKILL.md"),
    "utf8",
  );

  const out = [
    "// Auto-generated by scripts/build-widgets.mjs — do not edit by hand.",
    `export const ORDERS_TABLE_HTML = ${JSON.stringify(ordersHtml)};`,
    `export const SALES_CHART_HTML = ${JSON.stringify(chartHtml)};`,
    `export const ORDER_FORM_HTML = ${JSON.stringify(formHtml)};`,
    `export const TASK_STATUS_HTML = ${JSON.stringify(taskStatusHtml)};`,
    `export const KPI_DASHBOARD_HTML = ${JSON.stringify(kpiDashboardHtml)};`,
    `export const PLAN_USAGE_HTML = ${JSON.stringify(planUsageHtml)};`,
    `export const MONTHLY_SALES_REVIEW_SKILL_MD = ${JSON.stringify(sharedSkillMd)};`,
    "",
  ].join("\n");

  fs.writeFileSync(path.join(rootDir, "src", "generated-widgets.ts"), out, "utf8");
  console.log(
    `Built 6 self-contained React MCP App widgets: orders=${ordersHtml.length}B, chart=${chartHtml.length}B, form=${formHtml.length}B, taskStatus=${taskStatusHtml.length}B, kpiDashboard=${kpiDashboardHtml.length}B, planUsage=${planUsageHtml.length}B`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
