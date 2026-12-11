https://learn-mcp-step-03.mutahirhps.workers.dev/mcp

# Step 03: Resources and Prompts — Notes

## Live MCP Server
- **MCP Endpoint:** `https://learn-mcp-step-03.mutahirhps.workers.dev/mcp`
- **Worker Name:** `learn-mcp-step-03`
- **Storage:** Cloudflare Workers KV namespace `NOTES_STEP_03` (`e78b4b363b0d43fea50be548c0e72a1a`), bound as `NOTES`

## The Three MCP Primitives in This Server

| Feature | Primitive | Who Controls It | Why It Belongs Here |
| --- | --- | --- | --- |
| `list_notes` | Tool | Model | Model filters by `accountName`, `category`, or `limit` on demand during a conversation. |
| `get_note` | Tool | Model | Model fetches a specific note programmatically when answering a question. |
| `create_note` | Tool | Model | Has side effects (writes to KV and triggers `resourcesChanged`). Must be a tool. |
| `delete_note` | Tool | Model | Destructive side effect (`destructiveHint: true`). Must be a tool. |
| `note://{id}` | Resource / Resource Template | Host app / User | Read-only reference context with a stable URI that a rep can intentionally attach to a chat without waiting for the model to call a tool. |
| `summarize_notes` | Prompt | User | A repeatable manager workflow triggered on demand with an optional `tag` argument. |

**What should move later:** `summarize_notes` works well here to demonstrate MCP Prompts, but in production (Step 10) repeatable company workflows like weekly sales summaries are better shipped as **Skills over MCP (`skill://`)** rather than Prompts.

## Why List-Changed Notifications Only Reach Same-Handler Subscribers
When `create_note` or `delete_note` runs, it calls `mcpHandler.notify.resourcesChanged()`. Because Cloudflare Workers are stateless and can run many isolates across regions, that in-memory notification only reaches clients holding an open `subscriptions/listen` stream on the **same Worker isolate**. That is fine for Step 03 because clients also re-fetch `resources/list` on demand, and cross-isolate fan-out arrives later with Durable Objects and Events (Steps 11 and 15).

## Why MCP Prompts Are Rarely Used Today vs. Skills over MCP (Step 10)
- **Who picks it:** Prompts are **user-picked** (from a slash menu or picker); the user has to know the prompt exists and invoke it manually. **Skills** can be loaded automatically by the **model** when the user's intent matches, or invoked explicitly.
- **When it loads:** A prompt injects a static message template once at the start of a turn. A skill (`skill://` resource) loads rich, versioned instructions and company playbooks dynamically when needed, without cluttering the initial context.
- **Cross-client support:** Prompt UI support varies widely across hosts (some clients hide or omit prompts), whereas Skills over MCP build on resources/tools and work consistently as portable company know-how.

## How to Run, Test, and Deploy

```bash
cd step-03-resources-and-prompts
npm install
npm run typecheck
npm test
npm run dev
npm run deploy
```

## Testing in Claude, ChatGPT, and MCP Inspector
- **Claude (`claude.ai` / Claude Desktop):** Connect `https://learn-mcp-step-03.mutahirhps.workers.dev/mcp`. Create a note via chat, then use the `+` / attachment picker to attach a `note://<id>` resource and pick the `summarize_notes` prompt (optionally with `tag: pricing`).
- **ChatGPT (custom MCP server):** Connect the same `/mcp` URL (Auth: None). ChatGPT currently focuses primarily on MCP tools (resources/prompts UI support is still rolling out); verify `create_note` / `list_notes` in ChatGPT and use the MCP Inspector below to verify `resources/list`, `resources/read`, and `prompts/get`.
- **MCP Inspector:** Run `npx @modelcontextprotocol/inspector`, connect over Streamable HTTP to `https://learn-mcp-step-03.mutahirhps.workers.dev/mcp`, and inspect the **Tools**, **Resources**, and **Prompts** tabs.

## Reflection
- **What I learned:** When to expose data as an MCP Resource (passive context) versus a Tool (active action), and how MCP Prompts package repeatable business workflows.
- **What was hard and how I got past it:** Verifying how Claude and ChatGPT surface resources and prompts differently; testing both clients side by side clarified the UX differences.
- **What I will learn next on my own:** Securing `/mcp` with OAuth 2.1, Better Auth, D1, and company roles in Step 04.
