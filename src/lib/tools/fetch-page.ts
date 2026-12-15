import { RUN_CAPS } from "@/config/limits";
import { validatePublicUrl, SsrfError, type DnsLookupFn } from "@/lib/security/ssrf";
import {
  detectPromptInjection,
  extractVisibleText,
  sanitizeHtml,
} from "@/lib/security/html-sanitizer";

export interface RedirectHop {
  url: string;
  status: number;
}

export interface FetchPageResult {
  ok: boolean;
  requestedUrl: string;
  finalUrl: string;
  status: number;
  redirectChain: RedirectHop[];
  headers: Record<string, string>;
  rawHtml: string;
  sanitizedHtml: string;
  textContent: string;
  robotsAllowed: boolean;
  robotsTxtFound: boolean;
  sitemapUrlsFromRobots: string[];
  promptInjectionSignals: string[];
  fetchTimeMs: number;
  fetchedAt: string;
  error?: string;
}

export interface FetchPageOptions {
  fetchImpl?: typeof fetch;
  lookupFn?: DnsLookupFn;
  timeoutMs?: number;
  maxBytes?: number;
  skipRobotsCheck?: boolean;
}

function isRobotsDisallowed(robotsTxt: string, pathAndQuery: string): boolean {
  const lines = robotsTxt.split(/\r?\n/);
  let inStarBlock = false;
  const disallows: string[] = [];
  const allows: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.split("#")[0].trim();
    if (!line) continue;
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) continue;

    const field = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();

    if (field === "user-agent") {
      inStarBlock = value === "*";
    } else if (inStarBlock && field === "disallow" && value) {
      disallows.push(value);
    } else if (inStarBlock && field === "allow" && value) {
      allows.push(value);
    }
  }

  let longestDisallow = -1;
  for (const rule of disallows) {
    if (pathAndQuery.startsWith(rule)) {
      longestDisallow = Math.max(longestDisallow, rule.length);
    }
  }

  if (longestDisallow === -1) return false;

  let longestAllow = -1;
  for (const rule of allows) {
    if (pathAndQuery.startsWith(rule)) {
      longestAllow = Math.max(longestAllow, rule.length);
    }
  }

  return longestDisallow > longestAllow;
}

function extractSitemapsFromRobots(robotsTxt: string): string[] {
  const sitemaps: string[] = [];
  for (const line of robotsTxt.split(/\r?\n/)) {
    const m = line.match(/^\s*sitemap:\s*(\S+)/i);
    if (m?.[1]) sitemaps.push(m[1].trim());
  }
  return sitemaps;
}

async function readBodyWithCap(
  response: Response,
  maxBytes: number
): Promise<string> {
  if (!response.body) {
    const txt = await response.text();
    if (Buffer.byteLength(txt, "utf8") > maxBytes) {
      throw new Error(`Response exceeded ${maxBytes} byte cap.`);
    }
    return txt;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => null);
        throw new Error(`Response exceeded ${maxBytes} byte cap.`);
      }
      chunks.push(value);
    }
  }

  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}

function looksLikeBotProtection(status: number, html: string): boolean {
  if (status === 401 || status === 403 || status === 429) return true;
  const lower = html.slice(0, 6000).toLowerCase();
  return (
    lower.includes("cf-browser-verification") ||
    lower.includes("attention required! | cloudflare") ||
    lower.includes("g-recaptcha") ||
    lower.includes("hcaptcha.com/1/api.js") ||
    lower.includes("verify you are human")
  );
}

export async function fetchPage(
  requestedUrl: string,
  options: FetchPageOptions = {}
): Promise<FetchPageResult> {
  const started = Date.now();
  const fetchedAt = new Date().toISOString();
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? RUN_CAPS.fetchTimeoutMs;
  const maxBytes = options.maxBytes ?? RUN_CAPS.maxFetchBytes;

  const fail = (
    error: string,
    extra: Partial<FetchPageResult> = {}
  ): FetchPageResult => ({
    ok: false,
    requestedUrl,
    finalUrl: extra.finalUrl ?? requestedUrl,
    status: extra.status ?? 0,
    redirectChain: extra.redirectChain ?? [],
    headers: extra.headers ?? {},
    rawHtml: "",
    sanitizedHtml: "",
    textContent: "",
    robotsAllowed: extra.robotsAllowed ?? true,
    robotsTxtFound: extra.robotsTxtFound ?? false,
    sitemapUrlsFromRobots: extra.sitemapUrlsFromRobots ?? [],
    promptInjectionSignals: [],
    fetchTimeMs: Date.now() - started,
    fetchedAt,
    error,
  });

  let currentUrl: URL;
  try {
    currentUrl = await validatePublicUrl(requestedUrl, options.lookupFn);
  } catch (err) {
    return fail(err instanceof SsrfError ? err.message : "Invalid URL.");
  }

  let robotsAllowed = true;
  let robotsTxtFound = false;
  let sitemapUrlsFromRobots: string[] = [];

  if (!options.skipRobotsCheck) {
    try {
      const robotsUrl = `${currentUrl.origin}/robots.txt`;
      await validatePublicUrl(robotsUrl, options.lookupFn);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      const rRes = await fetchFn(robotsUrl, {
        signal: ctrl.signal,
        headers: { "User-Agent": "AgencySEOCopilot/1.0" },
        redirect: "manual",
      }).finally(() => clearTimeout(timer));

      if (rRes.ok) {
        robotsTxtFound = true;
        const robotsTxt = await readBodyWithCap(rRes, 256 * 1024);
        sitemapUrlsFromRobots = extractSitemapsFromRobots(robotsTxt);
        const pathAndQuery = `${currentUrl.pathname}${currentUrl.search}`;
        if (isRobotsDisallowed(robotsTxt, pathAndQuery)) {
          robotsAllowed = false;
          return fail("Blocked by robots.txt (User-agent: * Disallow).", {
            robotsAllowed: false,
            robotsTxtFound: true,
            sitemapUrlsFromRobots,
          });
        }
      }
    } catch {
      // If robots.txt cannot be fetched, proceed cautiously
    }
  }

  const redirectChain: RedirectHop[] = [];
  let response: Response | null = null;

  for (let hop = 0; hop <= RUN_CAPS.maxRedirects; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      response = await fetchFn(currentUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": "AgencySEOCopilot/1.0 (+https://example.com)",
          Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        },
      });
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err instanceof Error && err.name === "AbortError";
      return fail(
        isAbort
          ? `Request timed out after ${timeoutMs}ms.`
          : `Network error while fetching URL: ${
              err instanceof Error ? err.message : "unknown"
            }`,
        { finalUrl: currentUrl.toString(), redirectChain, robotsAllowed, robotsTxtFound, sitemapUrlsFromRobots }
      );
    } finally {
      clearTimeout(timer);
    }

    if (
      response.status >= 300 &&
      response.status < 400 &&
      response.headers.get("location")
    ) {
      const location = response.headers.get("location")!;
      redirectChain.push({ url: currentUrl.toString(), status: response.status });

      let nextUrl: URL;
      try {
        const resolved = new URL(location, currentUrl).toString();
        nextUrl = await validatePublicUrl(resolved, options.lookupFn);
      } catch (err) {
        return fail(
          `Redirect blocked: ${
            err instanceof Error ? err.message : "unsafe redirect target"
          }`,
          {
            finalUrl: currentUrl.toString(),
            status: response.status,
            redirectChain,
            robotsAllowed,
            robotsTxtFound,
            sitemapUrlsFromRobots,
          }
        );
      }

      currentUrl = nextUrl;
      continue;
    }

    break;
  }

  if (!response) {
    return fail("No HTTP response received.");
  }

  if (response.status >= 300 && response.status < 400) {
    return fail(`Too many redirects (>${RUN_CAPS.maxRedirects}).`, {
      finalUrl: currentUrl.toString(),
      status: response.status,
      redirectChain,
    });
  }

  const headers: Record<string, string> = {};
  response.headers.forEach((v, k) => {
    headers[k.toLowerCase()] = v;
  });

  let rawHtml = "";
  try {
    rawHtml = await readBodyWithCap(response, maxBytes);
  } catch (err) {
    return fail(err instanceof Error ? err.message : "Failed reading body.", {
      finalUrl: currentUrl.toString(),
      status: response.status,
      redirectChain,
      headers,
    });
  }

  if (looksLikeBotProtection(response.status, rawHtml)) {
    return fail(
      `Blocked by target site (HTTP ${response.status} or bot/CAPTCHA protection). Not bypassing.`,
      {
        finalUrl: currentUrl.toString(),
        status: response.status,
        redirectChain,
        headers,
        robotsAllowed,
        robotsTxtFound,
        sitemapUrlsFromRobots,
      }
    );
  }

  if (response.status >= 400) {
    return fail(`Target returned HTTP ${response.status}.`, {
      finalUrl: currentUrl.toString(),
      status: response.status,
      redirectChain,
      headers,
      robotsAllowed,
      robotsTxtFound,
      sitemapUrlsFromRobots,
    });
  }

  const sanitized = sanitizeHtml(rawHtml);
  const textContent = extractVisibleText(rawHtml);
  const promptInjectionSignals = detectPromptInjection(textContent);

  return {
    ok: true,
    requestedUrl,
    finalUrl: currentUrl.toString(),
    status: response.status,
    redirectChain,
    headers,
    rawHtml,
    sanitizedHtml: sanitized,
    textContent,
    robotsAllowed,
    robotsTxtFound,
    sitemapUrlsFromRobots,
    promptInjectionSignals,
    fetchTimeMs: Date.now() - started,
    fetchedAt,
  };
}
