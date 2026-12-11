https://learn-mcp-step-02.mutahirhps.workers.dev/mcp

# Step 02: Designing Good Tools — Notes

## Live MCP Server
- **MCP Endpoint:** `https://learn-mcp-step-02.mutahirhps.workers.dev/mcp`
- **Worker Name:** `learn-mcp-step-02`
- **Storage:** Cloudflare Workers KV namespace `NOTES` (`dd3de08b3c1b43e5860ac5c8ba73113a`)
- **Tools:**
  - `list_notes` (`readOnlyHint: true`) — browse/filter Stockroom account notes by `accountName`, `category`, and `limit`.
  - `get_note` (`readOnlyHint: true`) — fetch one note by exact `id` (returns recoverable `isError: true` pointing to `list_notes` if missing).
  - `create_note` (`readOnlyHint: false`, `destructiveHint: false`) — save a new account note with tight Zod validation and `category` enum (`call`, `followup`, `pricing`, `issue`, `general`).
  - `delete_note` (`readOnlyHint: false`, `destructiveHint: true`) — permanently delete a note by `id`.

## Why Workers KV Instead of Memory
Cloudflare Workers are stateless and may spin up multiple isolates across regions. Any note stored in a module-level `Map` or array would vanish on cold starts or be invisible to the next request hitting another isolate. Storing notes in Workers KV keeps them shared across all Worker copies.

## Bad vs. Good Tool Design
- Deliberately bad tool example: [`src/bad-tool-example.ts`](src/bad-tool-example.ts) (not registered on the live server)
- Comparison write-up: [`TOOL_COMPARISON.md`](TOOL_COMPARISON.md)

## How to Run, Test, and Deploy

```bash
cd step-02-tool-design
npm install
npm run typecheck
npm test
npm run dev
npm run deploy
```

## Five Test Prompts for Claude & ChatGPT
1. `Log a pricing note for Karachi Foods: Ali called and wants the updated Q4 wholesale price list by Friday.` (should call `create_note` with `category: "pricing"`)
2. `Show me all our pricing notes for Karachi Foods.` (should call `list_notes` with `accountName` + `category`)
3. `Get the full details of that Karachi Foods note.` (should call `get_note` with the exact note ID)
4. `Try to fetch note note_99999999 and tell me what happened.` (should call `get_note`, receive a recoverable error, and explain / fall back to `list_notes`)
5. `Delete that test Karachi Foods note now.` (should ask for confirmation because of `destructiveHint: true`, then call `delete_note`)

## Reflection
- **What I learned:** Tool descriptions, annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`), and structured Zod 4 schemas directly determine whether Claude and ChatGPT choose the right tool.
- **What was hard and how I got past it:** Avoiding Worker in-memory state between requests; moving notes into Workers KV made the server truly stateless and reliable across requests.
- **What I will learn next on my own:** Exposing read-only context through MCP Resources and reusable workflows through MCP Prompts in Step 03.
