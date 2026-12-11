https://learn-mcp-step-01.mutahirhps.workers.dev/mcp

# Step 01: Hello World — Notes

## Live MCP Server
- **MCP Endpoint:** `https://learn-mcp-step-01.mutahirhps.workers.dev/mcp`
- **Worker Name:** `learn-mcp-step-01`
- **Tools:**
  - `greet` — returns a friendly Stockroom greeting for a given `name`.
  - `get_time` — returns the current time in a requested IANA `timezone` (defaults to `UTC`), returning a recoverable error for invalid timezones.

## Architecture
- Served over **Streamable HTTP** at `/mcp` using Cloudflare's stateless `createMcpHandler` (`agents/mcp/server`) and MCP SDK v2 (`@modelcontextprotocol/server`).
- `createMcpHandler` is created once at module scope, passing a `createServer` factory that builds a fresh `McpServer` per request so zero request state is kept in module memory.

## How to Run, Test, and Deploy

```bash
cd step-01-hello-world
npm install

# Type-check (generates worker-configuration.d.ts via Wrangler + TypeScript 7 tsc)
npm run typecheck

# Run tests in the Workers runtime (includes 20 concurrent greet calls)
npm test

# Run locally at http://localhost:8787/mcp
npm run dev

# Inspect locally with MCP Inspector
npx @modelcontextprotocol/inspector

# Deploy to Cloudflare Workers
npm run deploy
```

## Concurrency Proof
`test/mcp.test.ts` fires 20 concurrent `tools/call` requests to `greet` with distinct names (`Rep-1` through `Rep-20`) and verifies every response returns its own exact name. If `McpServer` were instantiated once at module scope instead of inside the factory, concurrent requests would collide on shared transport/request state and fail or leak data between callers.

## Reflection
- **What I learned:** How Cloudflare Workers serves a stateless remote MCP server over Streamable HTTP at `/mcp` using `createMcpHandler` and MCP SDK v2.
- **What was hard and how I got past it:** Getting TypeScript 7 (`noEmit`) and `wrangler types` aligned with MCP SDK v2 imports; checking the exact peer dependency version in `agents` resolved it cleanly.
- **What I will learn next on my own:** Designing clean, Zod-validated tools backed by Cloudflare Workers KV in Step 02.
