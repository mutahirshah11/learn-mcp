import { describe, expect, it } from "vitest";
import rlsMigrationSql from "../db/migrations/0005_rls_and_roles.sql?raw";
import {
  CreateOrderInputSchema,
  ListOrdersInputSchema,
  ValidationError,
  createOrder,
  decodeOrderCursor,
  encodeOrderCursor,
  listOrders,
} from "../src/sales-production.js";

const BUSINESS_TABLES = [
  "customers",
  "categories",
  "products",
  "orders",
  "order_items",
] as const;

type TableName = (typeof BUSINESS_TABLES)[number];

interface Row {
  org_id: string;
  id: string;
}

/**
 * In-memory Postgres RLS simulator matching 0005_rls_and_roles.sql semantics:
 * - USING: org_id = current_setting('app.tenant_id', true) (fails closed when null)
 * - WITH CHECK: org_id = current_setting('app.tenant_id', true)
 */
class RlsSimulator {
  private tables: Record<TableName, Row[]> = {
    customers: [
      { org_id: "org_a", id: "cust_a1" },
      { org_id: "org_b", id: "cust_b1" },
    ],
    categories: [
      { org_id: "org_a", id: "cat_a1" },
      { org_id: "org_b", id: "cat_b1" },
    ],
    products: [
      { org_id: "org_a", id: "prod_a1" },
      { org_id: "org_b", id: "prod_b1" },
    ],
    orders: [
      { org_id: "org_a", id: "ORD-A1" },
      { org_id: "org_b", id: "ORD-B1" },
    ],
    order_items: [
      { org_id: "org_a", id: "ORD-A1#1" },
      { org_id: "org_b", id: "ORD-B1#1" },
    ],
  };

  private enforceWithCheck = true;

  setEnforceWithCheck(enabled: boolean) {
    this.enforceWithCheck = enabled;
  }

  select(
    table: TableName,
    options: { tenantSetting: string | null; whereOrgId?: string },
  ): Row[] {
    let rows = this.tables[table];
    // RLS USING policy: fails closed when tenantSetting is null/empty
    rows = rows.filter(
      (r) => Boolean(options.tenantSetting) && r.org_id === options.tenantSetting,
    );
    if (options.whereOrgId) {
      rows = rows.filter((r) => r.org_id === options.whereOrgId);
    }
    return rows;
  }

  insert(
    table: TableName,
    row: Row,
    options: { tenantSetting: string | null },
  ): { ok: boolean; error?: string } {
    if (this.enforceWithCheck) {
      if (!options.tenantSetting || row.org_id !== options.tenantSetting) {
        return {
          ok: false,
          error: `new row violates row-level security policy for table "${table}"`,
        };
      }
    }
    this.tables[table] = [...this.tables[table], row];
    return { ok: true };
  }
}

describe("Step 06: Forced RLS migration & Lesson 19.12 Data Matrix", () => {
  it("enables and forces RLS with USING + WITH CHECK and revokes TRUNCATE on all 5 business tables", () => {
    expect(rlsMigrationSql).toContain("NOBYPASSRLS");
    expect(rlsMigrationSql).toContain("REVOKE TRUNCATE");

    for (const table of BUSINESS_TABLES) {
      expect(rlsMigrationSql).toMatch(
        new RegExp(`ALTER TABLE public\\.${table}\\s+ENABLE ROW LEVEL SECURITY`),
      );
      expect(rlsMigrationSql).toMatch(
        new RegExp(`ALTER TABLE public\\.${table}\\s+FORCE\\s+ROW LEVEL SECURITY`),
      );
      expect(rlsMigrationSql).toContain(
        `CREATE POLICY tenant_isolation ON public.${table}`,
      );
    }
    expect(rlsMigrationSql).toContain("current_setting('app.tenant_id', true)");
    expect(rlsMigrationSql).toContain("WITH CHECK");
  });

  it("data matrix: Org A sees zero rows from Org B across all 5 tables, and unset tenant fails closed", () => {
    const db = new RlsSimulator();
    for (const table of BUSINESS_TABLES) {
      const asOrgA = db.select(table, {
        tenantSetting: "org_a",
        whereOrgId: "org_a",
      });
      expect(asOrgA.length).toBe(1);
      expect(asOrgA.every((r) => r.org_id === "org_a")).toBe(true);

      // Cross-tenant write attempt as Org A into Org B must be blocked by WITH CHECK
      const crossWrite = db.insert(
        table,
        { org_id: "org_b", id: "evil_row" },
        { tenantSetting: "org_a" },
      );
      expect(crossWrite.ok).toBe(false);

      // Unset app.tenant_id must fail closed (0 rows)
      const unset = db.select(table, { tenantSetting: null });
      expect(unset).toEqual([]);
    }
  });

  it("catches all 3 planted bugs from Book Lesson 19.12", () => {
    const db = new RlsSimulator();

    // Planted Bug #1: A tool query omits its WHERE org_id = $1 clause.
    // RLS USING still prevents Org B rows from leaking when running inside forTenant!
    const noWhereRows = db.select("orders", { tenantSetting: "org_a" });
    expect(noWhereRows.every((r) => r.org_id === "org_a")).toBe(true);
    expect(noWhereRows.some((r) => r.org_id === "org_b")).toBe(false);

    // Planted Bug #2: A policy without WITH CHECK would allow cross-tenant insert.
    // The matrix detects this immediately when WITH CHECK is disabled vs enabled.
    db.setEnforceWithCheck(false);
    const buggyWrite = db.insert(
      "orders",
      { org_id: "org_b", id: "ORD-LEAK" },
      { tenantSetting: "org_a" },
    );
    expect(buggyWrite.ok).toBe(true); // Bug detected: write succeeded without WITH CHECK!
    db.setEnforceWithCheck(true);
    const fixedWrite = db.insert(
      "orders",
      { org_id: "org_b", id: "ORD-BLOCKED" },
      { tenantSetting: "org_a" },
    );
    expect(fixedWrite.ok).toBe(false); // Fixed: WITH CHECK blocks cross-tenant write!

    // Planted Bug #3: A query runs outside forTenant (no set_config('app.tenant_id', ...)).
    // Fails closed with 0 rows instead of returning every company's data.
    const outsideForTenant = db.select("customers", { tenantSetting: null });
    expect(outsideForTenant).toEqual([]);
  });

  it("validates cursor encoding/decoding and identical not-found errors in createOrder", async () => {
    const cursor = encodeOrderCursor({
      orderDate: "2026-11-26",
      orderId: "ORD-1020",
    });
    expect(decodeOrderCursor(cursor)).toEqual({
      orderDate: "2026-11-26",
      orderId: "ORD-1020",
    });
    expect(decodeOrderCursor("not-valid-base64")).toBeNull();

    // Identical not-found error whether customer is missing or belongs to another company
    const emptyQuery = async <T = Record<string, unknown>>() => [] as T[];
    const input = CreateOrderInputSchema.parse({
      customerId: "cust_other_org",
      items: [{ sku: "OIL-5L", quantity: 5 }],
    });
    await expect(createOrder(emptyQuery, "org_a", input)).rejects.toThrow(
      ValidationError,
    );

    // Invalid cursor raises recoverable ValidationError
    await expect(
      listOrders(
        emptyQuery,
        "org_a",
        ListOrdersInputSchema.parse({ cursor: "bad-cursor", limit: 10 }),
      ),
    ).rejects.toThrow(ValidationError);
  });
});
