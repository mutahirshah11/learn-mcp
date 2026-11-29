import { neon } from "@neondatabase/serverless";

export type SqlQueryFn = <T = Record<string, unknown>>(
  query: string,
  params?: unknown[],
) => Promise<T[]>;

export function createNeonQuery(workerEnv: Env): SqlQueryFn {
  const databaseUrl = (workerEnv as unknown as { DATABASE_URL?: string })
    .DATABASE_URL;
  if (!databaseUrl || databaseUrl.trim().length === 0) {
    throw new Error(
      "DATABASE_URL is not configured. Set it with `wrangler secret put DATABASE_URL` (or in .dev.vars locally).",
    );
  }

  const sql = neon(databaseUrl);
  return async <T = Record<string, unknown>>(
    query: string,
    params: unknown[] = [],
  ): Promise<T[]> => {
    const rows = await sql.query(query, params);
    return rows as T[];
  };
}
