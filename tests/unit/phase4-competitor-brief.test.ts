import { describe, it, expect, vi } from "vitest";
import { searchSerp } from "@/lib/tools/search-serp";
import { analyzeCompetitorGaps } from "@/lib/workflows/competitor-gap";
import { computeSuggestedLength } from "@/lib/workflows/content-brief";
import type { AuthenticatedContext } from "@/lib/supabase/workspace-context";
import type { SerpAdapter } from "@/lib/adapters/serp";
import { DuckDuckGoSerpAdapter, SerpUnavailableError } from "@/lib/adapters/serp";
import type { LlmAdapter } from "@/lib/adapters/llm";

const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];

function makeMockCtx(domain = "acme.com"): AuthenticatedContext {
  const cacheRows: Record<string, unknown>[] = [];
  const quotaRows: Record<string, unknown>[] = [];

  const makeTableMock = (table: string) => {
    let filterKey: string | null = null;
    let filterWs: string | null = null;
    let filterGtExpires: string | null = null;

    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: (col: string, val: string) => {
        if (col === "workspace_id") filterWs = val;
        if (col === "cache_key") filterKey = val;
        return builder;
      },
      gt: (_col: string, val: string) => {
        filterGtExpires = val;
        return builder;
      },
      maybeSingle: async () => {
        if (table === "search_cache") {
          const hit = cacheRows.find(
            (r) =>
              r.workspace_id === filterWs &&
              r.cache_key === filterKey &&
              (!filterGtExpires || String(r.expires_at) > filterGtExpires)
          );
          return { data: hit ?? null, error: null };
        }
        if (table === "quota_usage") {
          return { data: quotaRows[0] ?? null, error: null };
        }
        return { data: null, error: null };
      },
      upsert: async (row: Record<string, unknown>) => {
        if (table === "search_cache") cacheRows.push(row);
        return { error: null };
      },
      insert: async (row: Record<string, unknown>) => {
        if (table === "quota_usage") quotaRows.push(row);
        return { error: null };
      },
      update: () => builder,
    };
    return builder;
  };

  return {
    supabase: {
      from: (t: string) => makeTableMock(t),
    } as unknown as AuthenticatedContext["supabase"],
    user: { id: "u1" } as AuthenticatedContext["user"],
    membership: {
      id: "m1",
      agency_id: "a1",
      user_id: "u1",
      role: "strategist",
      workspace_ids: ["ws-1"],
    },
    agency: { id: "a1", name: "Agency", banned_phrases: [] },
    workspaces: [],
    activeWorkspace: {
      id: "ws-1",
      agency_id: "a1",
      name: "Acme Robotics",
      domain,
      default_country: "us",
      default_language: "en",
      banned_phrases_override: [],
    },
  };
}

describe("Phase 4: SERP Caching & Competitor Gap Analysis", () => {
  it("caches SERP results per workspace for 24h without re-querying provider", async () => {
    const ctx = makeMockCtx();
    const searchMock = vi.fn().mockResolvedValue({
      provider: "serpapi",
      organicResults: [
        {
          position: 1,
          title: "Competitor 1",
          url: "https://comp1.example/guide",
          domain: "comp1.example",
          snippet: "Guide",
        },
      ],
      relatedQuestions: ["What is a cobot?"],
    });
    const adapter: SerpAdapter = { provider: "serpapi", search: searchMock };

    const first = await searchSerp(ctx, { keyword: "warehouse cobots" }, adapter);
    expect(first.cached).toBe(false);
    expect(searchMock).toHaveBeenCalledTimes(1);

    const second = await searchSerp(ctx, { keyword: "warehouse cobots" }, adapter);
    expect(second.cached).toBe(true);
    expect(searchMock).toHaveBeenCalledTimes(1);
  });

  it("excludes client domain, reports its position, lists blocked pages, and flags weak analysis (<3 pages)", async () => {
    const ctx = makeMockCtx("acme.com");

    const serpAdapter: SerpAdapter = {
      provider: "serpapi",
      search: async () => ({
        provider: "serpapi",
        organicResults: [
          { position: 1, title: "C1", url: "https://comp1.example/a", domain: "comp1.example", snippet: "" },
          { position: 2, title: "Acme", url: "https://www.acme.com/cobots", domain: "acme.com", snippet: "" },
          { position: 3, title: "C2", url: "https://comp2.example/b", domain: "comp2.example", snippet: "" },
          { position: 4, title: "C3 Blocked", url: "https://comp3.example/c", domain: "comp3.example", snippet: "" },
        ],
        relatedQuestions: ["How much do cobots cost?"],
      }),
    };

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("comp3.example")) {
        return new Response("Forbidden", { status: 403 });
      }
      return new Response(
        `<html><head><title>Cobots Guide</title></head><body><h1>Warehouse Cobots</h1><h2>ROI</h2><p>${"word ".repeat(
          120
        )}</p></body></html>`,
        { status: 200 }
      );
    };

    const mockLlm: LlmAdapter = {
      provider: "gemini",
      complete: async () => ({
        provider: "gemini",
        model: "gemini-2.5-flash",
        tokensUsed: 100,
        content: JSON.stringify({
          searchIntent: "commercial investigation",
          dominantPageType: "guide",
          topics: [{ topic: "ROI calculation", coveredByUrls: ["https://comp1.example/a"], clientMissing: true }],
          questions: [{ question: "How much do cobots cost?", coveredByUrls: [] }],
          clientGaps: ["ROI calculation"],
          observedPatterns: ["Top pages include ROI tables."],
        }),
      }),
    };

    const report = await analyzeCompetitorGaps(
      ctx,
      { keyword: "warehouse cobots" },
      {
        serpAdapter,
        llmAdapter: mockLlm,
        fetchOptions: {
          fetchImpl: mockFetch,
          lookupFn: publicDns,
          skipRobotsCheck: true,
        },
      }
    );

    expect(report.clientPosition).toBe(2);
    expect(report.competitorPages.map((p) => p.domain)).not.toContain("acme.com");
    expect(report.pagesReadCount).toBe(2);
    expect(report.blockedPages).toHaveLength(1);
    expect(report.blockedPages[0].url).toBe("https://comp3.example/c");
    expect(report.analysisStrength).toBe("weak");
    expect(report.strengthNote).toContain("weak");
  });

  it("computes suggested content length from observed competitor word counts", () => {
    expect(computeSuggestedLength([800, 1200, 1000])).toContain("~1000 words");
    expect(computeSuggestedLength([800, 1200, 1000])).toContain("range 800–1200");
    expect(computeSuggestedLength([])).toContain("Not enough competitor word-count data");
  });

  it("parses DuckDuckGo HTML results without an API key and rejects CAPTCHA challenges", async () => {
    const htmlFixture = `
      <div class="result">
        <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fcobots">Best Warehouse Cobots</a>
        <a class="result__snippet">Compare top collaborative robots.</a>
      </div>
    `;
    const ddg = new DuckDuckGoSerpAdapter(async () => new Response(htmlFixture, { status: 200 }));
    const res = await ddg.search({
      keyword: "warehouse cobots",
      country: "us",
      language: "en",
      device: "desktop",
    });
    expect(res.provider).toBe("duckduckgo");
    expect(res.organicResults).toHaveLength(1);
    expect(res.organicResults[0].url).toBe("https://example.com/cobots");

    const blockedDdg = new DuckDuckGoSerpAdapter(
      async () => new Response("Bots use DuckDuckGo", { status: 200 })
    );
    await expect(
      blockedDdg.search({ keyword: "test", country: "us", language: "en", device: "desktop" })
    ).rejects.toBeInstanceOf(SerpUnavailableError);
  });
});
