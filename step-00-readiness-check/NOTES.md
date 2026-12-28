# Step 00: Readiness Check Notes

## Setup & Tool Versions

- **Fork:** `https://github.com/mutahirshah11/learn-mcp.git` (`main`)
- **Node.js:** `v24.13.0`
- **npm:** `11.14.1`
- **Git:** `2.53.0.windows.2`
- **Wrangler:** `4.169.0`
- **Bundled MCP skills verified (`.claude/skills/`):**
  - `build-mcp-server`: Helps choose a deployment model and design MCP servers and tools.
  - `build-mcp-app`: Builds interactive MCP Apps UI widgets (forms, pickers, dashboards) that render in chat.
  - `build-mcpb`: Packages a local MCP server as an installable bundle.

## Readiness Checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Yes | None needed (already comfortable with fork, clone, diff, commit, tag, push) |
| 2. The terminal | Yes | None needed (verified tool versions and session env var behavior) |
| 3. Reading TypeScript | Yes | None needed (comfortable with `async`/`await`, Zod `safeParse`, and `fetch` error handling) |
| 4. HTTP, JSON and APIs | Yes | None needed (comfortable with HTTP methods, headers, status codes, JSON, and `Authorization: Bearer`) |
| 5. SQL basics | Yes | None needed (comfortable with `SELECT`, `JOIN`, `WHERE`, `GROUP BY`, primary/foreign keys) |
| 6. Keeping secrets safe | Yes | None needed (verified `.gitignore` ignores `.dev.vars`; local `.dev.vars`, prod `wrangler secret put`, rotate immediately if leaked) |
| 7. Working with Claude in a Claude project | Yes | None needed (human-in-the-loop workflow: review plans/diffs, AI never commits/pushes, skills verified) |

## Reflection
- **What I learned:** How the human-in-the-loop Panaversity AI Method keeps secrets out of Git, scopes agent permissions, and uses Anthropic's MCP skills intentionally before writing any server code.
- **What was hard and how I got past it:** Verifying how Windows PowerShell handles session environment variables and `.gitignore` rules for `.dev.vars` before touching real credentials; testing each of the seven readiness checks gave me a clean baseline.
- **What I will learn next on my own:** Deploying my first stateless remote MCP server on Cloudflare Workers using Streamable HTTP in Step 01.
