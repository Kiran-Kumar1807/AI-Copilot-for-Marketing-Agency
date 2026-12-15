import type { SupabaseClient } from "@supabase/supabase-js";

export type QuotaProvider = "groq" | "gemini" | "cloudflare_ai" | "serpapi" | "serper" | "duckduckgo";

export interface QuotaStatus {
  provider: QuotaProvider;
  metric: string;
  periodKey: string;
  used: number;
  limit: number;
  percentUsed: number;
  warning: boolean;
  exhausted: boolean;
}

export class QuotaExhaustedError extends Error {
  readonly provider: QuotaProvider;
  constructor(provider: QuotaProvider, message: string) {
    super(message);
    this.name = "QuotaExhaustedError";
    this.provider = provider;
  }
}

export function getPeriodKey(scope: "day" | "month" | "lifetime"): string {
  const now = new Date();
  if (scope === "day") {
    return now.toISOString().slice(0, 10); // YYYY-MM-DD
  }
  if (scope === "month") {
    return now.toISOString().slice(0, 7); // YYYY-MM
  }
  return "lifetime";
}

export const PROVIDER_LIMITS: Record<
  QuotaProvider,
  { metric: string; scope: "day" | "month" | "lifetime"; limit: number }
> = {
  groq: { metric: "tokens", scope: "day", limit: 200_000 },
  gemini: { metric: "tokens", scope: "day", limit: 250_000 },
  cloudflare_ai: { metric: "neurons", scope: "day", limit: 10_000 },
  serpapi: { metric: "searches", scope: "month", limit: 250 },
  serper: { metric: "searches", scope: "lifetime", limit: 2_500 },
  duckduckgo: { metric: "searches", scope: "day", limit: 100 },
};

export async function getQuotaStatus(
  supabase: SupabaseClient,
  agencyId: string,
  provider: QuotaProvider
): Promise<QuotaStatus> {
  const cfg = PROVIDER_LIMITS[provider];
  const periodKey = getPeriodKey(cfg.scope);

  const { data } = await supabase
    .from("quota_usage")
    .select("used_amount, limit_amount")
    .eq("agency_id", agencyId)
    .eq("provider", provider)
    .eq("metric", cfg.metric)
    .eq("period_key", periodKey)
    .maybeSingle();

  const used = Number(data?.used_amount ?? 0);
  const limit = Number(data?.limit_amount ?? cfg.limit);
  const percentUsed = limit > 0 ? Math.round((used / limit) * 100) : 100;

  return {
    provider,
    metric: cfg.metric,
    periodKey,
    used,
    limit,
    percentUsed,
    warning: percentUsed >= 80,
    exhausted: used >= limit,
  };
}

export async function assertQuotaAvailable(
  supabase: SupabaseClient,
  agencyId: string,
  provider: QuotaProvider
): Promise<QuotaStatus> {
  const status = await getQuotaStatus(supabase, agencyId, provider);
  if (status.exhausted) {
    throw new QuotaExhaustedError(
      provider,
      `${provider} quota exhausted (${status.used}/${status.limit} ${status.metric} for ${status.periodKey}). Stopping without filling from memory.`
    );
  }
  return status;
}

export async function recordQuotaUsage(
  supabase: SupabaseClient,
  agencyId: string,
  provider: QuotaProvider,
  delta: number
): Promise<void> {
  if (delta <= 0) return;
  const cfg = PROVIDER_LIMITS[provider];
  const periodKey = getPeriodKey(cfg.scope);

  const { data: existing } = await supabase
    .from("quota_usage")
    .select("id, used_amount")
    .eq("agency_id", agencyId)
    .eq("provider", provider)
    .eq("metric", cfg.metric)
    .eq("period_key", periodKey)
    .maybeSingle();

  if (existing) {
    await supabase
      .from("quota_usage")
      .update({
        used_amount: Number(existing.used_amount) + delta,
        updated_at: new Date().toISOString(),
      })
      .eq("id", existing.id);
  } else {
    await supabase.from("quota_usage").insert({
      agency_id: agencyId,
      provider,
      metric: cfg.metric,
      period_key: periodKey,
      used_amount: delta,
      limit_amount: cfg.limit,
    });
  }
}
