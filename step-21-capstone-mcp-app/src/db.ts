import { Client } from "pg";
import type { TenantContext } from "./tenant.js";

export type SqlQueryFn = <T = Record<string, unknown>>(
  query: string,
  params?: unknown[],
) => Promise<T[]>;

interface HyperdriveLike {
  connectionString: string;
}

interface MultiTenantDbEnv {
  HYPERDRIVE?: HyperdriveLike;
  HYPERDRIVE_ENTERPRISE?: HyperdriveLike;
  CONNECTOR_DATABASE_URL?: string;
  ENTERPRISE_DATABASE_URL?: string;
  DATABASE_URL?: string;
}

export interface RoutedConnection {
  connectionString: string;
  viaHyperdrive: boolean;
  bindingUsed: string;
}

/**
 * Tenant Router: maps a verified TenantContext (tier + dbBinding) to the right
 * Postgres connection. Tools never know whether a company is on the shared or
 * dedicated enterprise tier.
 */
export function routeTenantConnection(
  workerEnv: Env,
  tenantCtx: Pick<TenantContext, "tier" | "dbBinding">,
): RoutedConnection {
  const dbEnv = workerEnv as unknown as MultiTenantDbEnv;

  if (
    tenantCtx.tier === "enterprise" ||
    tenantCtx.dbBinding === "HYPERDRIVE_ENTERPRISE"
  ) {
    if (dbEnv.HYPERDRIVE_ENTERPRISE?.connectionString) {
      return {
        connectionString: dbEnv.HYPERDRIVE_ENTERPRISE.connectionString,
        viaHyperdrive: true,
        bindingUsed: "HYPERDRIVE_ENTERPRISE",
      };
    }
    if (dbEnv.ENTERPRISE_DATABASE_URL) {
      return {
        connectionString: dbEnv.ENTERPRISE_DATABASE_URL,
        viaHyperdrive: false,
        bindingUsed: "ENTERPRISE_DATABASE_URL",
      };
    }
  }

  if (dbEnv.HYPERDRIVE?.connectionString) {
    return {
      connectionString: dbEnv.HYPERDRIVE.connectionString,
      viaHyperdrive: true,
      bindingUsed: "HYPERDRIVE",
    };
  }
  if (dbEnv.CONNECTOR_DATABASE_URL) {
    return {
      connectionString: dbEnv.CONNECTOR_DATABASE_URL,
      viaHyperdrive: false,
      bindingUsed: "CONNECTOR_DATABASE_URL",
    };
  }
  if (dbEnv.DATABASE_URL) {
    return {
      connectionString: dbEnv.DATABASE_URL,
      viaHyperdrive: false,
      bindingUsed: "DATABASE_URL",
    };
  }

  throw new Error(
    "No Postgres connection configured for tenant router. Bind HYPERDRIVE or set CONNECTOR_DATABASE_URL.",
  );
}

/**
 * Single entry point for all tenant-scoped Postgres queries across BOTH tiers.
 * Opens a transaction on the routed connection, sets `app.tenant_id` locally for
 * this transaction only (`set_config(..., true)`), runs `fn`, and commits.
 */
export async function forTenant<T>(
  workerEnv: Env,
  tenantCtx: Pick<TenantContext, "orgId" | "tier" | "dbBinding">,
  fn: (query: SqlQueryFn) => Promise<T>,
): Promise<T> {
  if (!tenantCtx.orgId || tenantCtx.orgId.trim().length === 0) {
    throw new Error("Missing tenant orgId in verified tenant context");
  }

  const { connectionString } = routeTenantConnection(workerEnv, tenantCtx);
  const client = new Client({ connectionString });
  await client.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [
      tenantCtx.orgId,
    ]);

    const query: SqlQueryFn = async <R = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<R[]> => {
      const result = await client.query(sql, params);
      return result.rows as R[];
    };

    const output = await fn(query);
    await client.query("COMMIT");
    return output;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    await client.end().catch(() => undefined);
  }
}
