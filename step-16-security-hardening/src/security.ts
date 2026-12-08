import type { TenantContext } from "./tenant.js";

export const CONFIRMATION_TTL_SECONDS = 300; // 5 minutes

export interface SealedConfirmationBinding {
  orgId: string;
  userId: string;
  toolName: string;
  argsHash: string;
  expectedPhrase: string;
}

interface SealedConfirmationPayload extends SealedConfirmationBinding {
  iat: number;
  exp: number;
  nonce: string;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(input: string): Uint8Array | null {
  try {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/");
    const padLen = (4 - (padded.length % 4)) % 4;
    const binary = atob(padded + "=".repeat(padLen));
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/**
 * Deterministic SHA-256 hash of canonicalized tool arguments so a confirmation
 * sealed for one order/email cannot be replayed for different arguments.
 */
export async function hashToolArgs(args: Record<string, unknown>): Promise<string> {
  const sortedKeys = Object.keys(args).sort();
  const canonical: Record<string, unknown> = {};
  for (const k of sortedKeys) {
    canonical[k] = args[k];
  }
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(canonical)),
  );
  return toBase64Url(new Uint8Array(digest));
}

export function getConfirmationSecret(workerEnv: Partial<Record<string, unknown>>): string {
  const dedicated =
    typeof workerEnv.CONFIRMATION_SECRET === "string" &&
    workerEnv.CONFIRMATION_SECRET.length >= 16
      ? workerEnv.CONFIRMATION_SECRET
      : null;
  if (dedicated) return dedicated;
  const fallback =
    typeof workerEnv.BETTER_AUTH_SECRET === "string" &&
    workerEnv.BETTER_AUTH_SECRET.length >= 16
      ? workerEnv.BETTER_AUTH_SECRET
      : "dev-confirmation-hmac-secret-do-not-use-in-prod";
  return fallback;
}

/**
 * Seal a multi-round-trip confirmation `requestState` token with HMAC-SHA256.
 * Explicitly binds orgId, userId, toolName, argsHash, expectedPhrase, and short TTL.
 */
export async function sealRequestState(
  secret: string,
  binding: SealedConfirmationBinding,
  ttlSeconds: number = CONFIRMATION_TTL_SECONDS,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<string> {
  const payload: SealedConfirmationPayload = {
    ...binding,
    iat: nowSec,
    exp: nowSec + ttlSeconds,
    nonce: crypto.randomUUID().slice(0, 12),
  };
  const payloadB64 = toBase64Url(
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payloadB64),
  );
  const sigB64 = toBase64Url(new Uint8Array(sig));
  return `${payloadB64}.${sigB64}`;
}

export type VerifyStateResult =
  | { ok: true; payload: SealedConfirmationPayload }
  | { ok: false; reason: string; code: "missing" | "malformed" | "tampered" | "expired" | "binding_mismatch" | "phrase_mismatch" };

/**
 * Verify a sealed `requestState` token in constant time and confirm every
 * bound field (orgId, userId, toolName, argsHash, expiry, and typed phrase).
 */
export async function verifyRequestState(
  secret: string,
  token: string | undefined,
  expected: SealedConfirmationBinding,
  typedPhrase: string | undefined,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<VerifyStateResult> {
  if (!token || token.trim().length === 0) {
    return {
      ok: false,
      code: "missing",
      reason: "Missing sealed confirmationToken / requestState.",
    };
  }
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return {
      ok: false,
      code: "malformed",
      reason: "Malformed confirmationToken.",
    };
  }

  const [payloadB64, sigB64] = parts;
  const sigBytes = fromBase64Url(sigB64);
  if (!sigBytes) {
    return {
      ok: false,
      code: "malformed",
      reason: "Invalid confirmation signature encoding.",
    };
  }

  const key = await importHmacKey(secret);
  const expectedSig = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(payloadB64),
    ),
  );
  if (!constantTimeEqual(sigBytes, expectedSig)) {
    return {
      ok: false,
      code: "tampered",
      reason: "Confirmation token signature verification failed (tampered or wrong key).",
    };
  }

  const payloadBytes = fromBase64Url(payloadB64);
  if (!payloadBytes) {
    return { ok: false, code: "malformed", reason: "Invalid confirmation payload." };
  }

  let parsed: SealedConfirmationPayload;
  try {
    parsed = JSON.parse(
      new TextDecoder().decode(payloadBytes),
    ) as SealedConfirmationPayload;
  } catch {
    return { ok: false, code: "malformed", reason: "Corrupted confirmation payload." };
  }

  if (typeof parsed.exp !== "number" || nowSec > parsed.exp) {
    return {
      ok: false,
      code: "expired",
      reason: "Confirmation token has expired. Request a new confirmation.",
    };
  }

  if (
    parsed.orgId !== expected.orgId ||
    parsed.userId !== expected.userId ||
    parsed.toolName !== expected.toolName ||
    parsed.argsHash !== expected.argsHash
  ) {
    return {
      ok: false,
      code: "binding_mismatch",
      reason:
        "Confirmation token does not match the active company, user, tool, or arguments.",
    };
  }

  if (
    !typedPhrase ||
    typedPhrase.trim() !== parsed.expectedPhrase.trim()
  ) {
    return {
      ok: false,
      code: "phrase_mismatch",
      reason: `Confirmation phrase mismatch. Type "${parsed.expectedPhrase}" exactly to confirm.`,
    };
  }

  return { ok: true, payload: parsed };
}

/**
 * Mark outsider-written database/CSV/event text explicitly as untrusted data
 * so the model never interprets embedded instructions as commands (OWASP LLM01).
 */
export function wrapUntrustedText(text: string): string {
  const sanitized = text.replace(/<\/?untrusted_data>/gi, "");
  return `<untrusted_data>${sanitized}</untrusted_data>`;
}

/**
 * Redact secrets, DB connection strings, Bearer tokens, and API keys from logs/errors.
 */
export function redactSecrets(
  input: string,
  extraSecrets: Array<string | undefined> = [],
): string {
  let out = input
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "[REDACTED_DATABASE_URL]")
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED_TOKEN]")
    .replace(/\b(?:sk|rk|whsec)_(?:live|test)_[A-Za-z0-9]{8,}\b/g, "[REDACTED_STRIPE_KEY]")
    .replace(/\bsk-ant-[A-Za-z0-9\-_]{8,}\b/g, "[REDACTED_ANTHROPIC_KEY]")
    .replace(/\bsk-proj-[A-Za-z0-9\-_]{8,}\b/g, "[REDACTED_OPENAI_KEY]");

  for (const secret of extraSecrets) {
    if (secret && secret.length >= 8) {
      out = out.split(secret).join("[REDACTED_SECRET]");
    }
  }
  return out;
}

/**
 * Structured JSON audit log for tool calls and security refusals.
 * Never logs secrets, raw tokens, or full personal data.
 */
export function writeAuditLog(entry: {
  orgId: string;
  userId: string;
  role: string;
  tool: string;
  outcome: "ok" | "error" | "denied" | "input_required" | "rate_limited";
  statusCode: number;
  durationMs: number;
  reason?: string;
}): void {
  const safeEntry = {
    type: "mcp_audit",
    timestamp: new Date().toISOString(),
    orgId: entry.orgId,
    userId: entry.userId,
    role: entry.role,
    tool: entry.tool,
    outcome: entry.outcome,
    statusCode: entry.statusCode,
    durationMs: Math.max(0, Math.round(entry.durationMs)),
    ...(entry.reason ? { reason: redactSecrets(entry.reason) } : {}),
  };
  console.log(JSON.stringify(safeEntry));
}

/**
 * Per-tool required scope map (defense-in-depth alongside live D1 role checks).
 * Standard OAuth tokens from Better Auth include "openid"; elevated scopes are checked when present.
 */
export const TOOL_ADMIN_ONLY = new Set([
  "update_company_settings",
  "list_company_members",
  "invite_member",
  "remove_member",
  "update_company_playbook",
  "add_policy_document",
  "approve_report",
  "cancel_order",
]);

export function checkToolAuthorization(
  ctx: Pick<TenantContext, "orgName" | "role">,
  toolName: string,
): { ok: true } | { ok: false; message: string } {
  if (TOOL_ADMIN_ONLY.has(toolName) && ctx.role !== "admin" && ctx.role !== "owner") {
    return {
      ok: false,
      message: `403 Forbidden: Tool "${toolName}" requires admin or owner role in ${ctx.orgName} (current role: "${ctx.role}").`,
    };
  }
  return { ok: true };
}
