-- Tenant isolation tier registry in D1 (auth DB)
-- Maps each company (org_id) to its isolation tier and database binding name.
CREATE TABLE IF NOT EXISTS "tenants" (
  "org_id" TEXT PRIMARY KEY NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
  "tier" TEXT NOT NULL DEFAULT 'shared' CHECK ("tier" IN ('shared', 'enterprise')),
  "db_binding" TEXT NOT NULL DEFAULT 'HYPERDRIVE',
  "created_at" TEXT NOT NULL
);
