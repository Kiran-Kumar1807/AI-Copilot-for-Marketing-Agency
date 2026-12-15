import * as cheerio from "cheerio";

export interface SerpOrganicResult {
  position: number;
  title: string;
  url: string;
  domain: string;
  snippet: string;
}

export interface SerpProviderResponse {
  provider: "serpapi" | "serper" | "duckduckgo";
  organicResults: SerpOrganicResult[];
  relatedQuestions: string[];
}

export interface SerpQuery {
  keyword: string;
  country: string;
  language: string;
  device: "desktop" | "mobile";
}

export interface SerpAdapter {
  readonly provider: "serpapi" | "serper" | "duckduckgo";
  search(query: SerpQuery): Promise<SerpProviderResponse>;
}

export class SerpUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SerpUnavailableError";
  }
}

function extractDomain(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

export class SerpApiAdapter implements SerpAdapter {
  readonly provider = "serpapi" as const;
  constructor(private readonly apiKey: string) {}

  async search(query: SerpQuery): Promise<SerpProviderResponse> {
    const params = new URLSearchParams({
      engine: "google",
      q: query.keyword,
      gl: query.country.toLowerCase(),
      hl: query.language.toLowerCase(),
      device: query.device,
      num: "10",
      api_key: this.apiKey,
    });

    const res = await fetch(`https://serpapi.com/search.json?${params.toString()}`);
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`SerpApi error (${res.status}): ${text.slice(0, 250)}`);
    }

    const data = (await res.json()) as {
      organic_results?: {
        position?: number;
        title?: string;
        link?: string;
        snippet?: string;
      }[];
      related_questions?: { question?: string }[];
      error?: string;
    };

    if (data.error) {
      throw new Error(`SerpApi error: ${data.error}`);
    }

    const organicResults: SerpOrganicResult[] = (data.organic_results ?? [])
      .filter((r) => Boolean(r.link))
      .map((r, idx) => ({
        position: r.position ?? idx + 1,
        title: r.title ?? "",
        url: r.link!,
        domain: extractDomain(r.link!),
        snippet: r.snippet ?? "",
      }));

    const relatedQuestions = (data.related_questions ?? [])
      .map((q) => q.question?.trim() ?? "")
      .filter(Boolean);

    return {
      provider: "serpapi",
      organicResults,
      relatedQuestions,
    };
  }
}

export class SerperAdapter implements SerpAdapter {
  readonly provider = "serper" as const;
  constructor(private readonly apiKey: string) {}

  async search(query: SerpQuery): Promise<SerpProviderResponse> {
    const res = await fetch("https://google.serper.dev/search", {
      method: "POST",
      headers: {
        "X-API-KEY": this.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        q: query.keyword,
        gl: query.country.toLowerCase(),
        hl: query.language.toLowerCase(),
        num: 10,
      }),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Serper error (${res.status}): ${text.slice(0, 250)}`);
    }

    const data = (await res.json()) as {
      organic?: {
        position?: number;
        title?: string;
        link?: string;
        snippet?: string;
      }[];
      peopleAlsoAsk?: { question?: string }[];
    };

    const organicResults: SerpOrganicResult[] = (data.organic ?? [])
      .filter((r) => Boolean(r.link))
      .map((r, idx) => ({
        position: r.position ?? idx + 1,
        title: r.title ?? "",
        url: r.link!,
        domain: extractDomain(r.link!),
        snippet: r.snippet ?? "",
      }));

    const relatedQuestions = (data.peopleAlsoAsk ?? [])
      .map((q) => q.question?.trim() ?? "")
      .filter(Boolean);

    return {
      provider: "serper",
      organicResults,
      relatedQuestions,
    };
  }
}

export class DuckDuckGoSerpAdapter implements SerpAdapter {
  readonly provider = "duckduckgo" as const;
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async search(query: SerpQuery): Promise<SerpProviderResponse> {
    const kl = `${query.country.toLowerCase()}-${query.language.toLowerCase()}`;
    const body = new URLSearchParams({
      q: query.keyword,
      kl,
    });

    const res = await this.fetchImpl("https://html.duckduckgo.com/html/", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent":
          "Mozilla/5.0 (compatible; AgencySEOCopilot/1.0; +https://example.com)",
      },
      body: body.toString(),
    });

    if (res.status === 202 || res.status === 403 || res.status === 429) {
      throw new SerpUnavailableError(
        `DuckDuckGo search rate-limited or blocked (HTTP ${res.status}). Wait and retry or configure SerpApi/Serper.`
      );
    }

    if (!res.ok) {
      throw new Error(`DuckDuckGo search error (${res.status}).`);
    }

    const html = await res.text();
    const lower = html.slice(0, 4000).toLowerCase();
    if (
      lower.includes("anomaly-modal") ||
      lower.includes("bots use duckduckgo") ||
      lower.includes("verify you are human")
    ) {
      throw new SerpUnavailableError(
        "DuckDuckGo returned a bot/CAPTCHA challenge. Not bypassing; try again later or set SERPAPI_API_KEY / SERPER_API_KEY."
      );
    }

    const $ = cheerio.load(html);
    const organicResults: SerpOrganicResult[] = [];

    $(".result").each((idx, el) => {
      const linkEl = $(el).find("a.result__a").first();
      const rawHref = linkEl.attr("href")?.trim();
      const title = linkEl.text().trim();
      const snippet = $(el).find(".result__snippet").first().text().trim();

      if (!rawHref || !title) return;

      let resolvedUrl = rawHref;
      try {
        if (rawHref.startsWith("//")) {
          resolvedUrl = `https:${rawHref}`;
        }
        const u = new URL(resolvedUrl);
        // DuckDuckGo wraps some links via /l/?uddg=...
        const uddg = u.searchParams.get("uddg");
        if (uddg) {
          resolvedUrl = decodeURIComponent(uddg);
        }
      } catch {
        return;
      }

      if (!resolvedUrl.startsWith("http")) return;

      organicResults.push({
        position: organicResults.length + 1,
        title,
        url: resolvedUrl,
        domain: extractDomain(resolvedUrl),
        snippet,
      });

      if (idx >= 12 || organicResults.length >= 10) return false;
    });

    return {
      provider: "duckduckgo",
      organicResults,
      relatedQuestions: [],
    };
  }
}

export function getSerpAdapter(): SerpAdapter {
  const preferred = (process.env.SERP_PROVIDER || "").toLowerCase();
  const serpApiKey = process.env.SERPAPI_API_KEY?.trim();
  const serperKey = process.env.SERPER_API_KEY?.trim();

  if (preferred === "duckduckgo") {
    return new DuckDuckGoSerpAdapter();
  }
  if (preferred === "serper" && serperKey) {
    return new SerperAdapter(serperKey);
  }
  if (preferred === "serpapi" && serpApiKey) {
    return new SerpApiAdapter(serpApiKey);
  }
  if (serpApiKey) {
    return new SerpApiAdapter(serpApiKey);
  }
  if (serperKey) {
    return new SerperAdapter(serperKey);
  }

  // Zero-key 100% free default
  return new DuckDuckGoSerpAdapter();
}
