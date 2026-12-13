import { z } from "zod";
import { tenantKey, type TenantContext } from "./tenant.js";

export const CompanySettingsSchema = z.object({
  currency: z.string().min(3).max(6).default("USD"),
  timezone: z.string().min(2).max(64).default("Asia/Karachi"),
  poApprovalThreshold: z.number().min(0).max(1_000_000).default(500),
  updatedAt: z.string(),
});

export type CompanySettings = z.infer<typeof CompanySettingsSchema>;

const DEFAULT_SETTINGS: CompanySettings = {
  currency: "USD",
  timezone: "Asia/Karachi",
  poApprovalThreshold: 500,
  updatedAt: new Date(0).toISOString(),
};

export async function getCompanySettings(
  kv: KVNamespace,
  ctx: Pick<TenantContext, "orgId">,
): Promise<CompanySettings> {
  const key = tenantKey(ctx, "settings");
  const raw = await kv.get(key, "json");
  const parsed = CompanySettingsSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

export async function updateCompanySettings(
  kv: KVNamespace,
  ctx: Pick<TenantContext, "orgId">,
  patch: {
    currency?: string;
    timezone?: string;
    poApprovalThreshold?: number;
  },
): Promise<CompanySettings> {
  const current = await getCompanySettings(kv, ctx);
  const next: CompanySettings = {
    currency: patch.currency ?? current.currency,
    timezone: patch.timezone ?? current.timezone,
    poApprovalThreshold: patch.poApprovalThreshold ?? current.poApprovalThreshold,
    updatedAt: new Date().toISOString(),
  };
  await kv.put(tenantKey(ctx, "settings"), JSON.stringify(next));
  return next;
}
