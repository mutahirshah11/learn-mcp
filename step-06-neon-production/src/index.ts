import { z } from "zod";
import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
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
import { forTenant, resolveConnectionInfo } from "./db.js";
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

function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-06",
    version: "0.1.0",
  });

  // --- Production Data Tools (Hyperdrive + forTenant + Forced RLS) ---

  server.registerTool(
    "list_orders",
    {
      title: "List Orders (Paginated)",
      description:
        "List your company's sales orders with optional filters (date range, customerId, productSku, status) and cursor pagination. Always returns small pages (max 25) to fit the model's context; pass nextCursor to fetch the next page.",
      inputSchema: {
        startDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format")
          .optional()
          .describe("Optional inclusive start date (YYYY-MM-DD)."),
        endDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format")
          .optional()
          .describe("Optional inclusive end date (YYYY-MM-DD)."),
        customerId: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe("Optional exact customer ID filter (e.g. 'cust_bilal')."),
        productSku: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe("Optional product SKU filter (e.g. 'OIL-5L')."),
        status: z
          .enum(ORDER_STATUSES)
          .optional()
          .describe("Optional order status filter: pending, confirmed, shipped, or cancelled."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(25)
          .default(10)
          .describe("Page size (1 to 25, defaults to 10)."),
        cursor: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .optional()
          .describe("Opaque pagination cursor returned as nextCursor by a previous list_orders call."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const authCtx = requireAuthContext();
      try {
        const parsed = ListOrdersInputSchema.parse(args);
        const page = await forTenant(env, authCtx, (query) =>
          listOrders(query, authCtx.orgId, parsed),
        );

        const summary =
          page.orders.length === 0
            ? `No orders found for ${authCtx.orgName} matching those filters.`
            : `Returned ${page.orders.length} order(s) for ${authCtx.orgName}${page.hasMore ? " (more pages available via nextCursor)" : " (end of list)"}.`;

        return {
          content: [
            {
              type: "text" as const,
              text: `${summary}\n${JSON.stringify({ hasMore: page.hasMore, nextCursor: page.nextCursor, orders: page.orders }, null, 2)}`,
            },
          ],
          structuredContent: {
            company: authCtx.orgName,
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
        "Return compact aggregated sales totals for your company grouped by month, product, or customer, with optional YYYY-MM-DD date filters. Use this for rollups instead of paging through all orders.",
      inputSchema: {
        groupBy: z
          .enum(SUMMARY_GROUP_BY)
          .describe("Dimension to aggregate by: 'month', 'product', or 'customer'."),
        startDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format")
          .optional()
          .describe("Optional inclusive start date (YYYY-MM-DD)."),
        endDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format")
          .optional()
          .describe("Optional inclusive end date (YYYY-MM-DD)."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const authCtx = requireAuthContext();
      const parsed = GetSalesSummaryInputSchema.parse(args);
      const summary = await forTenant(env, authCtx, (query) =>
        getSalesSummary(query, authCtx.orgId, parsed),
      );

      return {
        content: [
          {
            type: "text" as const,
            text: `Sales summary by ${summary.groupBy} for ${authCtx.orgName} (${summary.rowCount} group(s)):\n${JSON.stringify(summary.rows, null, 2)}`,
          },
        ],
        structuredContent: {
          company: authCtx.orgName,
          ...summary,
        },
      };
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create Sales Order",
      description:
        "Create a new pending sales order and its line items in a single database transaction, snapshotting each product's current catalog price into order_items.unit_price. Validates that the customer and all SKUs belong to your company.",
      inputSchema: {
        customerId: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .describe("Customer ID belonging to your company (e.g. 'cust_bilal')."),
        orderDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format")
          .optional()
          .describe("Optional order date (YYYY-MM-DD); defaults to today."),
        items: z
          .array(
            z.object({
              sku: z.string().trim().min(1).max(64).describe("Product SKU (e.g. 'OIL-5L')."),
              quantity: z
                .number()
                .int()
                .min(1)
                .max(10000)
                .describe("Order quantity (positive integer, max 10000)."),
            }),
          )
          .min(1)
          .max(50)
          .describe("Line items to include in the order (1 to 50 items)."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const authCtx = requireAuthContext();
      try {
        const parsed = CreateOrderInputSchema.parse(args);
        const created = await forTenant(env, authCtx, (query) =>
          createOrder(query, authCtx.orgId, parsed),
        );

        return {
          content: [
            {
              type: "text" as const,
              text: `Created order ${created.orderId} for ${created.customerName} (${created.lineCount} item(s), total $${created.orderTotal.toFixed(2)}).\n${JSON.stringify(created, null, 2)}`,
            },
          ],
          structuredContent: {
            company: authCtx.orgName,
            order: created,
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
              text: "Could not create order; the transaction was rolled back cleanly. Verify inputs and retry.",
            },
          ],
        };
      }
    },
  );

  // --- Read-only Schema & Comparison Tools (from Step 05, now via forTenant) ---

  server.registerTool(
    "describe_schema",
    {
      title: "Describe Sales Schema",
      description:
        "Inspect the normalized 3NF Stockroom sales database schema in Neon Postgres (customers, categories, products, orders, order_items), including columns, keys, constraints, and forced RLS.",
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
      const schema = await forTenant(env, authCtx, (query) =>
        describeSchema(query),
      );
      return {
        content: [
          {
            type: "text" as const,
            text: `Stockroom 3NF schema (forced RLS) for ${authCtx.orgName}: ${schema.tables.join(", ")}.\n${JSON.stringify(schema, null, 2)}`,
          },
        ],
        structuredContent: { company: authCtx.orgName, ...schema },
      };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer Sales Business Question",
      description:
        "Run one of ten fixed, parameterized read-only SQL analytics queries against your company's normalized 3NF sales data in Neon Postgres.",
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
      const authCtx = requireAuthContext();
      const result = await forTenant(env, authCtx, (query) =>
        answerBusinessQuestion(query, authCtx.orgId, question),
      );
      return {
        content: [
          {
            type: "text" as const,
            text: `${result.title} for ${authCtx.orgName} (${result.rowCount} row(s)):\n${JSON.stringify(result.rows, null, 2)}`,
          },
        ],
        structuredContent: { company: authCtx.orgName, ...result },
      };
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare Flat Spreadsheet vs 3NF Design",
      description:
        "Compare staging.flat_sales against the normalized 3NF tables to illustrate update, 1NF, revenue, or price-history anomalies.",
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
      const authCtx = requireAuthContext();
      const result = await forTenant(env, authCtx, (query) =>
        compareDesigns(query, authCtx.orgId, comparison),
      );
      return {
        content: [
          {
            type: "text" as const,
            text: `${result.anomalyType}: ${result.explanation}\n\nFlat:\n${JSON.stringify(result.flatResult, null, 2)}\n\nNormalized:\n${JSON.stringify(result.normalizedResult, null, 2)}`,
          },
        ],
        structuredContent: { company: authCtx.orgName, ...result },
      };
    },
  );

  // --- Admin-only Company Tool (from Step 04) ---

  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members",
      description:
        "Admin-only tool. List all staff members and their roles in your active Stockroom company. Requires 'admin' or 'owner' role.",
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
              text: `403 Forbidden: Only company admins or owners can list company members. Your current role in ${authCtx.orgName} is "${authCtx.role}".`,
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
      return {
        content: [
          {
            type: "text" as const,
            text: `${authCtx.orgName} has ${members.length} member(s).`,
          },
        ],
        structuredContent: {
          orgId: authCtx.orgId,
          orgName: authCtx.orgName,
          count: members.length,
          members,
        },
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

    if (url.pathname === "/" && request.method === "GET") {
      let viaHyperdrive = false;
      try {
        viaHyperdrive = resolveConnectionInfo(workerEnv).viaHyperdrive;
      } catch {
        viaHyperdrive = false;
      }
      return Response.json({
        name: "learn-mcp-step-06",
        status: "ok",
        mcpEndpoint: "/mcp",
        authMetadata: "/.well-known/oauth-protected-resource",
        viaHyperdrive,
      });
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
