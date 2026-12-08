# Step 17 Eval Results & Tool-Set Overlap Review

## Automated Eval Run
Run `npm run evals` with either `OPENAI_API_KEY` (OpenAI Responses API) or `ANTHROPIC_API_KEY` (Claude API) and `STAGING_BEARER_TOKEN` in `.dev.vars` to populate live automated pass/fail scores.

| Mode | Provider | Prompts | Pass Rate | Notes |
| --- | --- | --- | --- | --- |
| Choice-only (`tools/list`) | Pending live API key | 30 | — | Run `npm run evals` with `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` |
| Read-only live MCP connector | Pending live API key | 14 | — | Skips write tools automatically |
| Manual pass (Claude + ChatGPT) | Pending screenshots | 30 | — | Record per-client pass/fail during live testing |

## Whole-Tool-Set Overlap Review
1. **`start_sales_report` vs `generate_sales_report`**: Both start the sales report Workflow; `generate_sales_report` is the MCP Task + `TaskStatus` widget entry point while `start_sales_report` is kept for Step 13 backward compatibility. Descriptions clearly distinguish them ("standard MCP Task" vs "direct Workflow run").
2. **`get_sales_summary` vs `answer_business_question`**: `get_sales_summary` renders the interactive `SalesChart` widget (month/product/customer rollups); `answer_business_question` runs 10 fixed analytical SQL queries (e.g. `best_customers`, `top_products`, `monthly_revenue`). Tool descriptions explicitly steer chart/trend asks to `get_sales_summary`.
3. **`create_order` vs `open_order_form` vs `add_to_draft`**: `open_order_form` renders the interactive form widget; `add_to_draft` builds a multi-turn draft in `UserState` DO; `create_order` commits an order directly when customer + SKUs are already specified.
