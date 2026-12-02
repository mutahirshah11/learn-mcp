import { z } from "zod";
import type { SqlQueryFn } from "./db.js";
import { tenantKey, type TenantContext } from "./tenant.js";

export const CURRENCIES = ["PKR", "USD", "EUR", "GBP", "AED"] as const;
export type Currency = (typeof CURRENCIES)[number];

export const CompanySettingsSchema = z.object({
  currency: z.enum(CURRENCIES),
  fiscalYearStartMonth: z.number().int().min(1).max(12),
  salesThreshold: z.number().min(0).max(1_000_000_000),
  updatedAt: z.string(),
});

export type CompanySettings = z.infer<typeof CompanySettingsSchema>;

export const UpdateCompanySettingsSchema = z.object({
  currency: z.enum(CURRENCIES).optional(),
  fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
  salesThreshold: z.number().min(0).max(1_000_000_000).optional(),
});

const DEFAULT_SETTINGS: CompanySettings = {
  currency: "PKR",
  fiscalYearStartMonth: 1,
  salesThreshold: 5000,
  updatedAt: new Date(0).toISOString(),
};

const SETTINGS_CACHE_TTL_SECONDS = 300;

export async function getCompanySettings(
  kv: KVNamespace | undefined,
  query: SqlQueryFn,
  ctx: Pick<TenantContext, "orgId">,
): Promise<{ settings: CompanySettings; source: "kv_cache" | "database" | "default" }> {
  const cacheKey = tenantKey(ctx, "settings");

  if (kv) {
    const cached = await kv.get(cacheKey, "json");
    const parsed = CompanySettingsSchema.safeParse(cached);
    if (parsed.success) {
      return { settings: parsed.data, source: "kv_cache" };
    }
  }

  const rows = await query<{
    currency: Currency;
    fiscal_year_start_month: number;
    sales_threshold: number;
    updated_at: string;
  }>(
    `SELECT
       currency,
       fiscal_year_start_month::int AS fiscal_year_start_month,
       sales_threshold::float8 AS sales_threshold,
       updated_at::text AS updated_at
     FROM public.company_settings
     WHERE org_id = $1
     LIMIT 1`,
    [ctx.orgId],
  );

  const row = rows[0];
  const settings: CompanySettings = row
    ? {
        currency: row.currency,
        fiscalYearStartMonth: row.fiscal_year_start_month,
        salesThreshold: row.sales_threshold,
        updatedAt: row.updated_at,
      }
    : DEFAULT_SETTINGS;

  if (kv) {
    await kv.put(cacheKey, JSON.stringify(settings), {
      expirationTtl: SETTINGS_CACHE_TTL_SECONDS,
    });
  }

  return { settings, source: row ? "database" : "default" };
}

export async function updateCompanySettings(
  kv: KVNamespace | undefined,
  query: SqlQueryFn,
  ctx: Pick<TenantContext, "orgId">,
  patch: z.infer<typeof UpdateCompanySettingsSchema>,
): Promise<CompanySettings> {
  const current = (await getCompanySettings(undefined, query, ctx)).settings;
  const nextCurrency = patch.currency ?? current.currency;
  const nextFiscalMonth =
    patch.fiscalYearStartMonth ?? current.fiscalYearStartMonth;
  const nextThreshold = patch.salesThreshold ?? current.salesThreshold;

  const rows = await query<{
    currency: Currency;
    fiscal_year_start_month: number;
    sales_threshold: number;
    updated_at: string;
  }>(
    `INSERT INTO public.company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_at)
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (org_id) DO UPDATE SET
       currency = EXCLUDED.currency,
       fiscal_year_start_month = EXCLUDED.fiscal_year_start_month,
       sales_threshold = EXCLUDED.sales_threshold,
       updated_at = now()
     RETURNING
       currency,
       fiscal_year_start_month::int AS fiscal_year_start_month,
       sales_threshold::float8 AS sales_threshold,
       updated_at::text AS updated_at`,
    [ctx.orgId, nextCurrency, nextFiscalMonth, nextThreshold],
  );

  const updated: CompanySettings = {
    currency: rows[0]?.currency ?? nextCurrency,
    fiscalYearStartMonth:
      rows[0]?.fiscal_year_start_month ?? nextFiscalMonth,
    salesThreshold: rows[0]?.sales_threshold ?? nextThreshold,
    updatedAt: rows[0]?.updated_at ?? new Date().toISOString(),
  };

  // Invalidate tenant-scoped cache entry immediately on update
  if (kv) {
    await kv.delete(tenantKey(ctx, "settings"));
  }

  return updated;
}
