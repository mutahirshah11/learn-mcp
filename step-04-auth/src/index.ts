import { z } from "zod";
import { env } from "cloudflare:workers";
import {
  McpServer,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import {
  isAdminRole,
  requireAuthContext,
  runWithAuthContext,
} from "./auth-context.js";
import {
  createAuth,
  ensurePersonalOrganization,
  getBaseUrl,
  getResourceUrl,
  handleWellKnownDiscovery,
  listCompanyMembers,
  requireMcpAuth,
  resolveAuthContextFromClaims,
} from "./auth.js";
import {
  NOTE_CATEGORIES,
  createNote,
  deleteNote,
  formatNoteAsMarkdown,
  getNote,
  listNotes,
  noteUri,
} from "./notes.js";
import { renderConsentPage, renderLoginPage } from "./pages.js";

const noteIdSchema = z
  .string()
  .trim()
  .min(1, "Note ID is required")
  .max(64, "Note ID is too long")
  .regex(
    /^[a-zA-Z0-9_-]+$/,
    "Note ID may only contain letters, numbers, underscores, and hyphens",
  )
  .describe(
    "The unique note ID returned by create_note or list_notes (for example, 'note_a1b2c3d4').",
  );

function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "0.1.0",
  });

  // --- Tools (model-controlled, scoped to signed-in user & company) ---

  server.registerTool(
    "list_notes",
    {
      title: "List Account Notes",
      description:
        "List your saved Stockroom sales account notes inside your active company, sorted newest first. Use this before get_note or delete_note when you do not yet know a note's ID, or when the user asks to browse or filter their notes.",
      inputSchema: {
        accountName: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .optional()
          .describe(
            "Optional case-insensitive substring filter on the customer account name (e.g. 'Karachi Foods').",
          ),
        category: z
          .enum(NOTE_CATEGORIES)
          .optional()
          .describe(
            "Optional category filter: 'call', 'followup', 'pricing', 'issue', or 'general'.",
          ),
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
      const authCtx = requireAuthContext();
      const notes = await listNotes(
        env.NOTES,
        { orgId: authCtx.orgId, userId: authCtx.userId },
        { accountName, category, limit },
      );

      const summary =
        notes.length === 0
          ? `No account notes found in ${authCtx.orgName} matching those filters.`
          : `Found ${notes.length} account note(s) in ${authCtx.orgName}: ${notes.map((n) => `${n.id} (${n.accountName}: ${n.title})`).join("; ")}.`;

      return {
        content: [{ type: "text", text: summary }],
        structuredContent: {
          company: authCtx.orgName,
          count: notes.length,
          notes: notes.map((n) => ({ ...n, uri: noteUri(n.id) })),
        },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get Account Note",
      description:
        "Retrieve the full details of one of your own Stockroom account notes by its exact ID. If you do not know the ID, call list_notes first.",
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
      const authCtx = requireAuthContext();
      const note = await getNote(
        env.NOTES,
        { orgId: authCtx.orgId, userId: authCtx.userId },
        id,
      );
      if (!note) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Note "${id}" was not found. Call list_notes to see your current note IDs, then retry get_note with a valid ID.`,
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
        structuredContent: { note: { ...note, uri: noteUri(note.id) } },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create Account Note",
      description:
        "Save a new Stockroom sales account note (for example a call summary, follow-up reminder, pricing request, or customer issue) scoped to your signed-in account and company.",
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
          .describe(
            "Short summary title for the note (e.g. 'Price list requested for Friday').",
          ),
        body: z
          .string()
          .trim()
          .min(1, "Note body is required")
          .max(2000, "Note body must be 2000 characters or fewer")
          .describe(
            "Full note text with details from the call, meeting, or follow-up.",
          ),
        category: z
          .enum(NOTE_CATEGORIES)
          .default("general")
          .describe(
            "Note category: 'call', 'followup', 'pricing', 'issue', or 'general' (defaults to 'general').",
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ accountName, title, body, category }) => {
      const authCtx = requireAuthContext();
      const note = await createNote(
        env.NOTES,
        { orgId: authCtx.orgId, userId: authCtx.userId },
        { accountName, title, body, category },
      );

      mcpHandler.notify.resourcesChanged();

      return {
        content: [
          {
            type: "text",
            text: `Saved note ${note.id} (${noteUri(note.id)}) for ${note.accountName} [${note.category}] in ${authCtx.orgName}: "${note.title}".`,
          },
        ],
        structuredContent: { note: { ...note, uri: noteUri(note.id) } },
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete Account Note",
      description:
        "Permanently delete one of your own Stockroom account notes by its exact ID. Only call this when the user explicitly asks to remove a note.",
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
      const authCtx = requireAuthContext();
      const deleted = await deleteNote(
        env.NOTES,
        { orgId: authCtx.orgId, userId: authCtx.userId },
        id,
      );
      if (!deleted) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Cannot delete note "${id}" because it does not exist. Call list_notes to see your available note IDs.`,
            },
          ],
        };
      }

      mcpHandler.notify.resourcesChanged();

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

  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members",
      description:
        "Admin-only tool. List all staff members and their roles in your active Stockroom company. Requires the 'admin' or 'owner' role.",
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const authCtx = requireAuthContext();
      if (!isAdminRole(authCtx.role)) {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: `403 Forbidden: Only company admins or owners can list company members. Your current role in ${authCtx.orgName} is "${authCtx.role}". Ask a company admin if you need access.`,
            },
          ],
          structuredContent: {
            status: 403,
            error: "forbidden",
            requiredRoles: ["admin", "owner"],
            currentRole: authCtx.role,
          },
        };
      }

      const members = await listCompanyMembers(env.DB, authCtx.orgId);
      const summary =
        members.length === 0
          ? `No members found in ${authCtx.orgName}.`
          : `${authCtx.orgName} has ${members.length} member(s): ${members.map((m) => `${m.name} <${m.email}> (${m.role})`).join("; ")}.`;

      return {
        content: [{ type: "text" as const, text: summary }],
        structuredContent: {
          orgId: authCtx.orgId,
          orgName: authCtx.orgName,
          count: members.length,
          members,
        },
      };
    },
  );

  // --- Resources (scoped to signed-in user & company) ---

  server.registerResource(
    "account-note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const authCtx = requireAuthContext();
        const notes = await listNotes(
          env.NOTES,
          { orgId: authCtx.orgId, userId: authCtx.userId },
          { limit: 50 },
        );
        return {
          resources: notes.map((note) => ({
            uri: noteUri(note.id),
            name: `${note.accountName}: ${note.title}`,
            title: `${note.accountName} — ${note.title}`,
            description: `[${note.category}] Saved ${note.createdAt}`,
            mimeType: "text/markdown",
          })),
        };
      },
      complete: {
        id: async (value) => {
          const authCtx = requireAuthContext();
          const notes = await listNotes(
            env.NOTES,
            { orgId: authCtx.orgId, userId: authCtx.userId },
            { limit: 50 },
          );
          return notes
            .map((note) => note.id)
            .filter((id) => id.toLowerCase().startsWith(value.toLowerCase()));
        },
      },
    }),
    {
      title: "Stockroom Account Note",
      description:
        "Read-only Markdown view of one of your saved Stockroom sales account notes by ID.",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const authCtx = requireAuthContext();
      const rawId = variables.id;
      const id = Array.isArray(rawId) ? rawId[0] : rawId;
      if (!id) {
        throw new ResourceNotFoundError(uri.href);
      }

      const note = await getNote(
        env.NOTES,
        { orgId: authCtx.orgId, userId: authCtx.userId },
        id,
      );
      if (!note) {
        throw new ResourceNotFoundError(uri.href);
      }

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: formatNoteAsMarkdown(note),
          },
        ],
      };
    },
  );

  // --- Prompt (user-controlled) ---

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize Account Notes",
      description:
        "Create a concise weekly sales manager summary of your Stockroom account notes, optionally filtered by a category/tag (call, followup, pricing, issue, general).",
      argsSchema: z.object({
        tag: z
          .string()
          .trim()
          .max(40)
          .optional()
          .describe(
            "Optional category/tag filter: 'call', 'followup', 'pricing', 'issue', or 'general'. Leave blank to summarize all notes.",
          ),
      }),
    },
    ({ tag }) => {
      const cleanTag = tag?.trim();
      const scopeInstruction = cleanTag
        ? `Focus specifically on notes tagged or categorized as "${cleanTag}" (pass category="${cleanTag}" to list_notes if it matches one of call, followup, pricing, issue, general; otherwise list all notes and filter for "${cleanTag}").`
        : "Include all recent account notes.";

      return {
        description: cleanTag
          ? `Weekly Stockroom summary for "${cleanTag}" notes`
          : "Weekly Stockroom summary of all account notes",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                "Prepare a concise weekly Stockroom sales summary for my manager.",
                scopeInstruction,
                "Use any attached note://{id} resources already in this conversation, and call list_notes (and get_note if needed) so you don't miss recent notes stored on the server.",
                "Organize the summary into:",
                "1. Key Account Updates (grouped by customer account)",
                "2. Open Follow-ups & Deadlines",
                "3. Pricing Requests & Account Risks",
                "Cite each note ID (e.g. note_xxxxxxxx) next to every bullet point.",
              ].join("\n\n"),
            },
          },
        ],
      };
    },
  );

  return server;
}

const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

function withCorsHeaders(response: Response, request: Request): Response {
  const origin = request.headers.get("Origin");
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", origin ?? "*");
  headers.set(
    "Access-Control-Allow-Methods",
    "GET, POST, DELETE, OPTIONS",
  );
  headers.set(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id",
  );
  headers.set(
    "Access-Control-Expose-Headers",
    "WWW-Authenticate, Mcp-Session-Id",
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(
    request: Request,
    workerEnv: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const baseUrl = getBaseUrl(request, workerEnv);

    if (request.method === "OPTIONS") {
      return withCorsHeaders(new Response(null, { status: 204 }), request);
    }

    // 1. OAuth & OIDC well-known discovery endpoints (RFC 9728 & RFC 8414)
    if (url.pathname.startsWith("/.well-known/")) {
      const discovery = await handleWellKnownDiscovery(
        request,
        workerEnv,
        baseUrl,
        ctx,
      );
      if (discovery) {
        return withCorsHeaders(discovery, request);
      }
    }

    // 2. Better Auth endpoints (/api/auth/*)
    if (url.pathname.startsWith("/api/auth/")) {
      const auth = createAuth(workerEnv, baseUrl, ctx);
      const res = await auth.handler(request);
      return withCorsHeaders(res, request);
    }

    // 3. Minimal browser UI for OAuth sign-in and consent
    if (url.pathname === "/login" && request.method === "GET") {
      return renderLoginPage(url);
    }

    if (url.pathname === "/consent" && request.method === "GET") {
      const auth = createAuth(workerEnv, baseUrl, ctx);
      const session = await auth.api.getSession({ headers: request.headers });
      if (!session?.user) {
        return Response.redirect(`${baseUrl}/login${url.search}`, 302);
      }
      const membership = await ensurePersonalOrganization(workerEnv.DB, {
        id: session.user.id,
        name: session.user.name,
        email: session.user.email,
      });
      return renderConsentPage(url, {
        userEmail: session.user.email,
        orgName: membership.orgName,
        role: membership.role,
        clientId: url.searchParams.get("client_id") ?? "MCP Client",
        scope: url.searchParams.get("scope") ?? "openid profile email",
        consentCode: url.searchParams.get("consent_code") ?? "",
      });
    }

    // 4. Protected MCP endpoint (/mcp)
    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      const auth = createAuth(workerEnv, baseUrl, ctx);
      const protectedHandler = requireMcpAuth(
        auth,
        async (authedRequest, claims) => {
          const authCtx = await resolveAuthContextFromClaims(
            workerEnv.DB,
            claims,
          );
          if (!authCtx) {
            return Response.json(
              {
                error: "forbidden",
                error_description:
                  "Your account is no longer a member of this company.",
              },
              { status: 403 },
            );
          }

          return runWithAuthContext(authCtx, () =>
            mcpHandler(authedRequest, workerEnv, ctx),
          );
        },
        {
          resource: getResourceUrl(baseUrl),
        },
      );

      const res = await protectedHandler(request);
      return withCorsHeaders(res, request);
    }

    // 5. Health / info endpoint
    if (url.pathname === "/" && request.method === "GET") {
      return Response.json({
        name: "learn-mcp-step-04",
        status: "ok",
        mcpEndpoint: "/mcp",
        authMetadata: "/.well-known/oauth-protected-resource",
      });
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
