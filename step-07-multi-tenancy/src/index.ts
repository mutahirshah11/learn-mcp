import { z } from "zod";
import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import {
  createAuth,
  ensurePersonalOrganization,
  getBaseUrl,
  getResourceUrl,
  handleWellKnownDiscovery,
  listCompanyMembers,
  requireMcpAuth,
} from "./auth.js";
import {
  inviteCompanyMember,
  listUserCompanies,
  removeCompanyMemberByEmail,
  resolveTenantContextFromClaims,
} from "./auth-tenant.js";
import { forTenant } from "./db.js";
import { renderConsentPage, renderLoginPage } from "./pages.js";
import {
  BUSINESS_QUESTIONS,
  DESIGN_COMPARISONS,
  answerBusinessQuestion,
  compareDesigns,
  describeSchema,
} from "./sales.js";
import {
  CreateOrderInputSchema,
  GetSalesSummaryInputSchema,
  ListOrdersInputSchema,
  ORDER_STATUSES,
  SUMMARY_GROUP_BY,
  ValidationError,
  createOrder,
  getSalesSummary,
  listOrders,
} from "./sales-production.js";
import {
  CURRENCIES,
  UpdateCompanySettingsSchema,
  getCompanySettings,
  updateCompanySettings,
} from "./settings.js";
import {
  isAdminRole,
  requireTenantContext,
  runWithTenantContext,
} from "./tenant.js";

function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-07",
    version: "0.1.0",
  });

  // --- Sales Data Tools (routed transparently across shared & enterprise DBs via forTenant) ---

  server.registerTool(
    "list_orders",
    {
      title: "List Orders (Paginated)",
      description:
        "List your active company's sales orders with optional filters (date range, customerId, productSku, status) and cursor pagination (max 25 per page).",
      inputSchema: {
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").optional(),
        endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").optional(),
        customerId: z.string().trim().min(1).max(64).optional(),
        productSku: z.string().trim().min(1).max(64).optional(),
        status: z.enum(ORDER_STATUSES).optional(),
        limit: z.number().int().min(1).max(25).default(10),
        cursor: z.string().trim().min(1).max(200).optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const ctx = requireTenantContext();
      try {
        const parsed = ListOrdersInputSchema.parse(args);
        const page = await forTenant(env, ctx, (query) =>
          listOrders(query, ctx.orgId, parsed),
        );
        const summary =
          page.orders.length === 0
            ? `No orders found for ${ctx.orgName} matching those filters.`
            : `Returned ${page.orders.length} order(s) for ${ctx.orgName}${page.hasMore ? " (more pages available via nextCursor)" : " (end of list)"}.`;

        return {
          content: [
            {
              type: "text" as const,
              text: `${summary}\n${JSON.stringify({ hasMore: page.hasMore, nextCursor: page.nextCursor, orders: page.orders }, null, 2)}`,
            },
          ],
          structuredContent: {
            company: ctx.orgName,
            count: page.orders.length,
            hasMore: page.hasMore,
            nextCursor: page.nextCursor,
            orders: page.orders,
          },
        };
      } catch (err) {
        if (err instanceof ValidationError) {
          return {
            isError: true,
            content: [{ type: "text" as const, text: err.message }],
          };
        }
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: "Could not list orders due to a database error. Please retry.",
            },
          ],
        };
      }
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Get Sales Summary",
      description:
        "Return compact aggregated sales totals for your active company grouped by month, product, or customer.",
      inputSchema: {
        groupBy: z.enum(SUMMARY_GROUP_BY),
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").optional(),
        endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const ctx = requireTenantContext();
      const parsed = GetSalesSummaryInputSchema.parse(args);
      const summary = await forTenant(env, ctx, (query) =>
        getSalesSummary(query, ctx.orgId, parsed),
      );
      return {
        content: [
          {
            type: "text" as const,
            text: `Sales summary by ${summary.groupBy} for ${ctx.orgName} (${summary.rowCount} group(s)):\n${JSON.stringify(summary.rows, null, 2)}`,
          },
        ],
        structuredContent: { company: ctx.orgName, ...summary },
      };
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create Sales Order",
      description:
        "Create a new pending sales order and its line items in one transaction, snapshotting each product's current catalog price.",
      inputSchema: {
        customerId: z.string().trim().min(1).max(64),
        orderDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").optional(),
        items: z
          .array(
            z.object({
              sku: z.string().trim().min(1).max(64),
              quantity: z.number().int().min(1).max(10000),
            }),
          )
          .min(1)
          .max(50),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const ctx = requireTenantContext();
      try {
        const parsed = CreateOrderInputSchema.parse(args);
        const created = await forTenant(env, ctx, (query) =>
          createOrder(query, ctx.orgId, parsed),
        );
        return {
          content: [
            {
              type: "text" as const,
              text: `Created order ${created.orderId} for ${created.customerName} (${created.lineCount} item(s), total ${created.orderTotal.toFixed(2)}).\n${JSON.stringify(created, null, 2)}`,
            },
          ],
          structuredContent: { company: ctx.orgName, order: created },
        };
      } catch (err) {
        if (err instanceof ValidationError) {
          return {
            isError: true,
            content: [{ type: "text" as const, text: err.message }],
          };
        }
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: "Could not create order; the transaction was rolled back cleanly.",
            },
          ],
        };
      }
    },
  );

  server.registerTool(
    "describe_schema",
    {
      title: "Describe Sales Schema",
      description:
        "Inspect the normalized 3NF Stockroom sales database schema, keys, constraints, and forced RLS.",
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const ctx = requireTenantContext();
      const schema = await forTenant(env, ctx, (query) => describeSchema(query));
      return {
        content: [
          {
            type: "text" as const,
            text: `Stockroom 3NF schema for ${ctx.orgName}:\n${JSON.stringify(schema, null, 2)}`,
          },
        ],
        structuredContent: { company: ctx.orgName, ...schema },
      };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer Sales Business Question",
      description:
        "Run one of ten fixed, parameterized read-only SQL analytics queries against your active company's sales data.",
      inputSchema: {
        question: z.enum(BUSINESS_QUESTIONS),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question }) => {
      const ctx = requireTenantContext();
      const result = await forTenant(env, ctx, (query) =>
        answerBusinessQuestion(query, ctx.orgId, question),
      );
      return {
        content: [
          {
            type: "text" as const,
            text: `${result.title} for ${ctx.orgName} (${result.rowCount} row(s)):\n${JSON.stringify(result.rows, null, 2)}`,
          },
        ],
        structuredContent: { company: ctx.orgName, ...result },
      };
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare Flat Spreadsheet vs 3NF Design",
      description:
        "Compare staging.flat_sales against the normalized 3NF tables for your active company.",
      inputSchema: {
        comparison: z.enum(DESIGN_COMPARISONS),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ comparison }) => {
      const ctx = requireTenantContext();
      const result = await forTenant(env, ctx, (query) =>
        compareDesigns(query, ctx.orgId, comparison),
      );
      return {
        content: [
          {
            type: "text" as const,
            text: `${result.anomalyType}: ${result.explanation}\n\nFlat:\n${JSON.stringify(result.flatResult, null, 2)}\n\nNormalized:\n${JSON.stringify(result.normalizedResult, null, 2)}`,
          },
        ],
        structuredContent: { company: ctx.orgName, ...result },
      };
    },
  );

  // --- Multi-Tenant Company & Settings Tools (Step 07) ---

  server.registerTool(
    "list_my_companies",
    {
      title: "List My Companies",
      description:
        "List every Stockroom company you belong to, your role, and which company this token is bound to. A token speaks for one company for its entire life; to work in another company, reconnect the connector and pick that company.",
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const ctx = requireTenantContext();
      const companies = await listUserCompanies(env.DB, ctx.userId);
      const summary = `Active company: ${ctx.orgName} (role: ${ctx.role}, tier: ${ctx.tier}). You belong to ${companies.length} company(ies). To switch companies, disconnect and reconnect the MCP connector.`;
      return {
        content: [
          {
            type: "text" as const,
            text: `${summary}\n${JSON.stringify(companies, null, 2)}`,
          },
        ],
        structuredContent: {
          activeOrgId: ctx.orgId,
          activeOrgName: ctx.orgName,
          activeRole: ctx.role,
          activeTier: ctx.tier,
          switchGuidance:
            "Tokens are bound to one company. Reconnect the connector to work in another company.",
          companies,
        },
      };
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get Company Settings",
      description:
        "Read your active company's currency, fiscal year start month, and high-value sales threshold (served from tenant-scoped KV cache with Neon fallback).",
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const ctx = requireTenantContext();
      const result = await forTenant(env, ctx, (query) =>
        getCompanySettings(env.SETTINGS_KV, query, ctx),
      );
      return {
        content: [
          {
            type: "text" as const,
            text: `Settings for ${ctx.orgName} (source: ${result.source}):\n${JSON.stringify(result.settings, null, 2)}`,
          },
        ],
        structuredContent: {
          company: ctx.orgName,
          source: result.source,
          settings: result.settings,
        },
      };
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update Company Settings",
      description:
        "Admin-only tool. Update your active company's currency, fiscal year start month (1–12), or high-value sales threshold in Neon and invalidate the KV cache.",
      inputSchema: {
        currency: z.enum(CURRENCIES).optional(),
        fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
        salesThreshold: z.number().min(0).max(1_000_000_000).optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const ctx = requireTenantContext();
      if (!isAdminRole(ctx.role)) {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: `403 Forbidden: Only company admins or owners can update company settings. Your role in ${ctx.orgName} is "${ctx.role}".`,
            },
          ],
          structuredContent: {
            status: 403,
            error: "forbidden",
            currentRole: ctx.role,
          },
        };
      }

      const patch = UpdateCompanySettingsSchema.parse(args);
      const updated = await forTenant(env, ctx, (query) =>
        updateCompanySettings(env.SETTINGS_KV, query, ctx, patch),
      );
      return {
        content: [
          {
            type: "text" as const,
            text: `Updated settings for ${ctx.orgName} and invalidated cache:\n${JSON.stringify(updated, null, 2)}`,
          },
        ],
        structuredContent: { company: ctx.orgName, settings: updated },
      };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members",
      description:
        "Admin-only tool. List all staff members and their roles in your active Stockroom company.",
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const ctx = requireTenantContext();
      if (!isAdminRole(ctx.role)) {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: `403 Forbidden: Only company admins or owners can list company members. Your role in ${ctx.orgName} is "${ctx.role}".`,
            },
          ],
          structuredContent: {
            status: 403,
            error: "forbidden",
            currentRole: ctx.role,
          },
        };
      }

      const members = await listCompanyMembers(env.DB, ctx.orgId);
      return {
        content: [
          {
            type: "text" as const,
            text: `${ctx.orgName} has ${members.length} member(s):\n${JSON.stringify(members, null, 2)}`,
          },
        ],
        structuredContent: {
          orgId: ctx.orgId,
          orgName: ctx.orgName,
          count: members.length,
          members,
        },
      };
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite Company Member",
      description:
        "Admin-only tool. Invite a new staff member by email to your active Stockroom company with the 'member' or 'admin' role.",
      inputSchema: {
        email: z.string().trim().email().max(160),
        role: z.enum(["member", "admin"]).default("member"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ email, role }) => {
      const ctx = requireTenantContext();
      if (!isAdminRole(ctx.role)) {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: `403 Forbidden: Only company admins or owners can invite members. Your role in ${ctx.orgName} is "${ctx.role}".`,
            },
          ],
          structuredContent: { status: 403, error: "forbidden", currentRole: ctx.role },
        };
      }

      const invite = await inviteCompanyMember(env.DB, {
        orgId: ctx.orgId,
        inviterId: ctx.userId,
        email,
        role,
      });
      return {
        content: [
          {
            type: "text" as const,
            text: `Invited ${invite.email} to ${ctx.orgName} as ${invite.role} (invitation ${invite.invitationId}, expires ${invite.expiresAt}).`,
          },
        ],
        structuredContent: { company: ctx.orgName, invitation: invite },
      };
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove Company Member",
      description:
        "Admin-only destructive tool. Remove a staff member by email from your active company. Their access is revoked immediately on their very next request.",
      inputSchema: {
        email: z.string().trim().email().max(160),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ email }) => {
      const ctx = requireTenantContext();
      if (!isAdminRole(ctx.role)) {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: `403 Forbidden: Only company admins or owners can remove members. Your role in ${ctx.orgName} is "${ctx.role}".`,
            },
          ],
          structuredContent: { status: 403, error: "forbidden", currentRole: ctx.role },
        };
      }

      const result = await removeCompanyMemberByEmail(env.DB, {
        orgId: ctx.orgId,
        actingUserId: ctx.userId,
        memberEmail: email,
      });
      if (!result.removed) {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: result.reason ?? "Could not remove member.",
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text" as const,
            text: `Removed ${result.email} from ${ctx.orgName}. Their active tokens will be refused on their next call.`,
          },
        ],
        structuredContent: { company: ctx.orgName, removed: true, email: result.email },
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
  headers.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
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

    if (url.pathname.startsWith("/api/auth/")) {
      const auth = createAuth(workerEnv, baseUrl, ctx);
      const res = await auth.handler(request);
      return withCorsHeaders(res, request);
    }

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

    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      const auth = createAuth(workerEnv, baseUrl, ctx);
      const protectedHandler = requireMcpAuth(
        auth,
        async (authedRequest, claims) => {
          const tenantCtx = await resolveTenantContextFromClaims(
            workerEnv.DB,
            claims,
          );
          if (!tenantCtx) {
            return Response.json(
              {
                error: "forbidden",
                error_description:
                  "Your account is no longer a member of this company.",
              },
              { status: 403 },
            );
          }

          return runWithTenantContext(tenantCtx, () =>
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

    if (url.pathname === "/" && request.method === "GET") {
      return Response.json({
        name: "learn-mcp-step-07",
        status: "ok",
        mcpEndpoint: "/mcp",
        authMetadata: "/.well-known/oauth-protected-resource",
      });
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
