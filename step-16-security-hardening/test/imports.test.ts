import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import authMigration from "../migrations/0001_better_auth.sql?raw";
import tenantMigration from "../migrations/0002_tenant_registry.sql?raw";
import importsMigration from "../db/migrations/0009_bulk_imports.sql?raw";
import type { SqlQueryFn } from "../src/db.js";
import {
  IMPORT_BATCH_SIZE,
  chunkImportRows,
  parseCsvForImport,
  processImportBatchMessage,
  processImportBatchWithQuery,
  type ImportQueueMessage,
} from "../src/imports.js";

function createInMemoryImportDb() {
  const imports = new Map<
    string,
    {
      org_id: string;
      import_id: string;
      user_id: string;
      status: string;
      total_rows: number;
      rows_done: number;
      rows_failed: number;
      refusal_reason: string | null;
    }
  >();
  const importRows = new Map<
    string,
    { status: string; order_id: string | null; error_reason: string | null }
  >();
  const orders = new Map<string, { customer_id: string; order_date: string }>();
  const validCustomers = new Set(["org_a:CUST-1", "org_b:CUST-B1"]);
  const validProducts = new Map<string, { product_id: string; unit_price: number }>([
    ["org_a:SKU-1", { product_id: "PROD-1", unit_price: 25 }],
    ["org_b:SKU-B1", { product_id: "PROD-B1", unit_price: 50 }],
  ]);

  const query: SqlQueryFn = async <T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T[]> => {
    if (sql.includes("FROM public.imports")) {
      const key = `${params[0]}:${params[1]}`;
      const row = imports.get(key);
      return (row ? [row] : []) as T[];
    }
    if (sql.includes("FROM public.import_rows") && sql.includes("COUNT(*)")) {
      const prefix = `${params[0]}:${params[1]}:`;
      let done = 0;
      let failed = 0;
      for (const [k, v] of importRows.entries()) {
        if (k.startsWith(prefix)) {
          if (v.status === "imported") done++;
          else failed++;
        }
      }
      return [{ done_count: done, failed_count: failed }] as T[];
    }
    if (sql.includes("FROM public.import_rows")) {
      const key = `${params[0]}:${params[1]}:${params[2]}`;
      const row = importRows.get(key);
      return (row ? [row] : []) as T[];
    }
    if (sql.includes("FROM public.customers")) {
      const key = `${params[0]}:${params[1]}`;
      return (validCustomers.has(key) ? [{ customer_id: String(params[1]) }] : []) as T[];
    }
    if (sql.includes("FROM public.products")) {
      const key = `${params[0]}:${params[1]}`;
      const prod = validProducts.get(key);
      return (prod ? [prod] : []) as T[];
    }
    if (sql.includes("INSERT INTO public.orders")) {
      const key = `${params[0]}:${params[1]}`;
      if (!orders.has(key)) {
        orders.set(key, {
          customer_id: String(params[2]),
          order_date: String(params[3]),
        });
      }
      return [] as T[];
    }
    if (sql.includes("INSERT INTO public.order_items")) {
      return [] as T[];
    }
    if (sql.includes("INSERT INTO public.import_rows")) {
      const key = `${params[0]}:${params[1]}:${params[2]}`;
      if (!importRows.has(key)) {
        const isFailed = sql.includes("'failed'");
        importRows.set(key, {
          status: isFailed ? "failed" : "imported",
          order_id: isFailed ? null : String(params[3]),
          error_reason: isFailed ? String(params[3]) : null,
        });
      }
      return [] as T[];
    }
    if (sql.includes("UPDATE public.imports") && sql.includes("status = 'refused'")) {
      const key = `${params[0]}:${params[1]}`;
      const imp = imports.get(key);
      if (imp) {
        imp.status = "refused";
        imp.refusal_reason = String(params[2]);
      }
      return [] as T[];
    }
    if (sql.includes("UPDATE public.imports")) {
      const key = `${params[0]}:${params[1]}`;
      const imp = imports.get(key);
      if (imp && imp.status !== "refused") {
        imp.rows_done = Number(params[2]);
        imp.rows_failed = Number(params[3]);
        imp.status = String(params[4]);
      }
      return [] as T[];
    }
    return [] as T[];
  };

  return { imports, importRows, orders, query };
}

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

describe("Step 12: Background Bulk Imports with Cloudflare Queues", () => {
  it("forces RLS and revokes TRUNCATE in 0009_bulk_imports.sql", () => {
    expect(importsMigration).toContain(
      "ALTER TABLE public.imports ENABLE ROW LEVEL SECURITY",
    );
    expect(importsMigration).toContain(
      "ALTER TABLE public.imports FORCE  ROW LEVEL SECURITY",
    );
    expect(importsMigration).toContain(
      "ALTER TABLE public.import_rows ENABLE ROW LEVEL SECURITY",
    );
    expect(importsMigration).toContain(
      "ALTER TABLE public.import_rows FORCE  ROW LEVEL SECURITY",
    );
    expect(importsMigration).toContain(
      "REVOKE TRUNCATE ON public.imports, public.import_rows",
    );
  });

  it("validates CSV headers and splits rows into 50-row batches", () => {
    const rows = Array.from(
      { length: 65 },
      (_, i) => `CUST-1,2026-01-${String((i % 28) + 1).padStart(2, "0")},SKU-1,2`,
    );
    const csv = `customer_id,order_date,sku,quantity\n${rows.join("\n")}`;
    const parsed = parseCsvForImport(csv);
    expect(parsed).toHaveLength(65);

    const batches = chunkImportRows(parsed);
    expect(batches).toHaveLength(2);
    expect(batches[0]).toHaveLength(IMPORT_BATCH_SIZE);
    expect(batches[1]).toHaveLength(15);

    expect(() => parseCsvForImport("wrong,header\n1,2")).toThrow(/Invalid CSV header/);
  });

  it("processes valid and invalid rows idempotently on retry and blocks cross-company writes", async () => {
    const db = createInMemoryImportDb();
    db.imports.set("org_a:imp_test0001", {
      org_id: "org_a",
      import_id: "imp_test0001",
      user_id: "user_a",
      status: "queued",
      total_rows: 2,
      rows_done: 0,
      rows_failed: 0,
      refusal_reason: null,
    });

    const msg: ImportQueueMessage = {
      envelope: { orgId: "org_a", userId: "user_a", requestId: "req_1" },
      importId: "imp_test0001",
      batchIndex: 0,
      totalBatches: 1,
      rows: [
        { rowNumber: 1, customerId: "CUST-1", orderDate: "2026-03-01", sku: "SKU-1", quantityRaw: "3" },
        { rowNumber: 2, customerId: "CUST-1", orderDate: "bad-date", sku: "SKU-1", quantityRaw: "1" },
      ],
    };

    const first = await processImportBatchWithQuery(
      db.query,
      { orgId: "org_a", userId: "user_a" },
      msg,
    );
    expect(first.outcome).toBe("processed");
    expect(first.rowsImported).toBe(1);
    expect(first.rowsFailed).toBe(1);
    expect(db.orders.size).toBe(1);
    expect(db.imports.get("org_a:imp_test0001")?.status).toBe("completed_with_errors");

    // Replaying the exact same batch message (at-least-once delivery) creates zero duplicates
    const retry = await processImportBatchWithQuery(
      db.query,
      { orgId: "org_a", userId: "user_a" },
      msg,
    );
    expect(retry.rowsImported).toBe(0);
    expect(retry.rowsSkippedIdempotent).toBe(2);
    expect(db.orders.size).toBe(1);

    // Cross-company attempt against org_a's import returns not_found and writes nothing
    const crossTenant = await processImportBatchWithQuery(
      db.query,
      { orgId: "org_b", userId: "user_b" },
      msg,
    );
    expect(crossTenant.outcome).toBe("not_found");
  });

  it("refuses remaining batches when the user is removed from the company mid-import (Authority at run time)", async () => {
    await applyAuthSchema(env.DB);
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT OR REPLACE INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES ('u_mid', 'Mid Rep', 'mid@stockroom.test', 1, ?, ?)`,
    )
      .bind(now, now)
      .run();
    await env.DB.prepare(
      `INSERT OR REPLACE INTO "organization" (id, name, slug, createdAt)
       VALUES ('org_a', 'Alpha Co', 'alpha-co', ?)`,
    )
      .bind(now)
      .run();
    await env.DB.prepare(
      `INSERT OR REPLACE INTO "member" (id, organizationId, userId, role, createdAt)
       VALUES ('mem_mid', 'org_a', 'u_mid', 'member', ?)`,
    )
      .bind(now)
      .run();

    const db = createInMemoryImportDb();
    db.imports.set("org_a:imp_mid0001", {
      org_id: "org_a",
      import_id: "imp_mid0001",
      user_id: "u_mid",
      status: "queued",
      total_rows: 2,
      rows_done: 0,
      rows_failed: 0,
      refusal_reason: null,
    });

    const runWithTenant = (async (
      _env: Env,
      _ctx: unknown,
      fn: (q: SqlQueryFn) => Promise<unknown>,
    ) => fn(db.query)) as unknown as typeof import("../src/db.js").forTenant;

    // Batch 1 succeeds while user is still an active member
    const b1 = await processImportBatchMessage(
      env,
      {
        envelope: { orgId: "org_a", userId: "u_mid", requestId: "req_b1" },
        importId: "imp_mid0001",
        batchIndex: 0,
        totalBatches: 2,
        rows: [
          { rowNumber: 1, customerId: "CUST-1", orderDate: "2026-03-01", sku: "SKU-1", quantityRaw: "2" },
        ],
      },
      { runWithTenant },
    );
    expect(b1.outcome).toBe("processed");
    expect(db.orders.size).toBe(1);

    // Admin removes the user mid-import
    await env.DB.prepare(`DELETE FROM "member" WHERE id = 'mem_mid'`).run();

    // Batch 2 is REFUSED at runtime and writes ZERO additional orders
    const b2 = await processImportBatchMessage(
      env,
      {
        envelope: { orgId: "org_a", userId: "u_mid", requestId: "req_b2" },
        importId: "imp_mid0001",
        batchIndex: 1,
        totalBatches: 2,
        rows: [
          { rowNumber: 2, customerId: "CUST-1", orderDate: "2026-03-02", sku: "SKU-1", quantityRaw: "5" },
        ],
      },
      { runWithTenant },
    );
    expect(b2.outcome).toBe("refused");
    expect(b2.rowsImported).toBe(0);
    expect(db.orders.size).toBe(1);
    expect(db.imports.get("org_a:imp_mid0001")?.status).toBe("refused");
    expect(db.imports.get("org_a:imp_mid0001")?.refusal_reason).toContain(
      "no longer a member",
    );
  });
});
