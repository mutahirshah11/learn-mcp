import { DurableObject } from "cloudflare:workers";

export interface PoDraftItem {
  sku: string;
  productName: string;
  supplierId: string;
  supplierName: string;
  quantity: number;
  unitCost: number;
  lineTotal: number;
}

export interface PoDraftState {
  supplierId: string | null;
  supplierName: string | null;
  items: PoDraftItem[];
  totalCost: number;
  updatedAt: string | null;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  limit: number;
  retryAfterSeconds: number;
}

const DEFAULT_RATE_LIMIT = 20;
const RATE_LIMIT_WINDOW_MS = 60_000;

/**
 * Extra #1: Per-user Durable Object (named `org:<orgId>:user:<userId>`).
 * Holds strongly consistent Purchase Order drafts built across multiple messages
 * and enforces a per-user sliding-window write rate limit.
 */
export class UserState extends DurableObject<Env> {
  private initialized = false;

  private ensureSchema(): void {
    if (this.initialized) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS po_draft_items (
        sku TEXT PRIMARY KEY,
        product_name TEXT NOT NULL,
        supplier_id TEXT NOT NULL,
        supplier_name TEXT NOT NULL,
        quantity INTEGER NOT NULL,
        unit_cost REAL NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rate_limit_hits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL
      );
    `);
    this.initialized = true;
  }

  getPoDraft(): PoDraftState {
    this.ensureSchema();
    const rows = this.ctx.storage.sql
      .exec<{
        sku: string;
        product_name: string;
        supplier_id: string;
        supplier_name: string;
        quantity: number;
        unit_cost: number;
        updated_at: string;
      }>(
        `SELECT sku, product_name, supplier_id, supplier_name, quantity, unit_cost, updated_at
         FROM po_draft_items ORDER BY sku ASC`,
      )
      .toArray();

    const items: PoDraftItem[] = rows.map((r) => ({
      sku: r.sku,
      productName: r.product_name,
      supplierId: r.supplier_id,
      supplierName: r.supplier_name,
      quantity: r.quantity,
      unitCost: r.unit_cost,
      lineTotal: Number((r.quantity * r.unit_cost).toFixed(2)),
    }));

    const totalCost = Number(
      items.reduce((sum, item) => sum + item.lineTotal, 0).toFixed(2),
    );
    return {
      supplierId: items[0]?.supplierId ?? null,
      supplierName: items[0]?.supplierName ?? null,
      items,
      totalCost,
      updatedAt: rows[rows.length - 1]?.updated_at ?? null,
    };
  }

  addPoItem(input: {
    sku: string;
    productName: string;
    supplierId: string;
    supplierName: string;
    quantity: number;
    unitCost: number;
  }): { ok: boolean; error?: string; draft: PoDraftState } {
    this.ensureSchema();
    const current = this.getPoDraft();
    if (current.supplierId && current.supplierId !== input.supplierId) {
      return {
        ok: false,
        error: `Your PO draft already contains items for supplier "${current.supplierName}" (${current.supplierId}). Submit or clear the draft before adding items for "${input.supplierName}".`,
        draft: current,
      };
    }

    const now = new Date().toISOString();
    const existing = current.items.find((i) => i.sku === input.sku);
    const nextQty = (existing?.quantity ?? 0) + input.quantity;

    this.ctx.storage.sql.exec(
      `INSERT INTO po_draft_items (sku, product_name, supplier_id, supplier_name, quantity, unit_cost, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(sku) DO UPDATE SET
         quantity = excluded.quantity,
         unit_cost = excluded.unit_cost,
         updated_at = excluded.updated_at`,
      input.sku,
      input.productName,
      input.supplierId,
      input.supplierName,
      nextQty,
      input.unitCost,
      now,
    );

    return { ok: true, draft: this.getPoDraft() };
  }

  clearPoDraft(): PoDraftState {
    this.ensureSchema();
    this.ctx.storage.sql.exec(`DELETE FROM po_draft_items`);
    return this.getPoDraft();
  }

  consumePoDraft(): PoDraftState {
    this.ensureSchema();
    const draft = this.getPoDraft();
    this.ctx.storage.sql.exec(`DELETE FROM po_draft_items`);
    return draft;
  }

  checkAndConsumeWriteLimit(
    limit: number = DEFAULT_RATE_LIMIT,
    windowMs: number = RATE_LIMIT_WINDOW_MS,
  ): RateLimitResult {
    this.ensureSchema();
    const now = Date.now();
    const cutoff = now - windowMs;
    this.ctx.storage.sql.exec(`DELETE FROM rate_limit_hits WHERE ts < ?`, cutoff);

    const rows = this.ctx.storage.sql
      .exec<{ ts: number }>(`SELECT ts FROM rate_limit_hits ORDER BY ts ASC`)
      .toArray();

    if (rows.length >= limit) {
      const oldest = rows[0]?.ts ?? now;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + windowMs - now) / 1000),
      );
      return {
        allowed: false,
        remaining: 0,
        limit,
        retryAfterSeconds,
      };
    }

    this.ctx.storage.sql.exec(`INSERT INTO rate_limit_hits (ts) VALUES (?)`, now);
    return {
      allowed: true,
      remaining: Math.max(0, limit - (rows.length + 1)),
      limit,
      retryAfterSeconds: 0,
    };
  }
}
