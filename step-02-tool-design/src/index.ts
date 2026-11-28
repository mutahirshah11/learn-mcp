import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
  NOTE_CATEGORIES,
  createNote,
  deleteNote,
  getNote,
  listNotes,
} from "./notes.js";

const noteIdSchema = z
  .string()
  .trim()
  .min(1, "Note ID is required")
  .max(64, "Note ID is too long")
  .regex(/^[a-zA-Z0-9_-]+$/, "Note ID may only contain letters, numbers, underscores, and hyphens")
  .describe("The unique note ID returned by create_note or list_notes (for example, 'note_a1b2c3d4').");

function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-02",
    version: "0.1.0",
  });

  server.registerTool(
    "list_notes",
    {
      title: "List Account Notes",
      description:
        "List saved Stockroom sales account notes, sorted newest first. Use this before get_note or delete_note when you do not yet know a note's ID, or when the user asks to browse or filter notes by account or category.",
      inputSchema: {
        accountName: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .optional()
          .describe("Optional case-insensitive substring filter on the customer account name (e.g. 'Karachi Foods')."),
        category: z
          .enum(NOTE_CATEGORIES)
          .optional()
          .describe("Optional category filter: 'call', 'followup', 'pricing', 'issue', or 'general'."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("Maximum number of notes to return (1 to 50, defaults to 20)."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ accountName, category, limit }) => {
      const notes = await listNotes(env.NOTES, { accountName, category, limit });
      const summary =
        notes.length === 0
          ? "No account notes found matching those filters."
          : `Found ${notes.length} account note(s): ${notes.map((n) => `${n.id} (${n.accountName}: ${n.title})`).join("; ")}.`;

      return {
        content: [{ type: "text", text: summary }],
        structuredContent: {
          count: notes.length,
          notes,
        },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get Account Note",
      description:
        "Retrieve the full details of a single Stockroom account note by its exact ID. Use this when you already have a note ID and need its complete body. If you do not know the ID, call list_notes first.",
      inputSchema: {
        id: noteIdSchema,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const note = await getNote(env.NOTES, id);
      if (!note) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Note "${id}" was not found. Call list_notes to see the current note IDs, then retry get_note with a valid ID.`,
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text",
            text: `[${note.category}] ${note.accountName} — ${note.title} (${note.id}): ${note.body}`,
          },
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create Account Note",
      description:
        "Save a new Stockroom sales account note (for example a call summary, follow-up reminder, pricing request, or customer issue) to Workers KV. Use this whenever a sales rep asks to record or log a note about a customer account.",
      inputSchema: {
        accountName: z
          .string()
          .trim()
          .min(1, "Account name is required")
          .max(120, "Account name must be 120 characters or fewer")
          .describe("Customer company or account name (e.g. 'Karachi Foods')."),
        title: z
          .string()
          .trim()
          .min(1, "Title is required")
          .max(120, "Title must be 120 characters or fewer")
          .describe("Short summary title for the note (e.g. 'Price list requested for Friday')."),
        body: z
          .string()
          .trim()
          .min(1, "Note body is required")
          .max(2000, "Note body must be 2000 characters or fewer")
          .describe("Full note text with details from the call, meeting, or follow-up."),
        category: z
          .enum(NOTE_CATEGORIES)
          .default("general")
          .describe("Note category: 'call', 'followup', 'pricing', 'issue', or 'general' (defaults to 'general')."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ accountName, title, body, category }) => {
      const note = await createNote(env.NOTES, {
        accountName,
        title,
        body,
        category,
      });

      return {
        content: [
          {
            type: "text",
            text: `Saved note ${note.id} for ${note.accountName} [${note.category}]: "${note.title}".`,
          },
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete Account Note",
      description:
        "Permanently delete a Stockroom account note by its exact ID. Only call this when the user explicitly asks to remove a note. If you do not know the note ID, call list_notes first to confirm which note to delete.",
      inputSchema: {
        id: noteIdSchema,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const deleted = await deleteNote(env.NOTES, id);
      if (!deleted) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Cannot delete note "${id}" because it does not exist. Call list_notes to see available note IDs.`,
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text",
            text: `Deleted note ${deleted.id} (${deleted.accountName}: "${deleted.title}").`,
          },
        ],
        structuredContent: {
          deleted: true,
          note: deleted,
        },
      };
    },
  );

  return server;
}

const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  async fetch(request: Request, workerEnv: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      return mcpHandler(request, workerEnv, ctx);
    }

    if (url.pathname === "/" && request.method === "GET") {
      return Response.json({
        name: "learn-mcp-step-02",
        status: "ok",
        mcpEndpoint: "/mcp",
      });
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
