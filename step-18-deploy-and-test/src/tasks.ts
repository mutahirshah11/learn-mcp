import { resolveTenantContextForEnvelope } from "./auth-tenant.js";
import { forTenant } from "./db.js";
import {
  createTenantEnvelope,
  type TenantContext,
} from "./tenant.js";
import {
  getSalesReportRecord,
  type SalesReportRecord,
} from "./workflows.js";

export type McpTaskLifecycleStatus =
  | "working"
  | "input_required"
  | "completed"
  | "failed"
  | "cancelled";

export interface McpTaskView {
  taskId: string;
  status: McpTaskLifecycleStatus;
  progressPercent: number;
  currentStep: string;
  statusMessage: string;
  pollIntervalMs: number;
  elicitation?: {
    mode: "form";
    message: string;
    requestedSchema: {
      type: "object";
      properties: {
        confirm: { type: "boolean"; title: string };
      };
      required: ["confirm"];
    };
  };
  result?: unknown;
  error?: string;
}

export function rangeDays(startDate: string, endDate: string): number {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
  return Math.floor((end - start) / (24 * 60 * 60 * 1000)) + 1;
}

export function isLargeReportRange(startDate: string, endDate: string): boolean {
  return rangeDays(startDate, endDate) > 366;
}

export function mapRecordToMcpTask(record: SalesReportRecord): McpTaskView {
  const days = rangeDays(record.startDate, record.endDate);

  if (record.status === "input_required") {
    return {
      taskId: record.runId,
      status: "input_required",
      progressPercent: record.progressPercent,
      currentStep: record.currentStep,
      statusMessage: `Report spans ${days} days (> 1 year). Confirmation required via tasks/update.`,
      pollIntervalMs: 3000,
      elicitation: {
        mode: "form",
        message: `This sales report covers ${days} days (${record.startDate} to ${record.endDate}), which exceeds 1 year. Confirm to continue running the Workflow.`,
        requestedSchema: {
          type: "object",
          properties: {
            confirm: {
              type: "boolean",
              title: "Confirm large multi-year sales report",
            },
          },
          required: ["confirm"],
        },
      },
    };
  }

  if (record.status === "published") {
    return {
      taskId: record.runId,
      status: "completed",
      progressPercent: 100,
      currentStep: "published",
      statusMessage: "Sales report published.",
      pollIntervalMs: 0,
      result: {
        runId: record.runId,
        startDate: record.startDate,
        endDate: record.endDate,
        publishedAt: record.publishedAt,
        summary: record.summary,
      },
    };
  }

  if (record.status === "cancelled") {
    return {
      taskId: record.runId,
      status: "cancelled",
      progressPercent: record.progressPercent,
      currentStep: "cancelled",
      statusMessage: record.refusalReason ?? "Task was cancelled.",
      pollIntervalMs: 0,
    };
  }

  if (record.status === "refused" || record.status === "failed") {
    return {
      taskId: record.runId,
      status: "failed",
      progressPercent: record.progressPercent,
      currentStep: record.currentStep,
      statusMessage: record.refusalReason ?? record.errorMessage ?? "Task failed.",
      pollIntervalMs: 0,
      error: record.refusalReason ?? record.errorMessage ?? "Task failed.",
    };
  }

  return {
    taskId: record.runId,
    status: "working",
    progressPercent: record.progressPercent,
    currentStep: record.currentStep,
    statusMessage:
      record.status === "awaiting_approval"
        ? "Draft summary ready; awaiting admin approval via approve_report."
        : `Running step: ${record.currentStep}`,
    pollIntervalMs: 2500,
  };
}

export async function startSalesReportTask(
  workerEnv: Env,
  ctx: TenantContext,
  input: { startDate: string; endDate: string },
): Promise<McpTaskView> {
  const taskId = `tsk_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const envelope = createTenantEnvelope(ctx);
  const requiresConfirmation = isLargeReportRange(input.startDate, input.endDate);
  const initialStatus = requiresConfirmation ? "input_required" : "running";
  const initialStep = requiresConfirmation ? "awaiting_size_confirmation" : "queued";

  await forTenant(workerEnv, ctx, async (query) => {
    await query(
      `INSERT INTO public.sales_reports
         (org_id, run_id, user_id, start_date, end_date, status, current_step, progress_percent)
       VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, 5)`,
      [
        ctx.orgId,
        taskId,
        ctx.userId,
        input.startDate,
        input.endDate,
        initialStatus,
        initialStep,
      ],
    );
  });

  await workerEnv.GENERATE_SALES_REPORT.create({
    id: taskId,
    params: {
      envelope,
      runId: taskId,
      startDate: input.startDate,
      endDate: input.endDate,
      requiresConfirmation,
    },
  });

  return mapRecordToMcpTask({
    runId: taskId,
    orgId: ctx.orgId,
    userId: ctx.userId,
    startDate: input.startDate,
    endDate: input.endDate,
    status: initialStatus,
    currentStep: initialStep,
    progressPercent: 5,
    summary: null,
    approvedByUserId: null,
    publishedAt: null,
    refusalReason: null,
    errorMessage: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
}

export async function getMcpTask(
  workerEnv: Env,
  ctx: TenantContext,
  taskId: string,
  options?: { runWithTenant?: typeof forTenant },
): Promise<McpTaskView | null> {
  const runTenant = options?.runWithTenant ?? forTenant;
  const record = await runTenant(workerEnv, ctx, (query) =>
    getSalesReportRecord(query, ctx.orgId, taskId),
  );
  if (!record) return null;
  return mapRecordToMcpTask(record);
}

export async function cancelMcpTask(
  workerEnv: Env,
  ctx: TenantContext,
  taskId: string,
  reason: string = "Cancelled by user.",
  options?: {
    runWithTenant?: typeof forTenant;
    terminateWorkflow?: (id: string) => Promise<void>;
  },
): Promise<{ ok: true; task: McpTaskView } | { ok: false; code: number; message: string }> {
  const runTenant = options?.runWithTenant ?? forTenant;
  const record = await runTenant(workerEnv, ctx, (query) =>
    getSalesReportRecord(query, ctx.orgId, taskId),
  );
  if (!record) {
    return { ok: false, code: -32602, message: `Task "${taskId}" not found.` };
  }

  const terminate =
    options?.terminateWorkflow ??
    (async (id: string) => {
      const instance = await workerEnv.GENERATE_SALES_REPORT.get(id);
      await instance.terminate();
    });
  await terminate(taskId).catch(() => undefined);

  await runTenant(workerEnv, ctx, async (query) => {
    await query(
      `UPDATE public.sales_reports
       SET status = 'cancelled', current_step = 'cancelled', refusal_reason = $3, updated_at = now()
       WHERE org_id = $1 AND run_id = $2`,
      [ctx.orgId, taskId, reason],
    );
  });

  return {
    ok: true,
    task: mapRecordToMcpTask({
      ...record,
      status: "cancelled",
      currentStep: "cancelled",
      refusalReason: reason,
    }),
  };
}

/**
 * Handle `tasks/update` for a task waiting in `input_required`:
 * 1. Verifies the task belongs to the caller's company AND exact starter userId.
 * 2. Re-verifies live D1 membership (Authority at run time). If the user was removed
 *    while waiting in `input_required`, cancels the task and terminates the Workflow.
 * 3. If confirmed, sends `large-report-confirm` event to resume the Workflow; if declined, cancels it.
 */
export async function updateMcpTaskInput(
  workerEnv: Env,
  ctx: TenantContext,
  taskId: string,
  input: { confirm: boolean },
  options?: {
    runWithTenant?: typeof forTenant;
    sendWorkflowEvent?: (id: string, payload: Record<string, unknown>) => Promise<void>;
    terminateWorkflow?: (id: string) => Promise<void>;
  },
): Promise<{ ok: true; task: McpTaskView } | { ok: false; code: number; message: string }> {
  const runTenant = options?.runWithTenant ?? forTenant;
  const record = await runTenant(workerEnv, ctx, (query) =>
    getSalesReportRecord(query, ctx.orgId, taskId),
  );
  if (!record) {
    return { ok: false, code: -32602, message: `Task "${taskId}" not found.` };
  }

  if (record.userId !== ctx.userId) {
    return {
      ok: false,
      code: -32602,
      message: "Only the user who started this task can submit its confirmation input.",
    };
  }

  if (record.status !== "input_required") {
    return {
      ok: false,
      code: -32602,
      message: `Task "${taskId}" is currently "${record.status}" (not waiting for input).`,
    };
  }

  // Authority at run time: re-check live membership in D1
  const liveCtx = await resolveTenantContextForEnvelope(workerEnv.DB, {
    orgId: ctx.orgId,
    userId: record.userId,
  });
  if (!liveCtx) {
    return cancelMcpTask(
      workerEnv,
      ctx,
      taskId,
      "Task cancelled: starter is no longer a member of this company.",
      {
        runWithTenant: runTenant,
        terminateWorkflow: options?.terminateWorkflow,
      },
    );
  }

  if (!input.confirm) {
    return cancelMcpTask(
      workerEnv,
      ctx,
      taskId,
      "Task cancelled: user declined large report confirmation.",
      {
        runWithTenant: runTenant,
        terminateWorkflow: options?.terminateWorkflow,
      },
    );
  }

  const sendEvent =
    options?.sendWorkflowEvent ??
    (async (id: string, payload: Record<string, unknown>) => {
      const instance = await workerEnv.GENERATE_SALES_REPORT.get(id);
      await instance.sendEvent({ type: "large-report-confirm", payload });
    });

  await sendEvent(taskId, {
    confirmed: true,
    userId: ctx.userId,
    orgId: ctx.orgId,
  });

  await runTenant(workerEnv, ctx, async (query) => {
    await query(
      `UPDATE public.sales_reports
       SET status = 'running', current_step = 'reading_orders', progress_percent = 15, updated_at = now()
       WHERE org_id = $1 AND run_id = $2`,
      [ctx.orgId, taskId],
    );
  });

  return {
    ok: true,
    task: mapRecordToMcpTask({
      ...record,
      status: "running",
      currentStep: "reading_orders",
      progressPercent: 15,
    }),
  };
}
