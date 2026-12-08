import type { JWTPayload } from "jose";
import { normalizeRole } from "./auth.js";
import type {
  CompanyRole,
  TenantContext,
  TenantEnvelope,
  TenantTier,
} from "./tenant.js";

function normalizeTier(raw: string | null | undefined): TenantTier {
  return raw === "enterprise" ? "enterprise" : "shared";
}

/**
 * Resolve verified JWT claims into a full live TenantContext by querying D1
 * on EVERY request (member + organization + user + tenants tier table).
 * Removed members or demoted admins take effect immediately on the next call.
 */
export async function resolveTenantContextFromClaims(
  db: D1Database,
  claims: JWTPayload,
): Promise<TenantContext | null> {
  const userId = typeof claims.sub === "string" ? claims.sub : null;
  if (!userId) return null;

  const tokenOrgId =
    typeof claims.org_id === "string" && claims.org_id.length > 0
      ? claims.org_id
      : null;

  const query = tokenOrgId
    ? db
        .prepare(
          `SELECT u.id AS userId, u.email AS userEmail, u.name AS userName,
                  o.id AS orgId, o.name AS orgName, m.role AS role,
                  COALESCE(t.tier, 'shared') AS tier,
                  COALESCE(t.db_binding, 'HYPERDRIVE') AS dbBinding
           FROM "member" m
           JOIN "organization" o ON o.id = m.organizationId
           JOIN "user" u ON u.id = m.userId
           LEFT JOIN "tenants" t ON t.org_id = o.id
           WHERE m.userId = ? AND m.organizationId = ?
           LIMIT 1`,
        )
        .bind(userId, tokenOrgId)
    : db
        .prepare(
          `SELECT u.id AS userId, u.email AS userEmail, u.name AS userName,
                  o.id AS orgId, o.name AS orgName, m.role AS role,
                  COALESCE(t.tier, 'shared') AS tier,
                  COALESCE(t.db_binding, 'HYPERDRIVE') AS dbBinding
           FROM "member" m
           JOIN "organization" o ON o.id = m.organizationId
           JOIN "user" u ON u.id = m.userId
           LEFT JOIN "tenants" t ON t.org_id = o.id
           WHERE m.userId = ?
           ORDER BY m.createdAt ASC
           LIMIT 1`,
        )
        .bind(userId);

  const row = await query.first<{
    userId: string;
    userEmail: string;
    userName: string;
    orgId: string;
    orgName: string;
    role: string;
    tier: string;
    dbBinding: string;
  }>();

  if (!row) return null;

  return {
    orgId: row.orgId,
    orgName: row.orgName,
    userId: row.userId,
    userEmail: row.userEmail,
    userName: row.userName,
    role: normalizeRole(row.role),
    tier: normalizeTier(row.tier),
    dbBinding: row.dbBinding || "HYPERDRIVE",
  };
}

/**
 * Re-verify a background job's TenantEnvelope (orgId + userId) against live D1
 * membership and role right before performing any consequential write/publish action.
 * Returns null if the user was removed from the company.
 */
export async function resolveTenantContextForEnvelope(
  db: D1Database,
  envelope: Pick<TenantEnvelope, "orgId" | "userId">,
): Promise<TenantContext | null> {
  return resolveTenantContextFromClaims(db, {
    sub: envelope.userId,
    org_id: envelope.orgId,
  });
}

export async function listUserCompanies(
  db: D1Database,
  userId: string,
): Promise<
  Array<{
    orgId: string;
    name: string;
    role: CompanyRole;
    tier: TenantTier;
  }>
> {
  const res = await db
    .prepare(
      `SELECT o.id AS orgId, o.name AS name, m.role AS role,
              COALESCE(t.tier, 'shared') AS tier
       FROM "member" m
       JOIN "organization" o ON o.id = m.organizationId
       LEFT JOIN "tenants" t ON t.org_id = o.id
       WHERE m.userId = ?
       ORDER BY m.createdAt ASC`,
    )
    .bind(userId)
    .all<{ orgId: string; name: string; role: string; tier: string }>();

  return (res.results ?? []).map((r) => ({
    orgId: r.orgId,
    name: r.name,
    role: normalizeRole(r.role),
    tier: normalizeTier(r.tier),
  }));
}

export async function inviteCompanyMember(
  db: D1Database,
  input: {
    orgId: string;
    inviterId: string;
    email: string;
    role: "admin" | "member";
  },
): Promise<{ invitationId: string; email: string; role: "admin" | "member"; expiresAt: string }> {
  const invitationId = `inv_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();

  await db
    .prepare(
      `INSERT INTO "invitation" ("id", "organizationId", "email", "role", "status", "expiresAt", "createdAt", "inviterId")
       VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
    )
    .bind(
      invitationId,
      input.orgId,
      input.email.toLowerCase(),
      input.role,
      expiresAt,
      now.toISOString(),
      input.inviterId,
    )
    .run();

  return {
    invitationId,
    email: input.email.toLowerCase(),
    role: input.role,
    expiresAt,
  };
}

export async function removeCompanyMemberByEmail(
  db: D1Database,
  input: {
    orgId: string;
    actingUserId: string;
    memberEmail: string;
  },
): Promise<{ removed: boolean; reason?: string; email?: string }> {
  const target = await db
    .prepare(
      `SELECT m.id AS memberId, m.userId AS userId, m.role AS role, u.email AS email
       FROM "member" m
       JOIN "user" u ON u.id = m.userId
       WHERE m.organizationId = ? AND LOWER(u.email) = LOWER(?)
       LIMIT 1`,
    )
    .bind(input.orgId, input.memberEmail)
    .first<{ memberId: string; userId: string; role: string; email: string }>();

  if (!target) {
    return {
      removed: false,
      reason: `No member with email "${input.memberEmail}" was found in this company.`,
    };
  }

  if (target.userId === input.actingUserId) {
    return {
      removed: false,
      reason: "You cannot remove yourself from the company.",
    };
  }

  if (target.role === "owner") {
    return {
      removed: false,
      reason: "Company owners cannot be removed through this tool.",
    };
  }

  await db
    .prepare(`DELETE FROM "member" WHERE "id" = ? AND "organizationId" = ?`)
    .bind(target.memberId, input.orgId)
    .run();

  return { removed: true, email: target.email };
}
