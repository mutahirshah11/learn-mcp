import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import authMig01 from "../../migrations/0001_better_auth.sql?raw";
import authMig02 from "../../migrations/0002_tenant_registry.sql?raw";
import { routeTenantConnection } from "../../src/db.js";
import { getCompanySettings, updateCompanySettings } from "../../src/settings.js";
import {
  createTenantEnvelope,
  tenantKey,
  tenantObjectName,
} from "../../src/tenant.js";

function base64UrlEncode(data: Uint8Array | string): string {
  const bytes =
    typeof data === "string" ? new TextEncoder().encode(data) : data;
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

let keyPair: CryptoKeyPair;
const TEST_KID = "test-key-step-07";

async function applySql(raw: string): Promise<void> {
  const clean = raw
    .split(/\r?\n/)
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n");
  for (const stmt of clean
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean)) {
    await env.DB.prepare(stmt).run();
  }
}

async function mintToken(sub: string, orgId: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(
    JSON.stringify({ alg: "RS256", typ: "JWT", kid: TEST_KID }),
  );
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: "https://example.com/api/auth",
      aud: "https://example.com/mcp",
      sub,
      azp: "test-mcp-client",
      org_id: orgId,
      scope: "openid profile email",
      iat: now,
      exp: now + 3600,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    keyPair.privateKey,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

async function callMcp(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
) {
  const res = await SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await res.text();
  const body =
    res.status === 200 && text.startsWith("event:")
      ? JSON.parse(
          text
            .split("\n")
            .find((l) => l.startsWith("data: "))
            ?.slice(6) ?? "{}",
        )
      : JSON.parse(text);
  return { status: res.status, body };
}

describe("Step 07: Multi-Tenant Cross-Tenant Isolation Suite", () => {
  beforeAll(async () => {
    await applySql(authMig01);
    await applySql(authMig02);

    keyPair = (await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;

    const pub = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
    const priv = await crypto.subtle.exportKey("jwk", keyPair.privateKey);
    const now = new Date().toISOString();

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO "jwks" ("id", "publicKey", "privateKey", "createdAt", "alg") VALUES (?, ?, ?, ?, ?)`,
      ).bind(
        TEST_KID,
        JSON.stringify({ ...pub, kid: TEST_KID, alg: "RS256", use: "sig" }),
        JSON.stringify({ ...priv, kid: TEST_KID, alg: "RS256", use: "sig" }),
        now,
        "RS256",
      ),
      env.DB.prepare(
        `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)`,
      ).bind("u_shared_admin", "Ayesha Admin", "ayesha@shared.pk", now, now),
      env.DB.prepare(
        `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)`,
      ).bind("u_shared_member", "Bilal Member", "bilal@shared.pk", now, now),
      env.DB.prepare(
        `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)`,
      ).bind("u_ent_owner", "Zainab Enterprise", "zainab@ent.pk", now, now),
      env.DB.prepare(
        `INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)`,
      ).bind("org_shared_a", "Shared Distributors", "shared-a", now),
      env.DB.prepare(
        `INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)`,
      ).bind("org_ent_b", "Enterprise Retail Corp", "ent-b", now),
      env.DB.prepare(
        `INSERT INTO "tenants" ("org_id", "tier", "db_binding", "created_at") VALUES (?, ?, ?, ?)`,
      ).bind("org_shared_a", "shared", "HYPERDRIVE", now),
      env.DB.prepare(
        `INSERT INTO "tenants" ("org_id", "tier", "db_binding", "created_at") VALUES (?, ?, ?, ?)`,
      ).bind("org_ent_b", "enterprise", "HYPERDRIVE_ENTERPRISE", now),
      env.DB.prepare(
        `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)`,
      ).bind("m1", "org_shared_a", "u_shared_admin", "admin", now),
      env.DB.prepare(
        `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)`,
      ).bind("m2", "org_shared_a", "u_shared_member", "member", now),
      env.DB.prepare(
        `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)`,
      ).bind("m3", "org_ent_b", "u_ent_owner", "owner", now),
    ]);
  });

  it("validates tenantKey(), tenantObjectName(), and TenantEnvelope helpers", () => {
    const ctx = { orgId: "org_shared_a", userId: "u_shared_admin" };
    expect(tenantKey(ctx, "settings")).toBe("org:org_shared_a:settings");
    expect(tenantObjectName(ctx)).toBe("org:org_shared_a:user:u_shared_admin");
    expect(tenantObjectName(ctx, "org")).toBe("org:org_shared_a");
    expect(createTenantEnvelope(ctx, "req_123")).toEqual({
      orgId: "org_shared_a",
      userId: "u_shared_admin",
      requestId: "req_123",
    });
    expect(() => tenantKey({ orgId: "org:evil" }, "settings")).toThrow();
  });

  it("routes shared-tier and enterprise-tier companies to separate DB bindings", () => {
    const fakeEnv = {
      HYPERDRIVE: { connectionString: "postgres://shared" },
      HYPERDRIVE_ENTERPRISE: { connectionString: "postgres://enterprise" },
    } as unknown as Env;

    const shared = routeTenantConnection(fakeEnv, {
      tier: "shared",
      dbBinding: "HYPERDRIVE",
    });
    const enterprise = routeTenantConnection(fakeEnv, {
      tier: "enterprise",
      dbBinding: "HYPERDRIVE_ENTERPRISE",
    });
    expect(shared.bindingUsed).toBe("HYPERDRIVE");
    expect(shared.connectionString).toBe("postgres://shared");
    expect(enterprise.bindingUsed).toBe("HYPERDRIVE_ENTERPRISE");
    expect(enterprise.connectionString).toBe("postgres://enterprise");
  });

  it("confirms NO tool accepts org_id, orgId, user_id, or userId as input", async () => {
    const token = await mintToken("u_shared_admin", "org_shared_a");
    const res = await callMcp(token, "tools/list");
    expect(res.status).toBe(200);
    const tools = (res.body.result?.tools ?? []) as Array<{
      name: string;
      inputSchema?: { properties?: Record<string, unknown> };
    }>;
    expect(tools.length).toBeGreaterThanOrEqual(10);

    const forbiddenArgs = ["org_id", "orgId", "tenant_id", "tenantId", "user_id", "userId"];
    for (const tool of tools) {
      const props = Object.keys(tool.inputSchema?.properties ?? {});
      for (const bad of forbiddenArgs) {
        expect(props, `Tool ${tool.name} must not accept ${bad}`).not.toContain(bad);
      }
    }
  });

  it("isolates KV-cached company settings between org_shared_a and org_ent_b", async () => {
    const dbStore = new Map<string, { currency: "PKR" | "USD"; fiscal_year_start_month: number; sales_threshold: number; updated_at: string }>();
    const mockQuery = async <T = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<T[]> => {
      const orgId = String(params[0]);
      if (sql.includes("INSERT INTO public.company_settings")) {
        const rec = {
          currency: params[1] as "PKR" | "USD",
          fiscal_year_start_month: Number(params[2]),
          sales_threshold: Number(params[3]),
          updated_at: new Date().toISOString(),
        };
        dbStore.set(orgId, rec);
        return [rec] as T[];
      }
      const existing = dbStore.get(orgId);
      return (existing ? [existing] : []) as T[];
    };

    await updateCompanySettings(env.SETTINGS_KV, mockQuery, { orgId: "org_shared_a" }, {
      currency: "PKR",
      salesThreshold: 10000,
    });
    await updateCompanySettings(env.SETTINGS_KV, mockQuery, { orgId: "org_ent_b" }, {
      currency: "USD",
      salesThreshold: 250000,
    });

    const a = await getCompanySettings(env.SETTINGS_KV, mockQuery, { orgId: "org_shared_a" });
    const b = await getCompanySettings(env.SETTINGS_KV, mockQuery, { orgId: "org_ent_b" });
    expect(a.settings.currency).toBe("PKR");
    expect(a.settings.salesThreshold).toBe(10000);
    expect(b.settings.currency).toBe("USD");
    expect(b.settings.salesThreshold).toBe(250000);
  });

  it("blocks cross-company tokens, demoted admins, and removed members immediately on the next call", async () => {
    // 1. User A forged/claimed Org B in token -> refused with 403 (not a member of org_ent_b)
    const crossCompanyToken = await mintToken("u_shared_admin", "org_ent_b");
    const crossRes = await callMcp(crossCompanyToken, "tools/list");
    expect(crossRes.status).toBe(403);

    // 2. Member cannot call admin tools
    const memberToken = await mintToken("u_shared_member", "org_shared_a");
    const memberInvite = await callMcp(memberToken, "tools/call", {
      name: "invite_member",
      arguments: { email: "new@shared.pk", role: "member" },
    });
    expect(memberInvite.body.result?.isError).toBe(true);
    expect(memberInvite.body.result?.structuredContent?.status).toBe(403);

    // 3. Admin removes Bilal (two-step sealed confirmation) -> Bilal's still-unexpired JWT is refused with 403!
    const adminToken = await mintToken("u_shared_admin", "org_shared_a");
    const removePrompt = await callMcp(adminToken, "tools/call", {
      name: "remove_member",
      arguments: { email: "bilal@shared.pk" },
    });
    expect(removePrompt.body.result?.structuredContent?.status).toBe("input_required");
    const confirmationToken = String(
      removePrompt.body.result?.structuredContent?.confirmationToken ?? "",
    );
    expect(confirmationToken.length).toBeGreaterThan(20);

    const removeRes = await callMcp(adminToken, "tools/call", {
      name: "remove_member",
      arguments: {
        email: "bilal@shared.pk",
        confirmationToken,
        confirmText: "bilal@shared.pk",
      },
    });
    expect(removeRes.body.result?.isError).toBeFalsy();

    const afterRemoval = await callMcp(memberToken, "tools/list");
    expect(afterRemoval.status).toBe(403);

    // 4. Demote Ayesha from admin to member in D1 -> next admin tool call immediately fails with 403!
    await env.DB.prepare(
      `UPDATE "member" SET "role" = 'member' WHERE "userId" = 'u_shared_admin'`,
    ).run();
    const afterDemotion = await callMcp(adminToken, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    expect(afterDemotion.body.result?.isError).toBe(true);
    expect(afterDemotion.body.result?.structuredContent?.status).toBe(403);
  });
});
