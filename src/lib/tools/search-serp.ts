import crypto from "node:crypto";
import type { AuthenticatedContext } from "@/lib/supabase/workspace-context";
import {
  getSerpAdapter,
  type SerpAdapter,
  type SerpOrganicResult,
  type SerpQuery,
} from "@/lib/adapters/serp";
import { assertQuotaAvailable, recordQuotaUsage } from "@/lib/quota/tracker";

export interface SearchSerpResult {
  provider: "serpapi" | "serper" | "duckduckgo";
  keyword: string;
  country: string;
  language: string;
  device: "desktop" | "mobile";
  fetchedAt: string;
  cached: boolean;
  organicResults: SerpOrganicResult[];
  relatedQuestions: string[];
}

export function buildSerpCacheKey(
  query: SerpQuery,
  provider: string
): string {
  const normalized = JSON.stringify({
    keyword: query.keyword.trim().toLowerCase(),
    country: query.country.trim().toLowerCase(),
    language: query.language.trim().toLowerCase(),
    device: query.device,
    provider,
  });
  return crypto.createHash("sha256").update(normalized).digest("hex");
}

/**
 * Workspace-scoped live SERP search with 24-hour cache.
 * Never accepts workspaceId as a parameter.
 */
export async function searchSerp(
  ctx: AuthenticatedContext,
  input: {
    keyword: string;
    country?: string;
    language?: string;
    device?: "desktop" | "mobile";
  },
  adapterOverride?: SerpAdapter
): Promise<SearchSerpResult> {
  if (!ctx.activeWorkspace) {
    throw new Error("No active client workspace selected.");
  }

  const workspaceId = ctx.activeWorkspace.id;
  const agencyId = ctx.agency.id;
  const adapter = adapterOverride ?? getSerpAdapter();

  const query: SerpQuery = {
    keyword: input.keyword.trim(),
    country: (input.country ?? ctx.activeWorkspace.default_country ?? "us").toLowerCase(),
    language: (input.language ?? ctx.activeWorkspace.default_language ?? "en").toLowerCase(),
    device: input.device ?? "desktop",
  };

  if (!query.keyword) {
    throw new Error("Keyword is required for SERP search.");
  }

  const cacheKey = buildSerpCacheKey(query, adapter.provider);
  const nowIso = new Date().toISOString();

  // Check 24h workspace-scoped cache
  const { data: cachedRow } = await ctx.supabase
    .from("search_cache")
    .select("results_json, fetched_at, expires_at")
    .eq("workspace_id", workspaceId)
    .eq("cache_key", cacheKey)
    .gt("expires_at", nowIso)
    .maybeSingle();

  if (cachedRow?.results_json) {
    const cachedData = cachedRow.results_json as {
      organicResults: SerpOrganicResult[];
      relatedQuestions: string[];
    };
    return {
      provider: adapter.provider,
      ...query,
      fetchedAt: cachedRow.fetched_at,
      cached: true,
      organicResults: cachedData.organicResults ?? [],
      relatedQuestions: cachedData.relatedQuestions ?? [],
    };
  }

  // Enforce quota before live SERP call
  await assertQuotaAvailable(ctx.supabase, agencyId, adapter.provider);

  const live = await adapter.search(query);
  await recordQuotaUsage(ctx.supabase, agencyId, adapter.provider, 1);

  const fetchedAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  await ctx.supabase.from("search_cache").upsert(
    {
      agency_id: agencyId,
      workspace_id: workspaceId,
      cache_key: cacheKey,
      provider: adapter.provider,
      query_json: query,
      results_json: {
        organicResults: live.organicResults,
        relatedQuestions: live.relatedQuestions,
      },
      fetched_at: fetchedAt,
      expires_at: expiresAt,
    },
    { onConflict: "workspace_id,cache_key" }
  );

  return {
    provider: adapter.provider,
    ...query,
    fetchedAt,
    cached: false,
    organicResults: live.organicResults,
    relatedQuestions: live.relatedQuestions,
  };
}
