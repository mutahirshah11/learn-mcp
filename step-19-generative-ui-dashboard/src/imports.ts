import { resolveTenantContextForEnvelope } from "./auth-tenant.js";
import { forTenant, type SqlQueryFn } from "./db.js";
import { ValidationError } from "./sales-production.js";
import {
  createTenantEnvelope,
  type TenantContext,
  type TenantEnvelope,
} from "./tenant.js";

export const MAX_CSV_BYTES = 100_000;
export const MAX_IMPORT_ROWS = 500;
export const IMPORT_BATCH_SIZE = 50;
export const MAX_FAILED_SAMPLE = 10;

const EXPECTED_HEADERS = ["customer_id", "order_date", "sku", "quantity"] as const;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export interface ParsedImportRow {
  rowNumber: number;
  customerId: string;
  orderDate: string;
  sku: string;
  quantityRaw: string;
}

export interface ImportQueueMessage {
  envelope: TenantEnvelope;
  importId: string;
  batchIndex: number;
  totalBatches: number;
  rows: ParsedImportRow[];
}

export interface ImportStatusSummary {
  importId: string;
  status: "queued" | "processing" | "completed" | "completed_with_errors" | "refused";
  finished: boolean;
  totalRows: number;
  rowsDone: number;
  rowsFailed: number;
  refusalReason: string | null;
  failedSample: Array<{ rowNumber: number; reason: string }>;
  failedOmittedCount: number;
  createdAt: string;
  updatedAt: string;
}

export function parseCsvForImport(csvText: string): ParsedImportRow[] {
  const bytes = new TextEncoder().encode(csvText).byteLength;
  if (bytes === 0) {
    throw new ValidationError("CSV input is empty.");
  }
  if (bytes > MAX_CSV_BYTES) {
    throw new ValidationError(
      `CSV exceeds the ${MAX_CSV_BYTES} byte inline limit (${bytes} bytes). Split the file into smaller chunks.`,
    );
  }

  const lines = csvText
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    throw new ValidationError(
      "CSV must include a header row (customer_id,order_date,sku,quantity) and at least one data row.",
    );
  }

  const header = lines[0]!
    .split(",")
    .map((h) => h.trim().toLowerCase());
  if (
    header.length !== EXPECTED_HEADERS.length ||
    EXPECTED_HEADERS.some((col, idx) => header[idx] !== col)
  ) {
    throw new ValidationError(
      `Invalid CSV header "${lines[0]}". Expected exactly: ${EXPECTED_HEADERS.join(",")}`,
    );
  }

  const dataLines = lines.slice(1);
  if (dataLines.length > MAX_IMPORT_ROWS) {
    throw new ValidationError(
      `CSV has ${dataLines.length} rows, which exceeds the ${MAX_IMPORT_ROWS}-row limit per import.`,
    );
  }

  return dataLines.map((line, idx) => {
    const cols = line.split(",").map((c) => c.trim());
    return {
      rowNumber: idx + 1,
      customerId: cols[0] ?? "",
      orderDate: cols[1] ?? "",
      sku: cols[2] ?? "",
      quantityRaw: cols[3] ?? "",
    };
  });
}

export function chunkImportRows(
  rows: ParsedImportRow[],
  batchSize: number = IMPORT_BATCH_SIZE,
): ParsedImportRow[][] {
  const batches: ParsedImportRow[][] = [];
  for (let i = 0; i < rows.length; i += batchSize) {
    batches.push(rows.slice(i, i + batchSize));
  }
  return batches;
}

export function deterministicImportOrderId(
  importId: string,
  rowNumber: number,
): string {
  const suffix = importId.replace(/^imp_/, "").slice(0, 8).toUpperCase();
  return `IMP-${suffix}-R${rowNumber}`;
}

export async function startBulkImport(
  workerEnv: Env,
  ctx: TenantContext,
  csvText: string,
): Promise<{
  importId: string;
  status: "queued";
  totalRows: number;
  batchCount: number;
}> {
  const rows = parseCsvForImport(csvText);
  const batches = chunkImportRows(rows, IMPORT_BATCH_SIZE);
  const importId = `imp_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const envelope = createTenantEnvelope(ctx);

  await forTenant(workerEnv, ctx, async (query) => {
    await query(
      `INSERT INTO public.imports (org_id, import_id, user_id, status, total_rows)
       VALUES ($1, $2, $3, 'queued', $4)`,
      [ctx.orgId, importId, ctx.userId, rows.length],
    );
  });

  const messages = batches.map((batchRows, batchIndex) => ({
    body: {
      envelope,
      importId,
      batchIndex,
      totalBatches: batches.length,
      rows: batchRows,
    } satisfies ImportQueueMessage,
  }));

  await workerEnv.ORDER_IMPORTS_QUEUE.sendBatch(messages);

  return {
    importId,
    status: "queued",
    totalRows: rows.length,
    batchCount: batches.length,
  };
}

function validateImportRowFields(row: ParsedImportRow): {
  ok: true;
  customerId: string;
  orderDate: string;
  sku: string;
  quantity: number;
} | { ok: false; reason: string } {
  if (!row.customerId) {
    return { ok: false, reason: "Missing customer_id" };
  }
  if (!ISO_DATE_REGEX.test(row.orderDate)) {
    return { ok: false, reason: `Invalid order_date "${row.orderDate}" (use YYYY-MM-DD)` };
  }
  if (!row.sku) {
    return { ok: false, reason: "Missing sku" };
  }
  const qty = Number(row.quantityRaw);
  if (!Number.isInteger(qty) || qty < 1 || qty > 10000) {
    return {
      ok: false,
      reason: `Invalid quantity "${row.quantityRaw}" (must be an integer 1..10000)`,
    };
  }
  return {
    ok: true,
    customerId: row.customerId,
    orderDate: row.orderDate,
    sku: row.sku,
    quantity: qty,
  };
}

export async function processImportBatchWithQuery(
  query: SqlQueryFn,
  tenantCtx: Pick<TenantContext, "orgId" | "userId">,
  msg: ImportQueueMessage,
): Promise<{
  outcome: "processed" | "refused" | "not_found";
  rowsImported: number;
  rowsFailed: number;
  rowsSkippedIdempotent: number;
}> {
  const existingImports = await query<{
    import_id: string;
    user_id: string;
    status: string;
    total_rows: number;
  }>(
    `SELECT import_id, user_id, status, total_rows
     FROM public.imports
     WHERE org_id = $1 AND import_id = $2
     LIMIT 1`,
    [tenantCtx.orgId, msg.importId],
  );

  const imp = existingImports[0];
  if (!imp || imp.user_id !== tenantCtx.userId) {
    return {
      outcome: "not_found",
      rowsImported: 0,
      rowsFailed: 0,
      rowsSkippedIdempotent: 0,
    };
  }

  if (imp.status === "refused") {
    return {
      outcome: "refused",
      rowsImported: 0,
      rowsFailed: 0,
      rowsSkippedIdempotent: 0,
    };
  }

  let rowsImported = 0;
  let rowsFailed = 0;
  let rowsSkippedIdempotent = 0;

  for (const row of msg.rows) {
    const already = await query<{ status: string }>(
      `SELECT status FROM public.import_rows
       WHERE org_id = $1 AND import_id = $2 AND row_number = $3
       LIMIT 1`,
      [tenantCtx.orgId, msg.importId, row.rowNumber],
    );
    if (already.length > 0) {
      rowsSkippedIdempotent++;
      continue;
    }

    const fieldCheck = validateImportRowFields(row);
    if (!fieldCheck.ok) {
      await query(
        `INSERT INTO public.import_rows (org_id, import_id, row_number, status, order_id, error_reason)
         VALUES ($1, $2, $3, 'failed', NULL, $4)
         ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
        [tenantCtx.orgId, msg.importId, row.rowNumber, fieldCheck.reason],
      );
      rowsFailed++;
      continue;
    }

    const customers = await query<{ customer_id: string }>(
      `SELECT customer_id FROM public.customers
       WHERE org_id = $1 AND customer_id = $2
       LIMIT 1`,
      [tenantCtx.orgId, fieldCheck.customerId],
    );
    if (customers.length === 0) {
      await query(
        `INSERT INTO public.import_rows (org_id, import_id, row_number, status, order_id, error_reason)
         VALUES ($1, $2, $3, 'failed', NULL, $4)
         ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
        [
          tenantCtx.orgId,
          msg.importId,
          row.rowNumber,
          `Customer "${fieldCheck.customerId}" not found in company`,
        ],
      );
      rowsFailed++;
      continue;
    }

    const products = await query<{ product_id: string; unit_price: number }>(
      `SELECT product_id, unit_price::float8 AS unit_price
       FROM public.products
       WHERE org_id = $1 AND sku = $2
       LIMIT 1`,
      [tenantCtx.orgId, fieldCheck.sku],
    );
    const product = products[0];
    if (!product) {
      await query(
        `INSERT INTO public.import_rows (org_id, import_id, row_number, status, order_id, error_reason)
         VALUES ($1, $2, $3, 'failed', NULL, $4)
         ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
        [
          tenantCtx.orgId,
          msg.importId,
          row.rowNumber,
          `Product SKU "${fieldCheck.sku}" not found in company`,
        ],
      );
      rowsFailed++;
      continue;
    }

    const orderId = deterministicImportOrderId(msg.importId, row.rowNumber);
    await query(
      `INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
       VALUES ($1, $2, $3, $4::date, 'pending')
       ON CONFLICT (org_id, order_id) DO NOTHING`,
      [tenantCtx.orgId, orderId, fieldCheck.customerId, fieldCheck.orderDate],
    );
    await query(
      `INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       VALUES ($1, $2, 1, $3, $4, $5)
       ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
      [tenantCtx.orgId, orderId, product.product_id, fieldCheck.quantity, product.unit_price],
    );
    await query(
      `INSERT INTO public.import_rows (org_id, import_id, row_number, status, order_id, error_reason)
       VALUES ($1, $2, $3, 'imported', $4, NULL)
       ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
      [tenantCtx.orgId, msg.importId, row.rowNumber, orderId],
    );
    rowsImported++;
  }

  const counts = await query<{ done_count: number; failed_count: number }>(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'imported')::int AS done_count,
       COUNT(*) FILTER (WHERE status = 'failed')::int AS failed_count
     FROM public.import_rows
     WHERE org_id = $1 AND import_id = $2`,
    [tenantCtx.orgId, msg.importId],
  );
  const doneCount = Number(counts[0]?.done_count ?? 0);
  const failedCount = Number(counts[0]?.failed_count ?? 0);
  const finished = doneCount + failedCount >= imp.total_rows;
  const nextStatus = finished
    ? failedCount > 0
      ? "completed_with_errors"
      : "completed"
    : "processing";

  await query(
    `UPDATE public.imports
     SET rows_done = $3, rows_failed = $4, status = $5, updated_at = now()
     WHERE org_id = $1 AND import_id = $2 AND status <> 'refused'`,
    [tenantCtx.orgId, msg.importId, doneCount, failedCount, nextStatus],
  );

  return {
    outcome: "processed",
    rowsImported,
    rowsFailed,
    rowsSkippedIdempotent,
  };
}

/**
 * Full runtime-verified queue message processor:
 * 1. Re-checks live membership & role in D1 using msg.envelope (Authority at run time).
 * 2. If user was removed from the company, marks the import `refused` and writes ZERO orders.
 * 3. Otherwise runs idempotent batch processing through `forTenant` (forced RLS).
 */
export async function processImportBatchMessage(
  workerEnv: Env,
  msg: ImportQueueMessage,
  options?: {
    runWithTenant?: typeof forTenant;
  },
): Promise<{
  outcome: "processed" | "refused" | "not_found";
  reason?: string;
  rowsImported: number;
  rowsFailed: number;
  rowsSkippedIdempotent: number;
}> {
  const runTenant = options?.runWithTenant ?? forTenant;
  const liveCtx = await resolveTenantContextForEnvelope(workerEnv.DB, msg.envelope);

  if (!liveCtx) {
    const reason =
      "User who started this import is no longer a member of the company; remaining batches refused.";
    await runTenant(
      workerEnv,
      { orgId: msg.envelope.orgId, tier: "shared", dbBinding: "HYPERDRIVE" },
      async (query) => {
        await query(
          `UPDATE public.imports
           SET status = 'refused', refusal_reason = $3, updated_at = now()
           WHERE org_id = $1 AND import_id = $2`,
          [msg.envelope.orgId, msg.importId, reason],
        );
      },
    ).catch(() => undefined);

    return {
      outcome: "refused",
      reason,
      rowsImported: 0,
      rowsFailed: 0,
      rowsSkippedIdempotent: 0,
    };
  }

  return runTenant(workerEnv, liveCtx, (query) =>
    processImportBatchWithQuery(query, liveCtx, msg),
  );
}

export async function getImportStatus(
  query: SqlQueryFn,
  ctx: Pick<TenantContext, "orgId" | "userId">,
  importId: string,
): Promise<ImportStatusSummary | null> {
  const rows = await query<{
    import_id: string;
    status: ImportStatusSummary["status"];
    total_rows: number;
    rows_done: number;
    rows_failed: number;
    refusal_reason: string | null;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT import_id, status, total_rows, rows_done, rows_failed,
            refusal_reason, created_at::text AS created_at, updated_at::text AS updated_at
     FROM public.imports
     WHERE org_id = $1 AND import_id = $2 AND user_id = $3
     LIMIT 1`,
    [ctx.orgId, importId, ctx.userId],
  );

  const imp = rows[0];
  if (!imp) return null;

  const failedRows = await query<{ row_number: number; error_reason: string }>(
    `SELECT row_number, COALESCE(error_reason, 'Unknown error') AS error_reason
     FROM public.import_rows
     WHERE org_id = $1 AND import_id = $2 AND status = 'failed'
     ORDER BY row_number ASC
     LIMIT $3`,
    [ctx.orgId, importId, MAX_FAILED_SAMPLE],
  );

  const failedSample = failedRows.map((r) => ({
    rowNumber: Number(r.row_number),
    reason: r.error_reason,
  }));
  const failedOmittedCount = Math.max(0, Number(imp.rows_failed) - failedSample.length);

  return {
    importId: imp.import_id,
    status: imp.status,
    finished:
      imp.status === "completed" ||
      imp.status === "completed_with_errors" ||
      imp.status === "refused",
    totalRows: Number(imp.total_rows),
    rowsDone: Number(imp.rows_done),
    rowsFailed: Number(imp.rows_failed),
    refusalReason: imp.refusal_reason,
    failedSample,
    failedOmittedCount,
    createdAt: imp.created_at,
    updatedAt: imp.updated_at,
  };
}
