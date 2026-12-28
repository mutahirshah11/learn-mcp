import { forTenant } from "./db.js";
import { recordEventInTx } from "./events.js";
import type { TenantContext } from "./tenant.js";

export interface SupplierRow {
  id: string;
  name: string;
  contactEmail: string;
  leadTimeDays: number;
  paymentTerms: string;
  notes: string;
}

export interface ProductStockRow {
  id: string;
  sku: string;
  name: string;
  category: string;
  unit: string;
  unitCost: number;
  stockOnHand: number;
  reorderPoint: number;
  reorderQty: number;
  isLowStock: boolean;
  stockValue: number;
  defaultSupplierId: string;
  supplierName: string;
  leadTimeDays: number;
  notes: string;
}

export interface StockMovementRow {
  id: string;
  sku: string;
  productName: string;
  movementType: "receipt" | "issue" | "adjustment" | "return";
  quantityDelta: number;
  referenceId: string;
  reason: string;
  recordedBy: string;
  createdAt: string;
}

export interface PurchaseOrderLine {
  productId: string;
  sku: string;
  productName: string;
  quantity: number;
  unitCost: number;
  lineTotal: number;
}

export interface PurchaseOrderRecord {
  id: string;
  poNumber: string;
  supplierId: string;
  supplierName: string;
  status: "pending_approval" | "approved" | "received" | "cancelled";
  totalCost: number;
  expectedDate: string;
  notes: string;
  createdBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  receivedAt: string | null;
  createdAt: string;
  items: PurchaseOrderLine[];
}

export interface InventoryDashboardData {
  companyName: string;
  kpis: {
    totalSkus: number;
    totalUnitsOnHand: number;
    totalStockValue: number;
    lowStockCount: number;
    pendingApprovalPos: number;
    approvedAwaitingDeliveryPos: number;
    openPoValue: number;
  };
  lowStockItems: Array<{
    sku: string;
    name: string;
    stockOnHand: number;
    reorderPoint: number;
    reorderQty: number;
    supplierName: string;
    leadTimeDays: number;
  }>;
  categoryBreakdown: Array<{
    category: string;
    skuCount: number;
    units: number;
    value: number;
  }>;
}

export async function listSuppliers(
  workerEnv: Env,
  ctx: TenantContext,
): Promise<SupplierRow[]> {
  const rows = await forTenant(workerEnv, ctx, async (query) =>
    query<{
      id: string;
      name: string;
      contact_email: string;
      lead_time_days: number;
      payment_terms: string;
      notes: string;
    }>(
      `SELECT id, name, contact_email, lead_time_days, payment_terms, notes
       FROM suppliers
       ORDER BY name ASC`,
    ),
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    contactEmail: r.contact_email,
    leadTimeDays: Number(r.lead_time_days),
    paymentTerms: r.payment_terms,
    notes: r.notes,
  }));
}

export async function listStock(
  workerEnv: Env,
  ctx: TenantContext,
  input: {
    category?: string;
    lowStockOnly?: boolean;
    search?: string;
    limit?: number;
  } = {},
): Promise<ProductStockRow[]> {
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
  const rows = await forTenant(workerEnv, ctx, async (query) => {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (input.category) {
      params.push(input.category);
      conditions.push(`LOWER(p.category) = LOWER($${params.length})`);
    }
    if (input.lowStockOnly) {
      conditions.push(`p.stock_on_hand <= p.reorder_point`);
    }
    if (input.search) {
      params.push(`%${input.search}%`);
      conditions.push(
        `(p.sku ILIKE $${params.length} OR p.name ILIKE $${params.length} OR s.name ILIKE $${params.length})`,
      );
    }

    params.push(limit);
    const whereClause =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    return query<{
      id: string;
      sku: string;
      name: string;
      category: string;
      unit: string;
      unit_cost: string;
      stock_on_hand: number;
      reorder_point: number;
      reorder_qty: number;
      default_supplier_id: string;
      supplier_name: string;
      lead_time_days: number;
      notes: string;
    }>(
      `SELECT p.id, p.sku, p.name, p.category, p.unit, p.unit_cost::text,
              p.stock_on_hand, p.reorder_point, p.reorder_qty,
              p.default_supplier_id, s.name AS supplier_name,
              s.lead_time_days, p.notes
       FROM products p
       JOIN suppliers s
         ON s.organization_id = p.organization_id AND s.id = p.default_supplier_id
       ${whereClause}
       ORDER BY (p.stock_on_hand <= p.reorder_point) DESC, p.sku ASC
       LIMIT $${params.length}`,
      params,
    );
  });

  return rows.map((r) => {
    const unitCost = Number(r.unit_cost);
    const stockOnHand = Number(r.stock_on_hand);
    const reorderPoint = Number(r.reorder_point);
    return {
      id: r.id,
      sku: r.sku,
      name: r.name,
      category: r.category,
      unit: r.unit,
      unitCost,
      stockOnHand,
      reorderPoint,
      reorderQty: Number(r.reorder_qty),
      isLowStock: stockOnHand <= reorderPoint,
      stockValue: Number((stockOnHand * unitCost).toFixed(2)),
      defaultSupplierId: r.default_supplier_id,
      supplierName: r.supplier_name,
      leadTimeDays: Number(r.lead_time_days),
      notes: r.notes,
    };
  });
}

export async function getProductBySku(
  workerEnv: Env,
  ctx: TenantContext,
  sku: string,
): Promise<ProductStockRow | null> {
  const rows = await forTenant(workerEnv, ctx, async (query) =>
    query<{
      id: string;
      sku: string;
      name: string;
      category: string;
      unit: string;
      unit_cost: string;
      stock_on_hand: number;
      reorder_point: number;
      reorder_qty: number;
      default_supplier_id: string;
      supplier_name: string;
      lead_time_days: number;
      notes: string;
    }>(
      `SELECT p.id, p.sku, p.name, p.category, p.unit, p.unit_cost::text,
              p.stock_on_hand, p.reorder_point, p.reorder_qty,
              p.default_supplier_id, s.name AS supplier_name,
              s.lead_time_days, p.notes
       FROM products p
       JOIN suppliers s
         ON s.organization_id = p.organization_id AND s.id = p.default_supplier_id
       WHERE UPPER(p.sku) = UPPER($1)
       LIMIT 1`,
      [sku.trim()],
    ),
  );
  const r = rows[0];
  if (!r) return null;
  const unitCost = Number(r.unit_cost);
  const stockOnHand = Number(r.stock_on_hand);
  const reorderPoint = Number(r.reorder_point);
  return {
    id: r.id,
    sku: r.sku,
    name: r.name,
    category: r.category,
    unit: r.unit,
    unitCost,
    stockOnHand,
    reorderPoint,
    reorderQty: Number(r.reorder_qty),
    isLowStock: stockOnHand <= reorderPoint,
    stockValue: Number((stockOnHand * unitCost).toFixed(2)),
    defaultSupplierId: r.default_supplier_id,
    supplierName: r.supplier_name,
    leadTimeDays: Number(r.lead_time_days),
    notes: r.notes,
  };
}

export async function listStockMovements(
  workerEnv: Env,
  ctx: TenantContext,
  input: {
    sku?: string;
    movementType?: "receipt" | "issue" | "adjustment" | "return";
    limit?: number;
  } = {},
): Promise<StockMovementRow[]> {
  const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);
  const rows = await forTenant(workerEnv, ctx, async (query) => {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (input.sku) {
      params.push(input.sku.trim());
      conditions.push(`UPPER(p.sku) = UPPER($${params.length})`);
    }
    if (input.movementType) {
      params.push(input.movementType);
      conditions.push(`m.movement_type = $${params.length}`);
    }

    params.push(limit);
    const whereClause =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    return query<{
      id: string;
      sku: string;
      product_name: string;
      movement_type: "receipt" | "issue" | "adjustment" | "return";
      quantity_delta: number;
      reference_id: string;
      reason: string;
      recorded_by: string;
      created_at: string;
    }>(
      `SELECT m.id, p.sku, p.name AS product_name, m.movement_type,
              m.quantity_delta, m.reference_id, m.reason, m.recorded_by,
              m.created_at::text
       FROM stock_movements m
       JOIN products p
         ON p.organization_id = m.organization_id AND p.id = m.product_id
       ${whereClause}
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT $${params.length}`,
      params,
    );
  });

  return rows.map((r) => ({
    id: r.id,
    sku: r.sku,
    productName: r.product_name,
    movementType: r.movement_type,
    quantityDelta: Number(r.quantity_delta),
    referenceId: r.reference_id,
    reason: r.reason,
    recordedBy: r.recorded_by,
    createdAt: r.created_at,
  }));
}

export async function recordStockMovement(
  workerEnv: Env,
  ctx: TenantContext,
  input: {
    sku: string;
    movementType: "receipt" | "issue" | "adjustment" | "return";
    quantityDelta: number;
    referenceId?: string;
    reason?: string;
  },
): Promise<{
  movementId: string;
  sku: string;
  productName: string;
  previousStock: number;
  newStock: number;
  reorderPoint: number;
  emittedEvent: { eventId: string; eventType: "stock.low" } | null;
}> {
  if (input.quantityDelta === 0) {
    throw new Error("quantityDelta must be non-zero.");
  }

  return forTenant(workerEnv, ctx, async (query) => {
    const found = await query<{
      id: string;
      sku: string;
      name: string;
      stock_on_hand: number;
      reorder_point: number;
      default_supplier_id: string;
    }>(
      `SELECT id, sku, name, stock_on_hand, reorder_point, default_supplier_id
       FROM products
       WHERE UPPER(sku) = UPPER($1)
       FOR UPDATE`,
      [input.sku.trim()],
    );

    const product = found[0];
    if (!product) {
      throw new Error(
        `SKU "${input.sku}" not found in ${ctx.orgName}. Call list_stock to see valid SKUs.`,
      );
    }

    const previousStock = Number(product.stock_on_hand);
    const newStock = previousStock + input.quantityDelta;
    if (newStock < 0) {
      throw new Error(
        `Cannot apply delta ${input.quantityDelta} to ${product.sku}: current stock is ${previousStock}, which would drop below 0.`,
      );
    }

    await query(
      `UPDATE products SET stock_on_hand = $1, updated_at = NOW()
       WHERE organization_id = $2 AND id = $3`,
      [newStock, ctx.orgId, product.id],
    );

    const movementId = `mov_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    await query(
      `INSERT INTO stock_movements (id, organization_id, product_id, movement_type, quantity_delta, reference_id, reason, recorded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        movementId,
        ctx.orgId,
        product.id,
        input.movementType,
        input.quantityDelta,
        input.referenceId ?? "",
        input.reason ?? "",
        ctx.userId,
      ],
    );

    let emittedEvent: { eventId: string; eventType: "stock.low" } | null = null;
    if (newStock <= Number(product.reorder_point)) {
      const evt = await recordEventInTx(query, ctx.orgId, "stock.low", {
        sku: product.sku,
        productName: product.name,
        stockOnHand: newStock,
        reorderPoint: Number(product.reorder_point),
        defaultSupplierId: product.default_supplier_id,
      });
      emittedEvent = { eventId: evt.eventId, eventType: "stock.low" };
    }

    return {
      movementId,
      sku: product.sku,
      productName: product.name,
      previousStock,
      newStock,
      reorderPoint: Number(product.reorder_point),
      emittedEvent,
    };
  });
}

export async function createPurchaseOrder(
  workerEnv: Env,
  ctx: TenantContext,
  input: {
    supplierId: string;
    items: Array<{ sku: string; quantity: number }>;
    expectedDate?: string;
    notes?: string;
  },
): Promise<PurchaseOrderRecord> {
  if (input.items.length === 0) {
    throw new Error("Purchase order must contain at least one item.");
  }

  return forTenant(workerEnv, ctx, async (query) => {
    const suppliers = await query<{
      id: string;
      name: string;
      lead_time_days: number;
    }>(
      `SELECT id, name, lead_time_days FROM suppliers WHERE id = $1 LIMIT 1`,
      [input.supplierId],
    );
    const supplier = suppliers[0];
    if (!supplier) {
      throw new Error(
        `Supplier "${input.supplierId}" not found in ${ctx.orgName}. Call list_suppliers to see valid suppliers.`,
      );
    }

    const resolvedItems: Array<{
      productId: string;
      sku: string;
      productName: string;
      quantity: number;
      unitCost: number;
      lineTotal: number;
    }> = [];

    for (const item of input.items) {
      const prods = await query<{
        id: string;
        sku: string;
        name: string;
        unit_cost: string;
      }>(
        `SELECT id, sku, name, unit_cost::text FROM products WHERE UPPER(sku) = UPPER($1) LIMIT 1`,
        [item.sku.trim()],
      );
      const prod = prods[0];
      if (!prod) {
        throw new Error(
          `SKU "${item.sku}" not found in ${ctx.orgName}. Call list_stock to see valid SKUs.`,
        );
      }
      const unitCost = Number(prod.unit_cost);
      const lineTotal = Number((unitCost * item.quantity).toFixed(2));
      resolvedItems.push({
        productId: prod.id,
        sku: prod.sku,
        productName: prod.name,
        quantity: item.quantity,
        unitCost,
        lineTotal,
      });
    }

    const totalCost = Number(
      resolvedItems.reduce((sum, i) => sum + i.lineTotal, 0).toFixed(2),
    );
    const poId = `po_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const poNumber = `PO-${new Date().getUTCFullYear()}-${crypto.randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase()}`;
    const expectedDate =
      input.expectedDate ??
      new Date(
        Date.now() + Number(supplier.lead_time_days) * 24 * 60 * 60 * 1000,
      )
        .toISOString()
        .slice(0, 10);

    const inserted = await query<{ created_at: string }>(
      `INSERT INTO purchase_orders (id, organization_id, po_number, supplier_id, status, total_cost, expected_date, notes, created_by)
       VALUES ($1, $2, $3, $4, 'pending_approval', $5, $6, $7, $8)
       RETURNING created_at::text`,
      [
        poId,
        ctx.orgId,
        poNumber,
        supplier.id,
        totalCost,
        expectedDate,
        input.notes ?? "",
        ctx.userId,
      ],
    );

    for (const line of resolvedItems) {
      const lineId = `poi_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      await query(
        `INSERT INTO purchase_order_items (id, organization_id, po_id, product_id, quantity, unit_cost, line_total)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          lineId,
          ctx.orgId,
          poId,
          line.productId,
          line.quantity,
          line.unitCost,
          line.lineTotal,
        ],
      );
    }

    return {
      id: poId,
      poNumber,
      supplierId: supplier.id,
      supplierName: supplier.name,
      status: "pending_approval",
      totalCost,
      expectedDate,
      notes: input.notes ?? "",
      createdBy: ctx.userId,
      approvedBy: null,
      approvedAt: null,
      receivedAt: null,
      createdAt: inserted[0]!.created_at,
      items: resolvedItems,
    };
  });
}

export async function listPurchaseOrders(
  workerEnv: Env,
  ctx: TenantContext,
  input: {
    status?: "pending_approval" | "approved" | "received" | "cancelled";
    limit?: number;
  } = {},
): Promise<PurchaseOrderRecord[]> {
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 50);
  return forTenant(workerEnv, ctx, async (query) => {
    const params: unknown[] = [];
    let where = "";
    if (input.status) {
      params.push(input.status);
      where = `WHERE po.status = $1`;
    }
    params.push(limit);

    const pos = await query<{
      id: string;
      po_number: string;
      supplier_id: string;
      supplier_name: string;
      status: "pending_approval" | "approved" | "received" | "cancelled";
      total_cost: string;
      expected_date: string;
      notes: string;
      created_by: string;
      approved_by: string | null;
      approved_at: string | null;
      received_at: string | null;
      created_at: string;
    }>(
      `SELECT po.id, po.po_number, po.supplier_id, s.name AS supplier_name,
              po.status, po.total_cost::text, po.expected_date::text,
              po.notes, po.created_by, po.approved_by,
              po.approved_at::text, po.received_at::text, po.created_at::text
       FROM purchase_orders po
       JOIN suppliers s
         ON s.organization_id = po.organization_id AND s.id = po.supplier_id
       ${where}
       ORDER BY po.created_at DESC
       LIMIT $${params.length}`,
      params,
    );

    const results: PurchaseOrderRecord[] = [];
    for (const po of pos) {
      const items = await query<{
        product_id: string;
        sku: string;
        product_name: string;
        quantity: number;
        unit_cost: string;
        line_total: string;
      }>(
        `SELECT poi.product_id, p.sku, p.name AS product_name,
                poi.quantity, poi.unit_cost::text, poi.line_total::text
         FROM purchase_order_items poi
         JOIN products p
           ON p.organization_id = poi.organization_id AND p.id = poi.product_id
         WHERE poi.po_id = $1
         ORDER BY p.sku ASC`,
        [po.id],
      );

      results.push({
        id: po.id,
        poNumber: po.po_number,
        supplierId: po.supplier_id,
        supplierName: po.supplier_name,
        status: po.status,
        totalCost: Number(po.total_cost),
        expectedDate: po.expected_date,
        notes: po.notes,
        createdBy: po.created_by,
        approvedBy: po.approved_by,
        approvedAt: po.approved_at,
        receivedAt: po.received_at,
        createdAt: po.created_at,
        items: items.map((i) => ({
          productId: i.product_id,
          sku: i.sku,
          productName: i.product_name,
          quantity: Number(i.quantity),
          unitCost: Number(i.unit_cost),
          lineTotal: Number(i.line_total),
        })),
      });
    }
    return results;
  });
}

export async function getPurchaseOrder(
  workerEnv: Env,
  ctx: TenantContext,
  poNumber: string,
): Promise<PurchaseOrderRecord | null> {
  const all = await forTenant(workerEnv, ctx, async (query) => {
    const pos = await query<{
      id: string;
      po_number: string;
      supplier_id: string;
      supplier_name: string;
      status: "pending_approval" | "approved" | "received" | "cancelled";
      total_cost: string;
      expected_date: string;
      notes: string;
      created_by: string;
      approved_by: string | null;
      approved_at: string | null;
      received_at: string | null;
      created_at: string;
    }>(
      `SELECT po.id, po.po_number, po.supplier_id, s.name AS supplier_name,
              po.status, po.total_cost::text, po.expected_date::text,
              po.notes, po.created_by, po.approved_by,
              po.approved_at::text, po.received_at::text, po.created_at::text
       FROM purchase_orders po
       JOIN suppliers s
         ON s.organization_id = po.organization_id AND s.id = po.supplier_id
       WHERE UPPER(po.po_number) = UPPER($1)
       LIMIT 1`,
      [poNumber.trim()],
    );
    const po = pos[0];
    if (!po) return null;

    const items = await query<{
      product_id: string;
      sku: string;
      product_name: string;
      quantity: number;
      unit_cost: string;
      line_total: string;
    }>(
      `SELECT poi.product_id, p.sku, p.name AS product_name,
              poi.quantity, poi.unit_cost::text, poi.line_total::text
       FROM purchase_order_items poi
       JOIN products p
         ON p.organization_id = poi.organization_id AND p.id = poi.product_id
       WHERE poi.po_id = $1
       ORDER BY p.sku ASC`,
      [po.id],
    );

    return {
      id: po.id,
      poNumber: po.po_number,
      supplierId: po.supplier_id,
      supplierName: po.supplier_name,
      status: po.status,
      totalCost: Number(po.total_cost),
      expectedDate: po.expected_date,
      notes: po.notes,
      createdBy: po.created_by,
      approvedBy: po.approved_by,
      approvedAt: po.approved_at,
      receivedAt: po.received_at,
      createdAt: po.created_at,
      items: items.map((i) => ({
        productId: i.product_id,
        sku: i.sku,
        productName: i.product_name,
        quantity: Number(i.quantity),
        unitCost: Number(i.unit_cost),
        lineTotal: Number(i.line_total),
      })),
    };
  });
  return all;
}

export async function approvePurchaseOrder(
  workerEnv: Env,
  ctx: TenantContext,
  poNumber: string,
  approvalNote?: string,
): Promise<{
  po: PurchaseOrderRecord;
  emittedEvent: { eventId: string; eventType: "po.approved" };
}> {
  const result = await forTenant(workerEnv, ctx, async (query) => {
    const found = await query<{
      id: string;
      po_number: string;
      supplier_id: string;
      status: string;
      total_cost: string;
      notes: string;
    }>(
      `SELECT id, po_number, supplier_id, status, total_cost::text, notes
       FROM purchase_orders
       WHERE UPPER(po_number) = UPPER($1)
       FOR UPDATE`,
      [poNumber.trim()],
    );

    const po = found[0];
    if (!po) {
      throw new Error(`Purchase order "${poNumber}" not found in ${ctx.orgName}.`);
    }
    if (po.status !== "pending_approval") {
      throw new Error(
        `Purchase order "${po.po_number}" cannot be approved because its status is "${po.status}".`,
      );
    }

    const updatedNotes = approvalNote
      ? `${po.notes ? `${po.notes} | ` : ""}Approved: ${approvalNote}`
      : po.notes;

    await query(
      `UPDATE purchase_orders
       SET status = 'approved', approved_by = $1, approved_at = NOW(), notes = $2
       WHERE organization_id = $3 AND id = $4`,
      [ctx.userId, updatedNotes, ctx.orgId, po.id],
    );

    const evt = await recordEventInTx(query, ctx.orgId, "po.approved", {
      poNumber: po.po_number,
      supplierId: po.supplier_id,
      totalCost: Number(po.total_cost),
      approvedBy: ctx.userId,
    });

    return { poNumber: po.po_number, evt };
  });

  const updated = (await getPurchaseOrder(workerEnv, ctx, result.poNumber))!;
  return {
    po: updated,
    emittedEvent: { eventId: result.evt.eventId, eventType: "po.approved" },
  };
}

export async function receiveDelivery(
  workerEnv: Env,
  ctx: TenantContext,
  poNumber: string,
): Promise<{
  po: PurchaseOrderRecord;
  updatedSkus: Array<{ sku: string; addedQty: number; newStock: number }>;
  emittedEvent: { eventId: string; eventType: "delivery.received" };
}> {
  const txResult = await forTenant(workerEnv, ctx, async (query) => {
    const found = await query<{
      id: string;
      po_number: string;
      supplier_id: string;
      status: string;
      total_cost: string;
    }>(
      `SELECT id, po_number, supplier_id, status, total_cost::text
       FROM purchase_orders
       WHERE UPPER(po_number) = UPPER($1)
       FOR UPDATE`,
      [poNumber.trim()],
    );

    const po = found[0];
    if (!po) {
      throw new Error(`Purchase order "${poNumber}" not found in ${ctx.orgName}.`);
    }
    if (po.status !== "approved") {
      throw new Error(
        `Purchase order "${po.po_number}" must be "approved" before receiving delivery (current status: "${po.status}").`,
      );
    }

    const items = await query<{
      product_id: string;
      sku: string;
      quantity: number;
    }>(
      `SELECT poi.product_id, p.sku, poi.quantity
       FROM purchase_order_items poi
       JOIN products p
         ON p.organization_id = poi.organization_id AND p.id = poi.product_id
       WHERE poi.po_id = $1
       ORDER BY poi.product_id ASC
       FOR UPDATE OF p`,
      [po.id],
    );

    const updatedSkus: Array<{ sku: string; addedQty: number; newStock: number }> = [];
    for (const item of items) {
      const updated = await query<{ stock_on_hand: number }>(
        `UPDATE products
         SET stock_on_hand = stock_on_hand + $1, updated_at = NOW()
         WHERE organization_id = $2 AND id = $3
         RETURNING stock_on_hand`,
        [item.quantity, ctx.orgId, item.product_id],
      );
      const movId = `mov_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      await query(
        `INSERT INTO stock_movements (id, organization_id, product_id, movement_type, quantity_delta, reference_id, reason, recorded_by)
         VALUES ($1, $2, $3, 'receipt', $4, $5, $6, $7)`,
        [
          movId,
          ctx.orgId,
          item.product_id,
          item.quantity,
          po.po_number,
          `Delivery received for ${po.po_number}`,
          ctx.userId,
        ],
      );
      updatedSkus.push({
        sku: item.sku,
        addedQty: Number(item.quantity),
        newStock: Number(updated[0]!.stock_on_hand),
      });
    }

    await query(
      `UPDATE purchase_orders
       SET status = 'received', received_at = NOW()
       WHERE organization_id = $1 AND id = $2`,
      [ctx.orgId, po.id],
    );

    const evt = await recordEventInTx(query, ctx.orgId, "delivery.received", {
      poNumber: po.po_number,
      supplierId: po.supplier_id,
      totalCost: Number(po.total_cost),
      itemsCount: updatedSkus.length,
    });

    return { poNumber: po.po_number, updatedSkus, evt };
  });

  const updated = (await getPurchaseOrder(workerEnv, ctx, txResult.poNumber))!;
  return {
    po: updated,
    updatedSkus: txResult.updatedSkus,
    emittedEvent: { eventId: txResult.evt.eventId, eventType: "delivery.received" },
  };
}

export async function cancelPurchaseOrder(
  workerEnv: Env,
  ctx: TenantContext,
  poNumber: string,
): Promise<PurchaseOrderRecord> {
  const resolvedNumber = await forTenant(workerEnv, ctx, async (query) => {
    const found = await query<{ id: string; po_number: string; status: string }>(
      `SELECT id, po_number, status
       FROM purchase_orders
       WHERE UPPER(po_number) = UPPER($1)
       FOR UPDATE`,
      [poNumber.trim()],
    );
    const po = found[0];
    if (!po) {
      throw new Error(`Purchase order "${poNumber}" not found in ${ctx.orgName}.`);
    }
    if (po.status === "received") {
      throw new Error(
        `Purchase order "${po.po_number}" has already been received and cannot be cancelled.`,
      );
    }
    if (po.status === "cancelled") {
      throw new Error(`Purchase order "${po.po_number}" is already cancelled.`);
    }

    await query(
      `UPDATE purchase_orders SET status = 'cancelled'
       WHERE organization_id = $1 AND id = $2`,
      [ctx.orgId, po.id],
    );
    return po.po_number;
  });

  return (await getPurchaseOrder(workerEnv, ctx, resolvedNumber))!;
}

export async function getInventoryDashboard(
  workerEnv: Env,
  ctx: TenantContext,
): Promise<InventoryDashboardData> {
  const [stock, pos] = await Promise.all([
    listStock(workerEnv, ctx, { limit: 100 }),
    listPurchaseOrders(workerEnv, ctx, { limit: 50 }),
  ]);

  const totalSkus = stock.length;
  const totalUnitsOnHand = stock.reduce((s, p) => s + p.stockOnHand, 0);
  const totalStockValue = Number(
    stock.reduce((s, p) => s + p.stockValue, 0).toFixed(2),
  );
  const lowStock = stock.filter((p) => p.isLowStock);

  const pendingApprovalPos = pos.filter((p) => p.status === "pending_approval").length;
  const approvedAwaitingDeliveryPos = pos.filter((p) => p.status === "approved").length;
  const openPoValue = Number(
    pos
      .filter((p) => p.status === "pending_approval" || p.status === "approved")
      .reduce((s, p) => s + p.totalCost, 0)
      .toFixed(2),
  );

  const catMap = new Map<string, { skuCount: number; units: number; value: number }>();
  for (const item of stock) {
    const prev = catMap.get(item.category) ?? { skuCount: 0, units: 0, value: 0 };
    prev.skuCount += 1;
    prev.units += item.stockOnHand;
    prev.value = Number((prev.value + item.stockValue).toFixed(2));
    catMap.set(item.category, prev);
  }

  return {
    companyName: ctx.orgName,
    kpis: {
      totalSkus,
      totalUnitsOnHand,
      totalStockValue,
      lowStockCount: lowStock.length,
      pendingApprovalPos,
      approvedAwaitingDeliveryPos,
      openPoValue,
    },
    lowStockItems: lowStock.map((p) => ({
      sku: p.sku,
      name: p.name,
      stockOnHand: p.stockOnHand,
      reorderPoint: p.reorderPoint,
      reorderQty: p.reorderQty,
      supplierName: p.supplierName,
      leadTimeDays: p.leadTimeDays,
    })),
    categoryBreakdown: Array.from(catMap.entries())
      .map(([category, v]) => ({ category, ...v }))
      .sort((a, b) => b.value - a.value),
  };
}
