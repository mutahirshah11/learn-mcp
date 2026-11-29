import { Client } from "pg";
import type { AuthContext } from "./auth-context.js";

export type SqlQueryFn = <T = Record<string, unknown>>(
  query: string,
  params?: unknown[],
) => Promise<T[]>;

interface HyperdriveLike {
  connectionString: string;
}

interface DbEnv {
  HYPERDRIVE?: HyperdriveLike;
  CONNECTOR_DATABASE_URL?: string;
  DATABASE_URL?: string;
}

export function resolveConnectionInfo(workerEnv: Env): {
  connectionString: string;
  viaHyperdrive: boolean;
} {
  const dbEnv = workerEnv as unknown as DbEnv;
  if (dbEnv.HYPERDRIVE?.connectionString) {
    return {
      connectionString: dbEnv.HYPERDRIVE.connectionString,
      viaHyperdrive: true,
    };
  }
  if (dbEnv.CONNECTOR_DATABASE_URL) {
    return {
      connectionString: dbEnv.CONNECTOR_DATABASE_URL,
      viaHyperdrive: false,
    };
  }
  if (dbEnv.DATABASE_URL) {
    return {
      connectionString: dbEnv.DATABASE_URL,
      viaHyperdrive: false,
    };
  }
  throw new Error(
    "No Postgres connection configured. Bind HYPERDRIVE in wrangler.jsonc or set CONNECTOR_DATABASE_URL / DATABASE_URL.",
  );
}

/**
 * Single entry point for all tenant-scoped Postgres work (Book Lesson 19.9).
 * Opens a transaction on a pooled connection, sets `app.tenant_id` locally for
 * THIS transaction only via `set_config('app.tenant_id', $1, true)`, runs `fn`,
 * and commits (or rolls back on error). Never leaks tenant state across pooled requests.
 */
export async function forTenant<T>(
  workerEnv: Env,
  authCtx: Pick<AuthContext, "orgId">,
  fn: (query: SqlQueryFn) => Promise<T>,
): Promise<T> {
  if (!authCtx.orgId || authCtx.orgId.trim().length === 0) {
    throw new Error("Missing tenant orgId in verified auth context");
  }

  const { connectionString } = resolveConnectionInfo(workerEnv);
  const client = new Client({ connectionString });
  await client.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [
      authCtx.orgId,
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
