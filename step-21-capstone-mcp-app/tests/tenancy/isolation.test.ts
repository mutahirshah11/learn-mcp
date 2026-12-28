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
const TEST_KID = "test-key-step-21";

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

async function mintToken(
  sub: string,
  orgId: string,
  overrides: { aud?: string; expOffsetSec?: number } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(
    JSON.stringify({ alg: "RS256", typ: "JWT", kid: TEST_KID }),
  );
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: "https://example.com/api/auth",
      aud: overrides.aud ?? "https://example.com/mcp",
      sub,
      azp: "test-mcp-client",
      org_id: orgId,
      scope: "openid profile email",
      iat: now,
      exp: now + (overrides.expOffsetSec ?? 3600),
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
      : text
        ? JSON.parse(text)
        : {};
  return { status: res.status, body };
}

describe("Step 21 Capstone: End-to-End Multi-Tenant Isolation & Auth Suite", () => {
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
      ).bind("u_tariq_mgr", "Tariq Mahmood", "tariq@alnoor.pk", now, now),
      env.DB.prepare(
        `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)`,
      ).bind("u_bilal_clerk", "Bilal Ahmed", "bilal@alnoor.pk", now, now),
      env.DB.prepare(
        `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)`,
      ).bind("u_beta_owner", "Zainab Beta", "zainab@beta.pk", now, now),
      env.DB.prepare(
        `INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)`,
      ).bind("org_7e6d8b8779bc", "Al-Noor Wholesale", "al-noor", now),
      env.DB.prepare(
        `INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)`,
      ).bind("org_beta_distributors", "Beta Distributors", "beta-dist", now),
      env.DB.prepare(
        `INSERT INTO "tenants" ("org_id", "tier", "db_binding", "created_at") VALUES (?, ?, ?, ?)`,
      ).bind("org_7e6d8b8779bc", "shared", "HYPERDRIVE", now),
      env.DB.prepare(
        `INSERT INTO "tenants" ("org_id", "tier", "db_binding", "created_at") VALUES (?, ?, ?, ?)`,
      ).bind("org_beta_distributors", "enterprise", "HYPERDRIVE_ENTERPRISE", now),
      env.DB.prepare(
        `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)`,
      ).bind("m_tariq", "org_7e6d8b8779bc", "u_tariq_mgr", "admin", now),
      env.DB.prepare(
        `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)`,
      ).bind("m_bilal", "org_7e6d8b8779bc", "u_bilal_clerk", "member", now),
      env.DB.prepare(
        `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)`,
      ).bind("m_zainab", "org_beta_distributors", "u_beta_owner", "owner", now),
    ]);
  });

  it("prefixes every KV key with org:<orgId> and separates companies cleanly", () => {
    const keyA = tenantKey({ orgId: "org_7e6d8b8779bc" }, "settings");
    const keyB = tenantKey({ orgId: "org_beta_distributors" }, "settings");
    expect(keyA).toBe("org:org_7e6d8b8779bc:settings");
    expect(keyB).toBe("org:org_beta_distributors:settings");
    expect(keyA).not.toBe(keyB);
  });

  it("prefixes Durable Object names with org:<orgId>:user:<userId>", () => {
    const objA = tenantObjectName({ orgId: "org_a", userId: "u_1" }, "user");
    const objB = tenantObjectName({ orgId: "org_b", userId: "u_1" }, "user");
    expect(objA).toBe("org:org_a:user:u_1");
    expect(objB).toBe("org:org_b:user:u_1");
    expect(objA).not.toBe(objB);
  });

  it("rejects separator injection and path traversal in tenant key segments", () => {
    expect(() => tenantKey({ orgId: "org_a:org_b" }, "settings")).toThrow();
    expect(() => tenantKey({ orgId: "org_a" }, "../other")).toThrow();
    expect(() =>
      createTenantEnvelope({ orgId: "org_a", userId: "user:evil" }),
    ).toThrow();
  });

  it("routes shared-tier and enterprise-tier companies to separate DB bindings", () => {
    const fakeEnv = {
      HYPERDRIVE: { connectionString: "postgres://shared-inventory" },
      HYPERDRIVE_ENTERPRISE: { connectionString: "postgres://enterprise-inventory" },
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
    expect(shared.connectionString).toBe("postgres://shared-inventory");
    expect(enterprise.bindingUsed).toBe("HYPERDRIVE_ENTERPRISE");
    expect(enterprise.connectionString).toBe("postgres://enterprise-inventory");
  });

  it("registers all 23 Stockroom Inventory tools and forbids org_id/user_id inputs on every tool", async () => {
    const token = await mintToken("u_tariq_mgr", "org_7e6d8b8779bc");
    const res = await callMcp(token, "tools/list");
    expect(res.status).toBe(200);
    const tools = (res.body.result?.tools ?? []) as Array<{
      name: string;
      inputSchema?: { properties?: Record<string, unknown> };
    }>;
    expect(tools.length).toBe(23);

    const names = tools.map((t) => t.name);
    expect(names).toContain("list_stock");
    expect(names).toContain("list_stock_movements");
    expect(names).toContain("get_inventory_dashboard");
    expect(names).toContain("approve_purchase_order");
    expect(names).toContain("receive_delivery");
    expect(names).toContain("cancel_purchase_order");

    const forbiddenArgs = [
      "org_id",
      "orgId",
      "organization_id",
      "organizationId",
      "tenant_id",
      "tenantId",
      "user_id",
      "userId",
    ];
    for (const tool of tools) {
      const props = Object.keys(tool.inputSchema?.properties ?? {});
      for (const bad of forbiddenArgs) {
        expect(props, `Tool ${tool.name} must never accept ${bad}`).not.toContain(bad);
      }
    }
  });

  it("rejects wrong-audience tokens (RFC 8707) and expired tokens with HTTP 401", async () => {
    const wrongAud = await mintToken("u_tariq_mgr", "org_7e6d8b8779bc", {
      aud: "https://other-service.example.com/mcp",
    });
    const resAud = await callMcp(wrongAud, "tools/list");
    expect(resAud.status).toBe(401);

    const expired = await mintToken("u_tariq_mgr", "org_7e6d8b8779bc", {
      expOffsetSec: -60,
    });
    const resExp = await callMcp(expired, "tools/list");
    expect(resExp.status).toBe(401);
  });

  it("blocks cross-company tokens with HTTP 403 when caller is not a member of claimed org", async () => {
    const forgedCrossOrg = await mintToken("u_tariq_mgr", "org_beta_distributors");
    const res = await callMcp(forgedCrossOrg, "tools/list");
    expect(res.status).toBe(403);
  });

  it("isolates KV-cached company settings between Al-Noor Wholesale and Beta Distributors", async () => {
    await updateCompanySettings(
      env.SETTINGS_KV,
      { orgId: "org_7e6d8b8779bc" },
      { currency: "PKR", timezone: "Asia/Karachi", poApprovalThreshold: 500 },
    );
    await updateCompanySettings(
      env.SETTINGS_KV,
      { orgId: "org_beta_distributors" },
      { currency: "USD", timezone: "Asia/Dubai", poApprovalThreshold: 2000 },
    );

    const a = await getCompanySettings(env.SETTINGS_KV, { orgId: "org_7e6d8b8779bc" });
    const b = await getCompanySettings(env.SETTINGS_KV, { orgId: "org_beta_distributors" });
    expect(a.currency).toBe("PKR");
    expect(a.poApprovalThreshold).toBe(500);
    expect(b.currency).toBe("USD");
    expect(b.poApprovalThreshold).toBe(2000);
  });

  it("prevents clerk (member role) from running manager-only tools via live MCP calls", async () => {
    const clerkToken = await mintToken("u_bilal_clerk", "org_7e6d8b8779bc");

    for (const restrictedCall of [
      { name: "approve_purchase_order", arguments: { poNumber: "PO-2026-003" } },
      { name: "cancel_purchase_order", arguments: { poNumber: "PO-2026-003" } },
      { name: "update_reorder_playbook", arguments: { contentMd: "# Hacked playbook rules" } },
      { name: "update_company_settings", arguments: { currency: "EUR" } },
    ]) {
      const res = await callMcp(clerkToken, "tools/call", restrictedCall);
      expect(res.status).toBe(200);
      expect(res.body.result?.isError).toBe(true);
    }
  });

  it("allows clerk to manage own PO draft while isolating draft from another company", async () => {
    const clerkToken = await mintToken("u_bilal_clerk", "org_7e6d8b8779bc");
    const betaToken = await mintToken("u_beta_owner", "org_beta_distributors");

    const viewClerk = await callMcp(clerkToken, "tools/call", {
      name: "view_po_draft",
      arguments: {},
    });
    expect(viewClerk.status).toBe(200);
    expect(viewClerk.body.result?.structuredContent?.company).toBe("Al-Noor Wholesale");

    const viewBeta = await callMcp(betaToken, "tools/call", {
      name: "view_po_draft",
      arguments: {},
    });
    expect(viewBeta.status).toBe(200);
    expect(viewBeta.body.result?.structuredContent?.company).toBe("Beta Distributors");
  });

  it("immediately enforces live D1 admin demotion and member removal on the very next request", async () => {
    const adminToken = await mintToken("u_tariq_mgr", "org_7e6d8b8779bc");
    const clerkToken = await mintToken("u_bilal_clerk", "org_7e6d8b8779bc");

    // Admin can update settings before demotion
    const okUpdate = await callMcp(adminToken, "tools/call", {
      name: "update_company_settings",
      arguments: { currency: "PKR" },
    });
    expect(okUpdate.body.result?.isError).toBeFalsy();

    // Demote Tariq in D1 -> same unexpired JWT immediately loses admin authority
    await env.DB.prepare(
      `UPDATE "member" SET "role" = 'member' WHERE "id" = 'm_tariq'`,
    ).run();
    const deniedAfterDemotion = await callMcp(adminToken, "tools/call", {
      name: "update_company_settings",
      arguments: { currency: "USD" },
    });
    expect(deniedAfterDemotion.body.result?.isError).toBe(true);

    // Remove Bilal from D1 -> Bilal's unexpired JWT immediately fails with 403
    await env.DB.prepare(`DELETE FROM "member" WHERE "id" = 'm_bilal'`).run();
    const afterRemoval = await callMcp(clerkToken, "tools/list");
    expect(afterRemoval.status).toBe(403);
  });
});
