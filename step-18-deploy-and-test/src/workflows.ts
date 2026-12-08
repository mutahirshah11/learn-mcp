import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { resolveTenantContextForEnvelope } from "./auth-tenant.js";
import { forTenant, type SqlQueryFn } from "./db.js";
import {
  createTenantEnvelope,
  isAdminRole,
  type TenantContext,
  type TenantEnvelope,
} from "./tenant.js";

export interface SalesReportWorkflowParams {
  envelope: TenantEnvelope;
  runId: string;
  startDate: string;
  endDate: string;
  requiresConfirmation?: boolean;
}

export interface SalesReportSummary {
  startDate: string;
  endDate: string;
  orderCount: number;
  totalRevenue: number;
  byMonth: Array<{ month: string; revenue: number; orders: number }>;
  byProduct: Array<{ sku: string; name: string; revenue: number; quantity: number }>;
  byCustomer: Array<{ customerId: string; name: string; revenue: number; orders: number }>;
}

export interface SalesReportRecord {
  runId: string;
  orgId: string;
  userId: string;
  startDate: string;
  endDate: string;
  status:
    | "running"
    | "input_required"
    | "awaiting_approval"
    | "published"
    | "refused"
    | "failed"
    | "cancelled";
  currentStep: string;
  progressPercent: number;
  summary: SalesReportSummary | null;
  approvedByUserId: string | null;
  publishedAt: string | null;
  refusalReason: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ManagerApprovalPayload {
  approverUserId: string;
  approverOrgId: string;
  note?: string;
}

const PAGE_SIZE = 200;

export async function buildSalesReportSummary(
  query: SqlQueryFn,
  orgId: string,
  startDate: string,
  endDate: string,
): Promise<SalesReportSummary> {
  const monthMap = new Map<string, { revenue: number; orders: Set<string> }>();
  const productMap = new Map<
    string,
    { sku: string; name: string; revenue: number; quantity: number }
  >();
  const customerMap = new Map<
    string,
    { customerId: string; name: string; revenue: number; orders: Set<string> }
  >();
  const seenOrders = new Set<string>();
  let totalRevenue = 0;

  let offset = 0;
  for (let page = 0; page < 50; page++) {
    const rows = await query<{
      order_id: string;
      order_date: string;
      customer_id: string;
      customer_name: string;
      sku: string;
      product_name: string;
      quantity: number;
      line_total: number;
    }>(
      `SELECT o.order_id,
              to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
              c.customer_id,
              c.name AS customer_name,
              p.sku,
              p.name AS product_name,
              oi.quantity::int AS quantity,
              (oi.quantity * oi.unit_price)::float8 AS line_total
       FROM public.orders o
       JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
       JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
       WHERE o.org_id = $1
         AND o.status <> 'cancelled'
         AND o.order_date >= $2::date
         AND o.order_date <= $3::date
       ORDER BY o.order_date ASC, o.order_id ASC, oi.line_no ASC
       LIMIT $4 OFFSET $5`,
      [orgId, startDate, endDate, PAGE_SIZE, offset],
    );

    for (const r of rows) {
      const rev = Math.round(Number(r.line_total) * 100) / 100;
      totalRevenue = Math.round((totalRevenue + rev) * 100) / 100;
      seenOrders.add(r.order_id);

      const month = r.order_date.slice(0, 7);
      const m = monthMap.get(month) ?? { revenue: 0, orders: new Set<string>() };
      m.revenue = Math.round((m.revenue + rev) * 100) / 100;
      m.orders.add(r.order_id);
      monthMap.set(month, m);

      const p = productMap.get(r.sku) ?? {
        sku: r.sku,
        name: r.product_name,
        revenue: 0,
        quantity: 0,
      };
      p.revenue = Math.round((p.revenue + rev) * 100) / 100;
      p.quantity += Number(r.quantity);
      productMap.set(r.sku, p);

      const c = customerMap.get(r.customer_id) ?? {
        customerId: r.customer_id,
        name: r.customer_name,
        revenue: 0,
        orders: new Set<string>(),
      };
      c.revenue = Math.round((c.revenue + rev) * 100) / 100;
      c.orders.add(r.order_id);
      customerMap.set(r.customer_id, c);
    }

    if (rows.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  return {
    startDate,
    endDate,
    orderCount: seenOrders.size,
    totalRevenue,
    byMonth: [...monthMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, v]) => ({ month, revenue: v.revenue, orders: v.orders.size })),
    byProduct: [...productMap.values()]
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 15),
    byCustomer: [...customerMap.values()]
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 15)
      .map((v) => ({
        customerId: v.customerId,
        name: v.name,
        revenue: v.revenue,
        orders: v.orders.size,
      })),
  };
}

/**
 * Authority at run time check right before publishing a sales report:
 * - Approver must STILL be an admin/owner of envelope.orgId in D1.
 * - Starter must STILL be a member of envelope.orgId in D1.
 * If either check fails, marks the report `refused` with a clear reason and never publishes.
 */
export async function verifyAndPublishReport(
  workerEnv: Env,
  input: {
    envelope: TenantEnvelope;
    runId: string;
    approverUserId: string;
    approverOrgId: string;
  },
  options?: { runWithTenant?: typeof forTenant },
): Promise<{ published: boolean; status: "published" | "refused"; reason?: string }> {
  const runTenant = options?.runWithTenant ?? forTenant;

  if (input.approverOrgId !== input.envelope.orgId) {
    const reason =
      "Cross-company approval rejected: approver does not belong to the report's company.";
    await runTenant(
      workerEnv,
      { orgId: input.envelope.orgId, tier: "shared", dbBinding: "HYPERDRIVE" },
      async (query) => {
        await query(
          `UPDATE public.sales_reports
           SET status = 'refused', current_step = 'refused', refusal_reason = $3, updated_at = now()
           WHERE org_id = $1 AND run_id = $2`,
          [input.envelope.orgId, input.runId, reason],
        );
      },
    );
    return { published: false, status: "refused", reason };
  }

  const [approverCtx, starterCtx] = await Promise.all([
    resolveTenantContextForEnvelope(workerEnv.DB, {
      orgId: input.envelope.orgId,
      userId: input.approverUserId,
    }),
    resolveTenantContextForEnvelope(workerEnv.DB, input.envelope),
  ]);

  if (!approverCtx || !isAdminRole(approverCtx.role)) {
    const reason = !approverCtx
      ? "Report not published: approver is no longer a member of this company."
      : `Report not published: approver's current role is "${approverCtx.role}" (admin or owner required).`;
    await runTenant(
      workerEnv,
      { orgId: input.envelope.orgId, tier: "shared", dbBinding: "HYPERDRIVE" },
      async (query) => {
        await query(
          `UPDATE public.sales_reports
           SET status = 'refused', current_step = 'refused', refusal_reason = $3, updated_at = now()
           WHERE org_id = $1 AND run_id = $2`,
          [input.envelope.orgId, input.runId, reason],
        );
      },
    );
    return { published: false, status: "refused", reason };
  }

  if (!starterCtx) {
    const reason =
      "Report not published: the user who started this report is no longer a member of this company.";
    await runTenant(workerEnv, approverCtx, async (query) => {
      await query(
        `UPDATE public.sales_reports
         SET status = 'refused', current_step = 'refused', refusal_reason = $3, updated_at = now()
         WHERE org_id = $1 AND run_id = $2`,
        [input.envelope.orgId, input.runId, reason],
      );
    });
    return { published: false, status: "refused", reason };
  }

  await runTenant(workerEnv, approverCtx, async (query) => {
    await query(
      `UPDATE public.sales_reports
       SET status = 'published',
           current_step = 'published',
           progress_percent = 100,
           approved_by_user_id = $3,
           published_at = COALESCE(published_at, now()),
           updated_at = now()
       WHERE org_id = $1 AND run_id = $2`,
      [input.envelope.orgId, input.runId, approverCtx.userId],
    );
  });

  return { published: true, status: "published" };
}

export class GenerateSalesReportWorkflow extends WorkflowEntrypoint<
  Env,
  SalesReportWorkflowParams
> {
  async run(
    event: WorkflowEvent<SalesReportWorkflowParams>,
    step: WorkflowStep,
  ) {
    const { envelope, runId, startDate, endDate, requiresConfirmation } =
      event.payload;

    // Optional Step 0 (Step 14 Tasks): pause in input_required for >1-year reports
    if (requiresConfirmation) {
      const confirmation = await step.waitForEvent<{
        confirmed: boolean;
        userId: string;
        orgId: string;
      }>("large-report-confirm", {
        type: "large-report-confirm",
        timeout: "24 hours",
      });

      const starterStillActive = await step.do(
        "verify-starter-after-confirm",
        async () => {
          const liveCtx = await resolveTenantContextForEnvelope(
            this.env.DB,
            envelope,
          );
          if (!liveCtx || !confirmation.payload.confirmed) {
            return { ok: false };
          }
          return { ok: true };
        },
      );

      if (!starterStillActive.ok) {
        return {
          runId,
          status: "cancelled",
          published: false,
          reason: "Large report confirmation declined or starter removed.",
        };
      }
    }

    // Step 1: Idempotent initialization of the report row
    await step.do("init-report-record", async () => {
      const liveCtx = await resolveTenantContextForEnvelope(
        this.env.DB,
        envelope,
      );
      if (!liveCtx) {
        throw new Error("Starter is no longer a member of the company.");
      }
      await forTenant(this.env, liveCtx, async (query) => {
        await query(
          `INSERT INTO public.sales_reports
             (org_id, run_id, user_id, start_date, end_date, status, current_step, progress_percent)
           VALUES ($1, $2, $3, $4::date, $5::date, 'running', 'reading_orders', 15)
           ON CONFLICT (org_id, run_id)
           DO UPDATE SET status = 'running', current_step = 'reading_orders', progress_percent = 15, updated_at = now()`,
          [envelope.orgId, runId, envelope.userId, startDate, endDate],
        );
      });
      return { initialized: true };
    });

    // Step 2: Idempotent paged read + aggregation in Neon via forTenant
    const summary = await step.do("read-and-summarize-orders", async () => {
      const liveCtx = await resolveTenantContextForEnvelope(
        this.env.DB,
        envelope,
      );
      if (!liveCtx) {
        throw new Error("Starter is no longer a member of the company.");
      }
      return forTenant(this.env, liveCtx, (query) =>
        buildSalesReportSummary(query, liveCtx.orgId, startDate, endDate),
      );
    });

    // Step 3: Idempotent save of draft summary & transition to awaiting_approval
    await step.do("save-draft-report", async () => {
      const liveCtx = await resolveTenantContextForEnvelope(
        this.env.DB,
        envelope,
      );
      if (!liveCtx) {
        throw new Error("Starter is no longer a member of the company.");
      }
      await forTenant(this.env, liveCtx, async (query) => {
        await query(
          `UPDATE public.sales_reports
           SET summary_json = $3::jsonb,
               status = 'awaiting_approval',
               current_step = 'awaiting_approval',
               progress_percent = 75,
               updated_at = now()
           WHERE org_id = $1 AND run_id = $2`,
          [envelope.orgId, runId, JSON.stringify(summary)],
        );
      });
      return { saved: true };
    });

    // Step 4: Pause durably (zero CPU) until an admin approves via approve_report
    const approvalEvent = await step.waitForEvent<ManagerApprovalPayload>(
      "wait-for-manager-approval",
      {
        type: "manager-approval",
        timeout: "7 days",
      },
    );

    // Step 5: Re-verify live approver admin role + starter membership before publishing
    const publishResult = await step.do(
      "verify-and-publish-report",
      async () => {
        return verifyAndPublishReport(this.env, {
          envelope,
          runId,
          approverUserId: approvalEvent.payload.approverUserId,
          approverOrgId: approvalEvent.payload.approverOrgId,
        });
      },
    );

    return {
      runId,
      status: publishResult.status,
      published: publishResult.published,
      reason: publishResult.reason ?? null,
      orderCount: summary.orderCount,
      totalRevenue: summary.totalRevenue,
    };
  }
}

export async function startSalesReportRun(
  workerEnv: Env,
  ctx: TenantContext,
  input: { startDate: string; endDate: string },
): Promise<{ runId: string; startDate: string; endDate: string; status: "running" }> {
  const runId = `rpt_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const envelope = createTenantEnvelope(ctx);

  await forTenant(workerEnv, ctx, async (query) => {
    await query(
      `INSERT INTO public.sales_reports
         (org_id, run_id, user_id, start_date, end_date, status, current_step, progress_percent)
       VALUES ($1, $2, $3, $4::date, $5::date, 'running', 'queued', 5)`,
      [ctx.orgId, runId, ctx.userId, input.startDate, input.endDate],
    );
  });

  await workerEnv.GENERATE_SALES_REPORT.create({
    id: runId,
    params: {
      envelope,
      runId,
      startDate: input.startDate,
      endDate: input.endDate,
    },
  });

  return {
    runId,
    startDate: input.startDate,
    endDate: input.endDate,
    status: "running",
  };
}

export async function getSalesReportRecord(
  query: SqlQueryFn,
  orgId: string,
  runId: string,
): Promise<SalesReportRecord | null> {
  const rows = await query<{
    run_id: string;
    org_id: string;
    user_id: string;
    start_date: string;
    end_date: string;
    status: SalesReportRecord["status"];
    current_step: string;
    progress_percent: number;
    summary_json: SalesReportSummary | null;
    approved_by_user_id: string | null;
    published_at: string | null;
    refusal_reason: string | null;
    error_message: string | null;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT run_id, org_id, user_id,
            to_char(start_date, 'YYYY-MM-DD') AS start_date,
            to_char(end_date, 'YYYY-MM-DD') AS end_date,
            status, current_step, progress_percent, summary_json,
            approved_by_user_id, published_at::text AS published_at,
            refusal_reason, error_message,
            created_at::text AS created_at, updated_at::text AS updated_at
     FROM public.sales_reports
     WHERE org_id = $1 AND run_id = $2
     LIMIT 1`,
    [orgId, runId],
  );

  const r = rows[0];
  if (!r) return null;

  return {
    runId: r.run_id,
    orgId: r.org_id,
    userId: r.user_id,
    startDate: r.start_date,
    endDate: r.end_date,
    status: r.status,
    currentStep: r.current_step,
    progressPercent: Number(r.progress_percent),
    summary: r.summary_json,
    approvedByUserId: r.approved_by_user_id,
    publishedAt: r.published_at,
    refusalReason: r.refusal_reason,
    errorMessage: r.error_message,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
