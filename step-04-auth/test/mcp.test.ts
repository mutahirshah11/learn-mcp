import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import migrationSql from "../migrations/0001_better_auth.sql?raw";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string;
  result?: {
    tools?: Array<{ name: string }>;
    resources?: Array<{ uri: string; name: string }>;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

function base64UrlEncode(data: Uint8Array | string): string {
  const bytes =
    typeof data === "string" ? new TextEncoder().encode(data) : data;
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

let signingKeyPair: CryptoKeyPair;
const TEST_KID = "test-key-1";

async function seedJwksKey(): Promise<void> {
  signingKeyPair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;

  const publicJwk = await crypto.subtle.exportKey("jwk", signingKeyPair.publicKey);
  const privateJwk = await crypto.subtle.exportKey(
    "jwk",
    signingKeyPair.privateKey,
  );
  const now = new Date().toISOString();

  await env.DB.prepare(
    `INSERT INTO "jwks" ("id", "publicKey", "privateKey", "createdAt", "alg")
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(
      TEST_KID,
      JSON.stringify({ ...publicJwk, kid: TEST_KID, alg: "RS256", use: "sig" }),
      JSON.stringify({ ...privateJwk, kid: TEST_KID, alg: "RS256", use: "sig" }),
      now,
      "RS256",
    )
    .run();
}

async function mintAccessToken(claims: {
  sub: string;
  org_id: string;
  aud?: string;
}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(
    JSON.stringify({ alg: "RS256", typ: "JWT", kid: TEST_KID }),
  );
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: "https://example.com/api/auth",
      aud: claims.aud ?? "https://example.com/mcp",
      sub: claims.sub,
      azp: "test-mcp-client",
      org_id: claims.org_id,
      scope: "openid profile email",
      iat: now,
      exp: now + 3600,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    signingKeyPair.privateKey,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

async function callMcp(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  id: number = 1,
): Promise<{ status: number; body: JsonRpcResponse }> {
  const res = await SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });

  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const text = await res.text();
    const dataLine = text.split("\n").find((line) => line.startsWith("data: "));
    if (!dataLine) {
      throw new Error(`No data line in SSE response: ${text}`);
    }
    return {
      status: res.status,
      body: JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResponse,
    };
  }

  return {
    status: res.status,
    body: (await res.json()) as JsonRpcResponse,
  };
}

async function applyMigrations(): Promise<void> {
  const withoutComments = migrationSql
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");

  const statements = withoutComments
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const sql of statements) {
    await env.DB.prepare(sql).run();
  }
}

async function seedUsersAndOrgs(): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
       VALUES (?, ?, ?, 1, ?, ?)`,
    ).bind("user_admin_a", "Ayesha Khan", "ayesha@lahore.pk", now, now),
    env.DB.prepare(
      `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
       VALUES (?, ?, ?, 1, ?, ?)`,
    ).bind("user_member_a", "Bilal Tariq", "bilal@lahore.pk", now, now),
    env.DB.prepare(
      `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
       VALUES (?, ?, ?, 1, ?, ?)`,
    ).bind("user_owner_b", "Zainab Ali", "zainab@karachi.pk", now, now),
    env.DB.prepare(
      `INSERT INTO "organization" ("id", "name", "slug", "createdAt")
       VALUES (?, ?, ?, ?)`,
    ).bind("org_lahore", "Lahore Traders", "lahore-traders", now),
    env.DB.prepare(
      `INSERT INTO "organization" ("id", "name", "slug", "createdAt")
       VALUES (?, ?, ?, ?)`,
    ).bind("org_karachi", "Karachi Foods", "karachi-foods", now),
    env.DB.prepare(
      `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt")
       VALUES (?, ?, ?, ?, ?)`,
    ).bind("mem_1", "org_lahore", "user_admin_a", "admin", now),
    env.DB.prepare(
      `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt")
       VALUES (?, ?, ?, ?, ?)`,
    ).bind("mem_2", "org_lahore", "user_member_a", "member", now),
    env.DB.prepare(
      `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt")
       VALUES (?, ?, ?, ?, ?)`,
    ).bind("mem_3", "org_karachi", "user_owner_b", "owner", now),
  ]);
}

describe("learn-mcp-step-04 OAuth, multi-tenancy, and RBAC", () => {
  beforeAll(async () => {
    await applyMigrations();
    await seedJwksKey();
    await seedUsersAndOrgs();
  });

  it("rejects unauthenticated /mcp requests with 401 and RFC 9728 WWW-Authenticate", async () => {
    const res = await SELF.fetch("https://example.com/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

    expect(res.status).toBe(401);
    const wwwAuth = res.headers.get("WWW-Authenticate") ?? "";
    expect(wwwAuth).toContain("Bearer");
    expect(wwwAuth).toContain("resource_metadata");
  });

  it("serves OAuth protected-resource and authorization-server discovery metadata (CIMD + DCR)", async () => {
    const prm = await SELF.fetch(
      "https://example.com/.well-known/oauth-protected-resource",
    );
    expect(prm.status).toBe(200);
    const prmJson = (await prm.json()) as {
      resource: string;
      authorization_servers: string[];
    };
    expect(prmJson.resource).toBe("https://example.com/mcp");
    expect(prmJson.authorization_servers).toContain(
      "https://example.com/api/auth",
    );

    const asMeta = await SELF.fetch(
      "https://example.com/.well-known/oauth-authorization-server/api/auth",
    );
    expect(asMeta.status).toBe(200);
    const asJson = (await asMeta.json()) as {
      issuer: string;
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint?: string;
      client_id_metadata_document_supported?: boolean;
    };
    expect(asJson.issuer).toBe("https://example.com/api/auth");
    expect(asJson.authorization_endpoint).toContain("/oauth2/authorize");
    expect(asJson.token_endpoint).toContain("/oauth2/token");
    expect(asJson.registration_endpoint).toBeDefined();
    expect(asJson.client_id_metadata_document_supported).toBe(true);
  });

  it("isolates notes per company and per user (no cross-user or cross-company reads)", async () => {
    const adminAToken = await mintAccessToken({
      sub: "user_admin_a",
      org_id: "org_lahore",
    });
    const memberAToken = await mintAccessToken({
      sub: "user_member_a",
      org_id: "org_lahore",
    });
    const ownerBToken = await mintAccessToken({
      sub: "user_owner_b",
      org_id: "org_karachi",
    });

    const created = await callMcp(adminAToken, "tools/call", {
      name: "create_note",
      arguments: {
        accountName: "Lahore Traders",
        title: "Confidential pricing",
        body: "Special 8% discount approved for Q4.",
        category: "pricing",
      },
    });
    expect(created.status).toBe(200);
    expect(created.body.result?.isError).toBeFalsy();
    const note = created.body.result?.structuredContent?.note as {
      id: string;
      orgId: string;
      userId: string;
    };
    expect(note.orgId).toBe("org_lahore");
    expect(note.userId).toBe("user_admin_a");

    // Same-company coworker cannot read or list Admin A's note
    const memberGet = await callMcp(memberAToken, "tools/call", {
      name: "get_note",
      arguments: { id: note.id },
    });
    expect(memberGet.body.result?.isError).toBe(true);

    // Different-company owner cannot read, list, or delete Admin A's note
    const otherOrgGet = await callMcp(ownerBToken, "tools/call", {
      name: "get_note",
      arguments: { id: note.id },
    });
    expect(otherOrgGet.body.result?.isError).toBe(true);

    const otherOrgDelete = await callMcp(ownerBToken, "tools/call", {
      name: "delete_note",
      arguments: { id: note.id },
    });
    expect(otherOrgDelete.body.result?.isError).toBe(true);

    // Admin A can still read their own note
    const ownerGet = await callMcp(adminAToken, "tools/call", {
      name: "get_note",
      arguments: { id: note.id },
    });
    expect(ownerGet.body.result?.isError).toBeFalsy();
  });

  it("enforces admin role on list_company_members and rejects members with 403-style error", async () => {
    const adminAToken = await mintAccessToken({
      sub: "user_admin_a",
      org_id: "org_lahore",
    });
    const memberAToken = await mintAccessToken({
      sub: "user_member_a",
      org_id: "org_lahore",
    });

    const memberRes = await callMcp(memberAToken, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    expect(memberRes.status).toBe(200);
    expect(memberRes.body.result?.isError).toBe(true);
    expect(memberRes.body.result?.structuredContent?.status).toBe(403);

    const adminRes = await callMcp(adminAToken, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.result?.isError).toBeFalsy();
    const members = adminRes.body.result?.structuredContent?.members as Array<{
      userId: string;
    }>;
    expect(members.map((m) => m.userId)).toEqual([
      "user_admin_a",
      "user_member_a",
    ]);
    // Must not include members from Karachi Foods
    expect(members.some((m) => m.userId === "user_owner_b")).toBe(false);
  });

  it("rejects tokens with wrong audience (RFC 8707)", async () => {
    const wrongAudToken = await mintAccessToken({
      sub: "user_admin_a",
      org_id: "org_lahore",
      aud: "https://other-server.example.com/mcp",
    });

    const res = await SELF.fetch("https://example.com/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${wrongAudToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
  });
});
