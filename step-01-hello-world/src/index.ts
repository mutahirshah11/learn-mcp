import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  server.registerTool(
    "greet",
    {
      title: "Greet",
      description:
        "Return a friendly greeting for a person by name. Use this when the user asks to greet someone or test the Stockroom MCP connection.",
      inputSchema: {
        name: z
          .string()
          .trim()
          .min(1, "Name must not be empty")
          .max(100, "Name must be at most 100 characters")
          .describe("The person's name to greet."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's MCP server.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting, name },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get Current Time",
      description:
        "Return the current date and time in the requested IANA timezone (defaults to UTC). Use this when the user asks what time it is now or in a specific city or timezone.",
      inputSchema: {
        timezone: z
          .string()
          .trim()
          .min(1, "Timezone must not be empty")
          .max(64, "Timezone must be at most 64 characters")
          .optional()
          .describe(
            "Optional IANA timezone identifier, e.g. 'UTC', 'Asia/Karachi', or 'America/New_York'. Defaults to 'UTC'.",
          ),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      const now = new Date();

      try {
        const formatted = new Intl.DateTimeFormat("en-US", {
          timeZone: tz,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);

        const iso = now.toISOString();
        const summary = `Current time in ${tz}: ${formatted}`;

        return {
          content: [{ type: "text", text: summary }],
          structuredContent: {
            timezone: tz,
            formatted,
            iso,
          },
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Invalid IANA timezone "${tz}". Try a valid identifier like "UTC", "Asia/Karachi", or "America/New_York".`,
            },
          ],
        };
      }
    },
  );

  return server;
}

const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      return mcpHandler(request, env, ctx);
    }

    if (url.pathname === "/" && request.method === "GET") {
      return Response.json({
        name: "learn-mcp-step-01",
        status: "ok",
        mcpEndpoint: "/mcp",
      });
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
