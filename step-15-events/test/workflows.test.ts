import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import authMigration from "../migrations/0001_better_auth.sql?raw";
import tenantMigration from "../migrations/0002_tenant_registry.sql?raw";
import reportsMigration from "../db/migrations/0010_sales_reports.sql?raw";
import type { SqlQueryFn } from "../src/db.js";
import {
  getSalesReportRecord,
  verifyAndPublishReport,
} from "../src/workflows.js";

async function applyAuthSchema(db: D1Database) {
  for (const sql of [authMigration, tenantMigration]) {
    const statements = sql
      .split(";")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    for (const stmt of statements) {
      await db.prepare(stmt).run();
    }
  }
}

describe("Step 13: Durable Jobs with Cloudflare Workflows", () => {
  it("forces RLS and revokes TRUNCATE in 0010_sales_reports.sql", () => {
    expect(reportsMigration).toContain(
      "ALTER TABLE public.sales_reports ENABLE ROW LEVEL SECURITY",
    );
    expect(reportsMigration).toContain(
      "ALTER TABLE public.sales_reports FORCE  ROW LEVEL SECURITY",
    );
    expect(reportsMigration).toContain(
      "REVOKE TRUNCATE ON public.sales_reports",
    );
  });

  it("refuses to publish when the approver is demoted to member between approval and publish (Authority at run time)", async () => {
    await applyAuthSchema(env.DB);
    const now = new Date().toISOString();

    await env.DB.prepare(
      `INSERT OR REPLACE INTO "organization" (id, name, slug, createdAt)
       VALUES ('org_wf', 'Workflow Co', 'workflow-co', ?)`,
    )
      .bind(now)
      .run();
    await env.DB.prepare(
      `INSERT OR REPLACE INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES ('u_starter', 'Rep', 'rep@wf.test', 1, ?, ?),
              ('u_approver', 'Mgr', 'mgr@wf.test', 1, ?, ?)`,
    )
      .bind(now, now, now, now)
      .run();
    await env.DB.prepare(
      `INSERT OR REPLACE INTO "member" (id, organizationId, userId, role, createdAt)
       VALUES ('m_starter', 'org_wf', 'u_starter', 'member', ?),
              ('m_approver', 'org_wf', 'u_approver', 'admin', ?)`,
    )
      .bind(now, now)
      .run();

    const reports = new Map<
      string,
      { status: string; refusal_reason: string | null; published_at: string | null }
    >();
    reports.set("org_wf:rpt_001", {
      status: "awaiting_approval",
      refusal_reason: null,
      published_at: null,
    });

    const mockQuery: SqlQueryFn = async <T = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<T[]> => {
      const key = `${params[0]}:${params[1]}`;
      const row = reports.get(key);
      if (sql.includes("status = 'refused'") && row) {
        row.status = "refused";
        row.refusal_reason = String(params[2]);
      } else if (sql.includes("status = 'published'") && row) {
        row.status = "published";
        row.published_at = new Date().toISOString();
      }
      return [] as T[];
    };

    const runWithTenant = (async (
      _env: Env,
      _ctx: unknown,
      fn: (q: SqlQueryFn) => Promise<unknown>,
    ) => fn(mockQuery)) as unknown as typeof import("../src/db.js").forTenant;

    // Demote approver from admin -> member right before the publish step runs
    await env.DB.prepare(
      `UPDATE "member" SET role = 'member' WHERE id = 'm_approver'`,
    ).run();

    const result = await verifyAndPublishReport(
      env,
      {
        envelope: { orgId: "org_wf", userId: "u_starter", requestId: "req_wf_1" },
        runId: "rpt_001",
        approverUserId: "u_approver",
        approverOrgId: "org_wf",
      },
      { runWithTenant },
    );

    expect(result.published).toBe(false);
    expect(result.status).toBe("refused");
    expect(result.reason).toContain("member");
    expect(reports.get("org_wf:rpt_001")?.status).toBe("refused");
    expect(reports.get("org_wf:rpt_001")?.published_at).toBeNull();
  });

  it("refuses cross-company approval and cross-company status lookup", async () => {
    const reports = new Map<string, { org_id: string; run_id: string }>();
    reports.set("org_a:rpt_alpha", { org_id: "org_a", run_id: "rpt_alpha" });

    const mockQuery: SqlQueryFn = async <T = Record<string, unknown>>(
      _sql: string,
      params: unknown[] = [],
    ): Promise<T[]> => {
      const key = `${params[0]}:${params[1]}`;
      const row = reports.get(key);
      return (row ? [row] : []) as T[];
    };

    const crossLookup = await getSalesReportRecord(mockQuery, "org_b", "rpt_alpha");
    expect(crossLookup).toBeNull();

    const runWithTenant = (async (
      _env: Env,
      _ctx: unknown,
      fn: (q: SqlQueryFn) => Promise<unknown>,
    ) => fn(mockQuery)) as unknown as typeof import("../src/db.js").forTenant;

    const crossApproval = await verifyAndPublishReport(
      env,
      {
        envelope: { orgId: "org_a", userId: "u_a", requestId: "req_1" },
        runId: "rpt_alpha",
        approverUserId: "u_b_admin",
        approverOrgId: "org_b",
      },
      { runWithTenant },
    );
    expect(crossApproval.published).toBe(false);
    expect(crossApproval.status).toBe("refused");
    expect(crossApproval.reason).toContain("Cross-company");
  });
});
