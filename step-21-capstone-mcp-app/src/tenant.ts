import { AsyncLocalStorage } from "node:async_hooks";

export type CompanyRole = "owner" | "admin" | "member";
export type TenantTier = "shared" | "enterprise";

export interface TenantContext {
  orgId: string;
  orgName: string;
  userId: string;
  userEmail: string;
  userName: string;
  role: CompanyRole;
  tier: TenantTier;
  dbBinding: string;
}

/**
 * Standard envelope carried by every queue message, Workflow param, task, and event
 * in Steps 12–16. Consumers re-verify membership & role in D1 before acting.
 */
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

const tenantStorage = new AsyncLocalStorage<TenantContext>();

export function runWithTenantContext<T>(
  context: TenantContext,
  fn: () => Promise<T>,
): Promise<T> {
  return tenantStorage.run(context, fn);
}

export function requireTenantContext(): TenantContext {
  const ctx = tenantStorage.getStore();
  if (!ctx) {
    throw new Error("Missing verified tenant context on request");
  }
  return ctx;
}

export function isAdminRole(role: CompanyRole): boolean {
  return role === "admin" || role === "owner";
}

function assertSafeSegment(segment: string, label: string): string {
  const cleaned = segment.trim();
  if (cleaned.length === 0 || cleaned.includes(":") || cleaned.includes("..")) {
    throw new Error(`Invalid ${label} segment for tenant-scoped key`);
  }
  return cleaned;
}

/**
 * Build a tenant-scoped Workers KV / cache key: `org:<orgId>:<part1>:<part2>...`.
 */
export function tenantKey(
  ctx: Pick<TenantContext, "orgId">,
  ...parts: string[]
): string {
  const org = assertSafeSegment(ctx.orgId, "orgId");
  if (parts.length === 0) {
    throw new Error("tenantKey requires at least one key part");
  }
  const safeParts = parts.map((p, idx) =>
    assertSafeSegment(p, `key part #${idx + 1}`),
  );
  return `org:${org}:${safeParts.join(":")}`;
}

/**
 * Build a tenant-scoped Durable Object name (used from Step 11 onward).
 * Defaults to per-user (`org:<orgId>:user:<userId>`); pass `scope: "org"` for company-wide objects.
 */
export function tenantObjectName(
  ctx: Pick<TenantContext, "orgId" | "userId">,
  scope: "user" | "org" = "user",
): string {
  const org = assertSafeSegment(ctx.orgId, "orgId");
  if (scope === "org") {
    return `org:${org}`;
  }
  const user = assertSafeSegment(ctx.userId, "userId");
  return `org:${org}:user:${user}`;
}

export function createTenantEnvelope(
  ctx: Pick<TenantContext, "orgId" | "userId">,
  requestId: string = crypto.randomUUID(),
): TenantEnvelope {
  return {
    orgId: assertSafeSegment(ctx.orgId, "orgId"),
    userId: assertSafeSegment(ctx.userId, "userId"),
    requestId: assertSafeSegment(requestId, "requestId"),
  };
}
