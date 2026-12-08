import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import authMigration from "../migrations/0001_better_auth.sql?raw";
import tenantMigration from "../migrations/0002_tenant_registry.sql?raw";
import type { SqlQueryFn } from "../src/db.js";
import type { TenantContext } from "../src/tenant.js";
import {
  cancelMcpTask,
  getMcpTask,
  isLargeReportRange,
  updateMcpTaskInput,
} from "../src/tasks.js";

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

function makeCtx(orgId: string, userId: string): TenantContext {
  return {
    orgId,
    orgName: `Org ${orgId}`,
    userId,
    userEmail: `${userId}@stockroom.test`,
    userName: userId,
    role: "admin",
    tier: "shared",
    dbBinding: "HYPERDRIVE",
  };
}

describe("Step 14: MCP Tasks backed by Cloudflare Workflows", () => {
  it("flags date ranges > 366 days as large reports requiring input_required confirmation", () => {
    expect(isLargeReportRange("2026-01-01", "2026-12-31")).toBe(false);
    expect(isLargeReportRange("2025-01-01", "2026-06-30")).toBe(true);
  });

  it("refuses another company's taskId on tasks/get and tasks/cancel, and terminates the Workflow on valid cancel", async () => {
    const store = new Map<string, Record<string, unknown>>();
    store.set("org_a:tsk_alpha01", {
      run_id: "tsk_alpha01",
      org_id: "org_a",
      user_id: "u_a",
      start_date: "2026-01-01",
      end_date: "2026-12-31",
      status: "running",
      current_step: "reading_orders",
      progress_percent: 30,
      summary_json: null,
      approved_by_user_id: null,
      published_at: null,
      refusal_reason: null,
      error_message: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const mockQuery: SqlQueryFn = async <T = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<T[]> => {
      const key = `${params[0]}:${params[1]}`;
      const row = store.get(key);
      if (sql.includes("UPDATE public.sales_reports") && row) {
        row.status = "cancelled";
        row.current_step = "cancelled";
        row.refusal_reason = params[2];
        return [] as T[];
      }
      return (row ? [row] : []) as T[];
    };

    const runWithTenant = (async (
      _env: Env,
      _ctx: unknown,
      fn: (q: SqlQueryFn) => Promise<unknown>,
    ) => fn(mockQuery)) as unknown as typeof import("../src/db.js").forTenant;

    const terminatedIds: string[] = [];
    const terminateWorkflow = async (id: string) => {
      terminatedIds.push(id);
    };

    // Company B cannot view or cancel Company A's task
    const crossGet = await getMcpTask(env, makeCtx("org_b", "u_b"), "tsk_alpha01", {
      runWithTenant,
    });
    expect(crossGet).toBeNull();

    const crossCancel = await cancelMcpTask(
      env,
      makeCtx("org_b", "u_b"),
      "tsk_alpha01",
      "Attempted cross-tenant cancel",
      { runWithTenant, terminateWorkflow },
    );
    expect(crossCancel.ok).toBe(false);
    expect(terminatedIds).toHaveLength(0);

    // Company A cancels its own task -> Workflow terminated + status cancelled
    const ownCancel = await cancelMcpTask(
      env,
      makeCtx("org_a", "u_a"),
      "tsk_alpha01",
      "Cancelled by owner",
      { runWithTenant, terminateWorkflow },
    );
    expect(ownCancel.ok).toBe(true);
    if (ownCancel.ok) {
      expect(ownCancel.task.status).toBe("cancelled");
    }
    expect(terminatedIds).toEqual(["tsk_alpha01"]);
  });

  it("cancels a task waiting in input_required if the starter was removed from the company (Authority at run time)", async () => {
    await applyAuthSchema(env.DB);
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT OR REPLACE INTO "organization" (id, name, slug, createdAt)
       VALUES ('org_t14', 'Tasks Co', 'tasks-co', ?)`,
    )
      .bind(now)
      .run();
    await env.DB.prepare(
      `INSERT OR REPLACE INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES ('u_t14', 'Task Rep', 'rep@t14.test', 1, ?, ?)`,
    )
      .bind(now, now)
      .run();
    await env.DB.prepare(
      `INSERT OR REPLACE INTO "member" (id, organizationId, userId, role, createdAt)
       VALUES ('m_t14', 'org_t14', 'u_t14', 'member', ?)`,
    )
      .bind(now)
      .run();

    const store = new Map<string, Record<string, unknown>>();
    store.set("org_t14:tsk_big01", {
      run_id: "tsk_big01",
      org_id: "org_t14",
      user_id: "u_t14",
      start_date: "2024-01-01",
      end_date: "2026-06-30",
      status: "input_required",
      current_step: "awaiting_size_confirmation",
      progress_percent: 5,
      summary_json: null,
      approved_by_user_id: null,
      published_at: null,
      refusal_reason: null,
      error_message: null,
      created_at: now,
      updated_at: now,
    });

    const mockQuery: SqlQueryFn = async <T = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<T[]> => {
      const key = `${params[0]}:${params[1]}`;
      const row = store.get(key);
      if (sql.includes("UPDATE public.sales_reports") && row) {
        if (sql.includes("status = 'cancelled'")) {
          row.status = "cancelled";
          row.refusal_reason = params[2];
        } else {
          row.status = "running";
        }
        return [] as T[];
      }
      return (row ? [row] : []) as T[];
    };

    const runWithTenant = (async (
      _env: Env,
      _ctx: unknown,
      fn: (q: SqlQueryFn) => Promise<unknown>,
    ) => fn(mockQuery)) as unknown as typeof import("../src/db.js").forTenant;

    // Confirm tasks/get exposes input_required elicitation form
    const waiting = await getMcpTask(env, makeCtx("org_t14", "u_t14"), "tsk_big01", {
      runWithTenant,
    });
    expect(waiting?.status).toBe("input_required");
    expect(waiting?.elicitation?.mode).toBe("form");

    // Remove the user while the task waits in input_required
    await env.DB.prepare(`DELETE FROM "member" WHERE id = 'm_t14'`).run();

    const terminated: string[] = [];
    const resumed: string[] = [];

    const updateRes = await updateMcpTaskInput(
      env,
      makeCtx("org_t14", "u_t14"),
      "tsk_big01",
      { confirm: true },
      {
        runWithTenant,
        terminateWorkflow: async (id) => {
          terminated.push(id);
        },
        sendWorkflowEvent: async (id) => {
          resumed.push(id);
        },
      },
    );

    expect(updateRes.ok).toBe(true);
    if (updateRes.ok) {
      expect(updateRes.task.status).toBe("cancelled");
      expect(updateRes.task.statusMessage).toContain("no longer a member");
    }
    expect(terminated).toEqual(["tsk_big01"]);
    expect(resumed).toHaveLength(0);
  });
});
