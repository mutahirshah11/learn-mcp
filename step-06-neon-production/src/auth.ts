import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { cimd, validateClientIdUrl } from "@better-auth/cimd";
import { mcp, requireMcpAuth } from "@better-auth/mcp";
import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
  type ClientMetadataResourceFetch,
} from "@better-auth/oauth-provider";
import type { JWTPayload } from "jose";
import type { AuthContext, CompanyRole } from "./auth-context.js";

const MAX_CIMD_BODY_BYTES = 64 * 1024;
const CIMD_FETCH_TIMEOUT_MS = 5000;

/**
 * Fetch transport for Client ID Metadata Documents (CIMD) on Cloudflare Workers.
 * Enforces HTTPS public hosts via validateClientIdUrl, refuses redirects, and caps size/time.
 */
const fetchClientMetadataResource: ClientMetadataResourceFetch = async (
  input,
  init,
) => {
  const webRequest = new Request(input, init);
  const urlString = webRequest.url;
  const validationError = validateClientIdUrl(urlString);
  if (validationError) {
    throw new Error(`Rejected CIMD metadata URL: ${validationError}`);
  }

  const headers = new Headers(webRequest.headers);
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }
  if (!headers.has("User-Agent")) {
    headers.set("User-Agent", "learn-mcp-oauth/1.0");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CIMD_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(urlString, {
      method: webRequest.method === "HEAD" ? "HEAD" : "GET",
      redirect: "manual",
      headers,
      signal: controller.signal,
    });

    if (response.status >= 300 && response.status < 400) {
      return new Response(null, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    }

    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > MAX_CIMD_BODY_BYTES) {
      throw new Error("CIMD metadata document exceeds 64 KB size limit");
    }

    return new Response(text, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } finally {
    clearTimeout(timer);
  }
};

function slugifyCompanyName(seed: string): string {
  const cleaned = seed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const suffix = crypto.randomUUID().slice(0, 6);
  return `${cleaned || "workspace"}-${suffix}`;
}

export function getBaseUrl(request: Request, workerEnv: Env): string {
  const configured = (workerEnv as unknown as { BETTER_AUTH_URL?: string })
    .BETTER_AUTH_URL;
  if (configured && configured.trim().length > 0) {
    return configured.replace(/\/+$/, "");
  }
  return new URL(request.url).origin;
}

export function getResourceUrl(baseUrl: string): string {
  return `${baseUrl}/mcp`;
}

export async function ensurePersonalOrganization(
  db: D1Database,
  user: { id: string; name: string; email: string },
): Promise<{ orgId: string; orgName: string; role: CompanyRole }> {
  const existing = await db
    .prepare(
      `SELECT m.organizationId AS orgId, o.name AS orgName, m.role AS role
       FROM "member" m
       JOIN "organization" o ON o.id = m.organizationId
       WHERE m.userId = ?
       ORDER BY m.createdAt ASC
       LIMIT 1`,
    )
    .bind(user.id)
    .first<{ orgId: string; orgName: string; role: string }>();

  if (existing) {
    return {
      orgId: existing.orgId,
      orgName: existing.orgName,
      role: normalizeRole(existing.role),
    };
  }

  const orgId = `org_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const memberId = `mem_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const now = new Date().toISOString();
  const displayName = `${user.name || user.email.split("@")[0]}'s Company`;
  const slug = slugifyCompanyName(user.name || user.email.split("@")[0] || "co");

  await db.batch([
    db
      .prepare(
        `INSERT INTO "organization" ("id", "name", "slug", "createdAt")
         VALUES (?, ?, ?, ?)`,
      )
      .bind(orgId, displayName, slug, now),
    db
      .prepare(
        `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt")
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(memberId, orgId, user.id, "owner", now),
  ]);

  return { orgId, orgName: displayName, role: "owner" };
}

export function normalizeRole(raw: string | null | undefined): CompanyRole {
  if (raw === "owner" || raw === "admin") return raw;
  return "member";
}

export function createAuth(
  workerEnv: Env,
  baseUrl: string,
  ctx?: ExecutionContext,
) {
  const secret =
    (workerEnv as unknown as { BETTER_AUTH_SECRET?: string })
      .BETTER_AUTH_SECRET ?? "";
  if (!secret || secret.length < 16) {
    throw new Error(
      "BETTER_AUTH_SECRET is missing or too short. Set it with `wrangler secret put BETTER_AUTH_SECRET` (or in .dev.vars locally).",
    );
  }

  const resourceUrl = getResourceUrl(baseUrl);

  return betterAuth({
    baseURL: baseUrl,
    secret,
    database: workerEnv.DB,
    emailAndPassword: {
      enabled: true,
    },
    trustedOrigins: [
      baseUrl,
      "https://claude.ai",
      "https://chatgpt.com",
      "https://chat.openai.com",
    ],
    advanced: ctx
      ? {
          backgroundTasks: {
            handler: (promise: Promise<unknown>) => {
              ctx.waitUntil(promise);
            },
          },
        }
      : undefined,
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await ensurePersonalOrganization(workerEnv.DB, {
              id: user.id,
              name: user.name,
              email: user.email,
            });
          },
        },
      },
    },
    plugins: [
      jwt(),
      organization({
        allowUserToCreateOrganization: true,
      }),
      mcp({
        loginPage: "/login",
        consentPage: "/consent",
        resource: resourceUrl,
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user) return {};
          if (referenceId) {
            return { org_id: referenceId };
          }
          const membership = await ensurePersonalOrganization(workerEnv.DB, {
            id: user.id,
            name: user.name,
            email: user.email,
          });
          return { org_id: membership.orgId };
        },
      }),
      cimd({
        metadataProfile: "mcp-2026-07-28",
        fetchClientMetadataResource,
      }),
    ],
  });
}

export function buildProtectedResourceMetadata(baseUrl: string): Response {
  const resourceUrl = getResourceUrl(baseUrl);
  return Response.json(
    {
      resource: resourceUrl,
      authorization_servers: [`${baseUrl}/api/auth`],
      bearer_methods_supported: ["header"],
      scopes_supported: ["openid", "profile", "email", "offline_access"],
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "public, max-age=300",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

export async function handleWellKnownDiscovery(
  request: Request,
  workerEnv: Env,
  baseUrl: string,
  ctx?: ExecutionContext,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (
    url.pathname === "/.well-known/oauth-protected-resource" ||
    url.pathname === "/.well-known/oauth-protected-resource/mcp"
  ) {
    return buildProtectedResourceMetadata(baseUrl);
  }

  if (
    url.pathname === "/.well-known/oauth-authorization-server" ||
    url.pathname === "/.well-known/oauth-authorization-server/api/auth"
  ) {
    const auth = createAuth(workerEnv, baseUrl, ctx);
    const handler = oauthProviderAuthServerMetadata(auth);
    return handler(request);
  }

  if (
    url.pathname === "/.well-known/openid-configuration" ||
    url.pathname === "/.well-known/openid-configuration/api/auth"
  ) {
    const auth = createAuth(workerEnv, baseUrl, ctx);
    const handler = oauthProviderOpenIdConfigMetadata(auth);
    return handler(request);
  }

  return null;
}

/**
 * Resolve verified JWT claims into a live AuthContext by re-checking the D1
 * member table on every request so removals and role demotions apply immediately.
 */
export async function resolveAuthContextFromClaims(
  db: D1Database,
  claims: JWTPayload,
): Promise<AuthContext | null> {
  const userId = typeof claims.sub === "string" ? claims.sub : null;
  if (!userId) return null;

  const tokenOrgId =
    typeof claims.org_id === "string" && claims.org_id.length > 0
      ? claims.org_id
      : null;

  if (tokenOrgId) {
    const row = await db
      .prepare(
        `SELECT u.id AS userId, u.email AS userEmail, u.name AS userName,
                o.id AS orgId, o.name AS orgName, m.role AS role
         FROM "member" m
         JOIN "organization" o ON o.id = m.organizationId
         JOIN "user" u ON u.id = m.userId
         WHERE m.userId = ? AND m.organizationId = ?
         LIMIT 1`,
      )
      .bind(userId, tokenOrgId)
      .first<{
        userId: string;
        userEmail: string;
        userName: string;
        orgId: string;
        orgName: string;
        role: string;
      }>();

    if (!row) return null;
    return {
      userId: row.userId,
      userEmail: row.userEmail,
      userName: row.userName,
      orgId: row.orgId,
      orgName: row.orgName,
      role: normalizeRole(row.role),
    };
  }

  // Fallback if token was issued without org_id claim: look up the user's primary company.
  const fallback = await db
    .prepare(
      `SELECT u.id AS userId, u.email AS userEmail, u.name AS userName,
              o.id AS orgId, o.name AS orgName, m.role AS role
       FROM "member" m
       JOIN "organization" o ON o.id = m.organizationId
       JOIN "user" u ON u.id = m.userId
       WHERE m.userId = ?
       ORDER BY m.createdAt ASC
       LIMIT 1`,
    )
    .bind(userId)
    .first<{
      userId: string;
      userEmail: string;
      userName: string;
      orgId: string;
      orgName: string;
      role: string;
    }>();

  if (!fallback) return null;
  return {
    userId: fallback.userId,
    userEmail: fallback.userEmail,
    userName: fallback.userName,
    orgId: fallback.orgId,
    orgName: fallback.orgName,
    role: normalizeRole(fallback.role),
  };
}

export async function listCompanyMembers(
  db: D1Database,
  orgId: string,
): Promise<
  Array<{
    userId: string;
    name: string;
    email: string;
    role: CompanyRole;
    joinedAt: string;
  }>
> {
  const result = await db
    .prepare(
      `SELECT u.id AS userId, u.name AS name, u.email AS email,
              m.role AS role, m.createdAt AS joinedAt
       FROM "member" m
       JOIN "user" u ON u.id = m.userId
       WHERE m.organizationId = ?
       ORDER BY m.createdAt ASC`,
    )
    .bind(orgId)
    .all<{
      userId: string;
      name: string;
      email: string;
      role: string;
      joinedAt: string;
    }>();

  return (result.results ?? []).map((row) => ({
    userId: row.userId,
    name: row.name,
    email: row.email,
    role: normalizeRole(row.role),
    joinedAt: row.joinedAt,
  }));
}

export { requireMcpAuth };
