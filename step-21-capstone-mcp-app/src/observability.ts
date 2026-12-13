import { redactSecrets } from "./security.js";

export interface SpanAttributes {
  orgId?: string;
  userId?: string;
  tool?: string;
  operation?: string;
  binding?: string;
  [key: string]: string | number | boolean | undefined;
}

/**
 * Emits a structured JSON trace span around DB, Queue, Workflow, or tool calls.
 * Picked up automatically by Cloudflare Workers Logs & Traces.
 * Never logs secrets or personal data.
 */
export async function withSpan<T>(
  spanName: string,
  attributes: SpanAttributes,
  fn: () => Promise<T>,
): Promise<T> {
  const spanId = crypto.randomUUID().slice(0, 12);
  const startedAt = Date.now();
  try {
    const result = await fn();
    console.log(
      JSON.stringify({
        type: "mcp_span",
        spanId,
        span: spanName,
        status: "ok",
        durationMs: Math.max(0, Date.now() - startedAt),
        timestamp: new Date().toISOString(),
        ...attributes,
      }),
    );
    return result;
  } catch (err) {
    const errorType = err instanceof Error ? err.name : "UnknownError";
    const errorMessage = redactSecrets(
      err instanceof Error ? err.message : String(err),
    );
    console.error(
      JSON.stringify({
        type: "mcp_span",
        spanId,
        span: spanName,
        status: "error",
        errorType,
        errorMessage,
        durationMs: Math.max(0, Date.now() - startedAt),
        timestamp: new Date().toISOString(),
        ...attributes,
      }),
    );
    throw err;
  }
}

/**
 * Structured JSON tool-call telemetry log (safe for Cloudflare Workers Logs queries).
 */
export function logToolCall(params: {
  tool: string;
  orgId: string;
  userId: string;
  durationMs: number;
  outcome: "ok" | "error" | "denied" | "input_required" | "rate_limited";
  errorType?: string;
}): void {
  console.log(
    JSON.stringify({
      type: "mcp_tool_call",
      timestamp: new Date().toISOString(),
      tool: params.tool,
      orgId: params.orgId,
      userId: params.userId,
      durationMs: Math.max(0, Math.round(params.durationMs)),
      outcome: params.outcome,
      ...(params.errorType ? { errorType: redactSecrets(params.errorType) } : {}),
    }),
  );
}
