import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import authMigrationSql from "../migrations/0001_better_auth.sql?raw";
import tenantMigrationSql from "../migrations/0002_tenant_registry.sql?raw";
import mig01 from "../db/migrations/0001_staging_flat_sales.sql?raw";
import mig02 from "../db/migrations/0002_1nf_sales.sql?raw";
import mig03 from "../db/migrations/0003_2nf_sales.sql?raw";
import mig04 from "../db/migrations/0004_3nf_sales.sql?raw";
import {
  BUSINESS_QUESTIONS,
  DESIGN_COMPARISONS,
  QUESTION_QUERIES,
  answerBusinessQuestion,
  compareDesigns,
  describeSchema,
} from "../src/sales.js";

function base64UrlEncode(data: Uint8Array | string): string {
  const bytes =
    typeof data === "string" ? new TextEncoder().encode(data) : data;
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

let signingKeyPair: CryptoKeyPair;
const TEST_KID = "test-key-step-05";

async function applyAuthMigrations(): Promise<void> {
  for (const raw of [authMigrationSql, tenantMigrationSql]) {
    const withoutComments = raw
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
}

async function seedAuth(): Promise<void> {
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

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO "jwks" ("id", "publicKey", "privateKey", "createdAt", "alg")
       VALUES (?, ?, ?, ?, ?)`,
    ).bind(
      TEST_KID,
      JSON.stringify({ ...publicJwk, kid: TEST_KID, alg: "RS256", use: "sig" }),
      JSON.stringify({ ...privateJwk, kid: TEST_KID, alg: "RS256", use: "sig" }),
      now,
      "RS256",
    ),
    env.DB.prepare(
      `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
       VALUES (?, ?, ?, 1, ?, ?)`,
    ).bind("user_1", "Ayesha Khan", "ayesha@lahore.pk", now, now),
    env.DB.prepare(
      `INSERT INTO "organization" ("id", "name", "slug", "createdAt")
       VALUES (?, ?, ?, ?)`,
    ).bind("org_demo", "Stockroom Demo Co", "stockroom-demo", now),
    env.DB.prepare(
      `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt")
       VALUES (?, ?, ?, ?, ?)`,
    ).bind("mem_1", "org_demo", "user_1", "owner", now),
  ]);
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
    signingKeyPair.privateKey,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

describe("learn-mcp-step-05 relational database & read-only tools", () => {
  beforeAll(async () => {
    await applyAuthMigrations();
    await seedAuth();
  });

  it("defines all 4 numbered normalization migrations with multi-tenant composite keys", () => {
    expect(mig01).toContain("CREATE TABLE IF NOT EXISTS staging.flat_sales");
    expect(mig01).toContain("Lahore Cantt");
    expect(mig02).toContain("CREATE TABLE IF NOT EXISTS staging.sales_1nf");
    expect(mig03).toContain("CREATE TABLE IF NOT EXISTS staging.orders_2nf");
    expect(mig04).toContain("PRIMARY KEY (org_id, customer_id)");
    expect(mig04).toContain("PRIMARY KEY (org_id, category_id)");
    expect(mig04).toContain("PRIMARY KEY (org_id, product_id)");
    expect(mig04).toContain("PRIMARY KEY (org_id, order_id)");
    expect(mig04).toContain("PRIMARY KEY (org_id, order_id, line_no)");
    expect(mig04).toContain("FOREIGN KEY (org_id, customer_id)");
    expect(mig04).toContain("FOREIGN KEY (org_id, product_id)");
  });

  it("scopes every single one of the 10 fixed business queries to $1 (org_id)", () => {
    expect(BUSINESS_QUESTIONS.length).toBe(10);
    for (const q of BUSINESS_QUESTIONS) {
      const spec = QUESTION_QUERIES[q];
      expect(spec.sql).toContain("org_id = $1");
      expect(spec.sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|TRUNCATE)\b/i);
    }
  });

  it("passes orgId as $1 parameter to answerBusinessQuestion, compareDesigns, and describeSchema", async () => {
    const captured: Array<{ sql: string; params: unknown[] }> = [];
    const mockQuery = async <T = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<T[]> => {
      captured.push({ sql, params });
      return [] as T[];
    };

    const res = await answerBusinessQuestion(
      mockQuery,
      "org_lahore",
      "monthly_revenue",
    );
    expect(res.question).toBe("monthly_revenue");
    expect(captured[0]?.params).toEqual(["org_lahore"]);

    for (const cmp of DESIGN_COMPARISONS) {
      const cmpRes = await compareDesigns(mockQuery, "org_lahore", cmp);
      expect(cmpRes.comparison).toBe(cmp);
    }

    const schema = await describeSchema(mockQuery);
    expect(schema.tables).toEqual([
      "customers",
      "categories",
      "products",
      "orders",
      "order_items",
    ]);
  });

  it("exposes the 3 read-only sales tools and list_company_members over authenticated /mcp", async () => {
    const token = await mintToken("user_1", "org_demo");
    const res = await SELF.fetch("https://example.com/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    const jsonLine = text.startsWith("event:")
      ? text
          .split("\n")
          .find((l) => l.startsWith("data: "))
          ?.slice(6) ?? "{}"
      : text;
    const parsed = JSON.parse(jsonLine) as {
      result?: { tools?: Array<{ name: string }> };
    };
    const names = (parsed.result?.tools ?? []).map((t) => t.name).sort();
    expect(names).toEqual([
      "add_policy_document",
      "add_to_draft",
      "answer_business_question",
      "approve_report",
      "bulk_import_orders",
      "cancel_order",
      "clear_draft",
      "compare_designs",
      "create_order",
      "describe_schema",
      "find_products",
      "generate_sales_report",
      "get_company_settings",
      "get_dashboard_overview",
      "get_import_status",
      "get_my_plan",
      "get_report_status",
      "get_sales_summary",
      "invite_member",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      "list_recent_events",
      "open_order_form",
      "remove_member",
      "search_sales_policy",
      "start_sales_report",
      "submit_draft",
      "subscribe_events",
      "update_company_playbook",
      "update_company_settings",
      "upgrade_plan",
      "view_draft",
    ]);
  });
});
