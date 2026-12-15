import * as cheerio from "cheerio";
import { CONTENT_LIMITS, RUN_CAPS } from "@/config/limits";
import { fetchPage, type FetchPageOptions, type FetchPageResult } from "@/lib/tools/fetch-page";
import { validatePublicUrl } from "@/lib/security/ssrf";

export type IssueSeverity = "critical" | "high" | "medium" | "low";

export interface AuditIssue {
  id: string;
  severity: IssueSeverity;
  category: string;
  title: string;
  found: string;
  whyItMatters: string;
  fix: string;
}

export interface UncheckedItem {
  item: string;
  reason: string;
}

export interface CoreWebVitalsData {
  lcpMs: number | null;
  cls: number | null;
  inpMs: number | null;
  performanceScoreNote: string;
}

export interface PageAuditResult {
  ok: boolean;
  requestedUrl: string;
  finalUrl: string;
  fetchedAt: string;
  status: number;
  error?: string;
  promptInjectionSignals: string[];
  metrics: {
    https: boolean;
    redirectCount: number;
    title: string | null;
    titleLength: number;
    metaDescription: string | null;
    metaDescriptionLength: number;
    metaRobots: string | null;
    canonical: string | null;
    h1Count: number;
    h1Values: string[];
    headingOrderIssues: string[];
    totalImages: number;
    imagesMissingAlt: number;
    imagesEmptyAlt: number;
    internalLinkCount: number;
    externalLinkCount: number;
    brokenLinksChecked: number;
    brokenLinks: { url: string; status: number | string }[];
    structuredDataTypes: string[];
    ogTagsPresent: string[];
    hasViewport: boolean;
    sitemapFound: boolean;
    sitemapUrls: string[];
    visibleWordCount: number;
    coreWebVitals: CoreWebVitalsData | null;
  } | null;
  issues: AuditIssue[];
  unchecked: UncheckedItem[];
}

const SEVERITY_RANK: Record<IssueSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

async function checkSingleLink(
  url: string,
  fetchFn: typeof fetch,
  lookupFn?: FetchPageOptions["lookupFn"]
): Promise<{ ok: boolean; status: number | string }> {
  try {
    await validatePublicUrl(url, lookupFn);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      let res = await fetchFn(url, {
        method: "HEAD",
        redirect: "manual",
        signal: ctrl.signal,
        headers: { "User-Agent": "AgencySEOCopilot/1.0" },
      });
      if (res.status === 405 || res.status === 501) {
        res = await fetchFn(url, {
          method: "GET",
          redirect: "manual",
          signal: ctrl.signal,
          headers: { "User-Agent": "AgencySEOCopilot/1.0" },
        });
      }
      return { ok: res.status < 400, status: res.status };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return {
      ok: false,
      status: err instanceof Error ? err.message : "error",
    };
  }
}

async function fetchCoreWebVitals(
  targetUrl: string,
  fetchFn: typeof fetch
): Promise<{ data: CoreWebVitalsData | null; reason?: string }> {
  const apiKey = process.env.PAGESPEED_API_KEY?.trim();
  if (!apiKey) {
    return {
      data: null,
      reason: "PAGESPEED_API_KEY is not configured; Core Web Vitals not fetched.",
    };
  }

  try {
    const endpoint = `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(
      targetUrl
    )}&strategy=mobile&key=${encodeURIComponent(apiKey)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    const res = await fetchFn(endpoint, { signal: ctrl.signal }).finally(() =>
      clearTimeout(timer)
    );
    if (!res.ok) {
      return { data: null, reason: `PageSpeed Insights returned HTTP ${res.status}.` };
    }
    const json = (await res.json()) as {
      lighthouseResult?: {
        audits?: {
          "largest-contentful-paint"?: { numericValue?: number };
          "cumulative-layout-shift"?: { numericValue?: number };
          "interaction-to-next-paint"?: { numericValue?: number };
        };
      };
    };
    const audits = json.lighthouseResult?.audits;
    return {
      data: {
        lcpMs: audits?.["largest-contentful-paint"]?.numericValue ?? null,
        cls: audits?.["cumulative-layout-shift"]?.numericValue ?? null,
        inpMs: audits?.["interaction-to-next-paint"]?.numericValue ?? null,
        performanceScoreNote: "Measured via Google PageSpeed Insights (mobile).",
      },
    };
  } catch {
    return { data: null, reason: "PageSpeed Insights request failed or timed out." };
  }
}

export interface AuditPageOptions extends FetchPageOptions {
  onProgress?: (message: string) => void | Promise<void>;
  skipLinkCheck?: boolean;
  skipCwv?: boolean;
}

export async function auditPage(
  requestedUrl: string,
  options: AuditPageOptions = {}
): Promise<PageAuditResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  await options.onProgress?.(`Fetching ${requestedUrl}...`);

  const fetched: FetchPageResult = await fetchPage(requestedUrl, options);

  if (!fetched.ok) {
    // Acceptance Test #2: blocked or timed-out URL produces a clear failure message and NO audit findings.
    return {
      ok: false,
      requestedUrl,
      finalUrl: fetched.finalUrl,
      fetchedAt: fetched.fetchedAt,
      status: fetched.status,
      error: fetched.error ?? "Page could not be fetched.",
      promptInjectionSignals: [],
      metrics: null,
      issues: [],
      unchecked: [
        {
          item: "All on-page SEO checks",
          reason: fetched.error ?? "Target URL could not be fetched.",
        },
      ],
    };
  }

  await options.onProgress?.("Parsing HTML and running deterministic SEO checks...");
  const $ = cheerio.load(fetched.rawHtml);
  const issues: AuditIssue[] = [];
  const unchecked: UncheckedItem[] = [];

  const finalParsed = new URL(fetched.finalUrl);
  const isHttps = finalParsed.protocol === "https:";
  if (!isHttps) {
    issues.push({
      id: "not-https",
      severity: "critical",
      category: "Security & Crawlability",
      title: "Page is not served over HTTPS",
      found: fetched.finalUrl,
      whyItMatters:
        "HTTPS is a confirmed Google ranking signal and protects user trust in browsers.",
      fix: `Redirect all HTTP traffic to https://${finalParsed.host}${finalParsed.pathname} with a 301 redirect.`,
    });
  }

  if (fetched.redirectChain.length > 1) {
    issues.push({
      id: "redirect-chain",
      severity: "medium",
      category: "Crawlability",
      title: "Multiple redirects before final URL",
      found: fetched.redirectChain
        .map((r) => `${r.status} ${r.url}`)
        .join(" -> "),
      whyItMatters:
        "Redirect chains slow page loads and dilute crawl efficiency.",
      fix: `Point internal links directly to ${fetched.finalUrl} so there is at most one 301 hop.`,
    });
  }

  // Meta robots
  const metaRobots =
    $('meta[name="robots"]').attr("content")?.trim() ||
    $('meta[name="googlebot"]').attr("content")?.trim() ||
    null;
  if (metaRobots && metaRobots.toLowerCase().includes("noindex")) {
    issues.push({
      id: "meta-noindex",
      severity: "critical",
      category: "Indexability",
      title: "Page has a noindex directive",
      found: `<meta name="robots" content="${metaRobots}">`,
      whyItMatters:
        "Pages marked noindex will be excluded from Google search results.",
      fix: "Remove 'noindex' from the meta robots tag if this page should rank organically.",
    });
  }

  // Title
  const titleText = $("head title").first().text().trim() || null;
  const titleLen = titleText?.length ?? 0;
  if (!titleText) {
    issues.push({
      id: "missing-title",
      severity: "critical",
      category: "On-Page SEO",
      title: "Missing <title> tag",
      found: "(none)",
      whyItMatters:
        "The title tag is one of the strongest on-page relevance signals and defines the SERP headline.",
      fix: `<title>Primary Topic | Brand Name</title> (keep under ~${CONTENT_LIMITS.seo_title.maxChars} characters)`,
    });
  } else if (titleLen > CONTENT_LIMITS.seo_title.maxChars) {
    issues.push({
      id: "title-too-long",
      severity: "medium",
      category: "On-Page SEO",
      title: "Title tag exceeds ~60 character display guidance",
      found: `"${titleText}" (${titleLen} chars)`,
      whyItMatters:
        "Search engines typically truncate titles beyond ~60 characters in SERPs.",
      fix: `Shorten the <title> to <= ${CONTENT_LIMITS.seo_title.maxChars} characters while keeping the primary keyword near the start.`,
    });
  }

  // Meta description
  const metaDesc =
    $('meta[name="description"]').attr("content")?.trim() || null;
  const metaDescLen = metaDesc?.length ?? 0;
  if (!metaDesc) {
    issues.push({
      id: "missing-meta-description",
      severity: "high",
      category: "On-Page SEO",
      title: "Missing meta description",
      found: "(none)",
      whyItMatters:
        "A clear meta description improves click-through rate from search results.",
      fix: `<meta name="description" content="Summarize the page benefit and include a clear next step in under ${CONTENT_LIMITS.meta_description.maxChars} characters.">`,
    });
  } else if (metaDescLen > CONTENT_LIMITS.meta_description.maxChars) {
    issues.push({
      id: "meta-description-too-long",
      severity: "low",
      category: "On-Page SEO",
      title: "Meta description exceeds ~155 character display guidance",
      found: `"${metaDesc}" (${metaDescLen} chars)`,
      whyItMatters: "Long meta descriptions are truncated in search snippets.",
      fix: `Trim the meta description to <= ${CONTENT_LIMITS.meta_description.maxChars} characters.`,
    });
  }

  // Canonical
  const canonical = $('link[rel="canonical"]').attr("href")?.trim() || null;
  if (!canonical) {
    issues.push({
      id: "missing-canonical",
      severity: "high",
      category: "Indexability",
      title: "Missing canonical tag",
      found: "(none)",
      whyItMatters:
        "Without a canonical tag, query parameters or trailing-slash variants can cause duplicate indexing.",
      fix: `<link rel="canonical" href="${fetched.finalUrl}" />`,
    });
  }

  // Headings & H1
  const h1Values = $("h1")
    .map((_, el) => $(el).text().replace(/\s+/g, " ").trim())
    .get()
    .filter(Boolean);

  if (h1Values.length === 0) {
    issues.push({
      id: "missing-h1",
      severity: "high",
      category: "Content Structure",
      title: "Missing H1 heading",
      found: "0 H1 tags found",
      whyItMatters:
        "The H1 communicates the primary topic of the page to both users and search engines.",
      fix: "Add one descriptive <h1> tag near the top of the main content.",
    });
  } else if (h1Values.length > 1) {
    issues.push({
      id: "multiple-h1",
      severity: "medium",
      category: "Content Structure",
      title: "Multiple H1 headings found",
      found: `${h1Values.length} H1 tags: ${h1Values.map((h) => `"${h}"`).join(", ")}`,
      whyItMatters:
        "Using a single primary H1 keeps document hierarchy clear for screen readers and crawlers.",
      fix: "Keep one primary <h1> and convert secondary headings to <h2>.",
    });
  }

  const headingOrderIssues: string[] = [];
  let prevLevel = 0;
  $("h1, h2, h3, h4, h5, h6").each((_, el) => {
    const level = Number(el.tagName.slice(1));
    if (prevLevel === 0 && level > 1) {
      headingOrderIssues.push(`First heading is H${level} instead of H1`);
    } else if (prevLevel > 0 && level > prevLevel + 1) {
      headingOrderIssues.push(`Skipped from H${prevLevel} to H${level}`);
    }
    prevLevel = level;
  });

  if (headingOrderIssues.length > 0) {
    issues.push({
      id: "heading-order",
      severity: "low",
      category: "Accessibility & Structure",
      title: "Skipped heading levels",
      found: headingOrderIssues.join("; "),
      whyItMatters:
        "Sequential heading levels help assistive technologies and crawlers parse page sections.",
      fix: "Adjust heading tags so levels descend sequentially (H1 -> H2 -> H3).",
    });
  }

  // Images alt text
  let totalImages = 0;
  let imagesMissingAlt = 0;
  let imagesEmptyAlt = 0;
  $("img").each((_, el) => {
    totalImages += 1;
    const alt = $(el).attr("alt");
    if (alt === undefined) {
      imagesMissingAlt += 1;
    } else if (alt.trim() === "") {
      imagesEmptyAlt += 1;
    }
  });

  if (imagesMissingAlt > 0) {
    issues.push({
      id: "images-missing-alt",
      severity: "high",
      category: "Accessibility & Image SEO",
      title: "Images missing alt attribute",
      found: `${imagesMissingAlt} of ${totalImages} <img> elements have no alt attribute`,
      whyItMatters:
        "Missing alt attributes hurt screen-reader accessibility and image search indexing.",
      fix: 'Review each flagged image visually and add descriptive alt="..." text (or alt="" if purely decorative).',
    });
    unchecked.push({
      item: `Visual alt-text review for ${imagesMissingAlt} image(s)`,
      reason:
        "Text-only HTML audit cannot see image contents; alt text must not be guessed from filenames.",
    });
  }

  // Viewport
  const hasViewport = $('meta[name="viewport"]').length > 0;
  if (!hasViewport) {
    issues.push({
      id: "missing-viewport",
      severity: "high",
      category: "Mobile Usability",
      title: "Missing mobile viewport meta tag",
      found: "(none)",
      whyItMatters:
        "Mobile-first indexing requires a responsive viewport configuration.",
      fix: '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    });
  }

  // Open Graph
  const ogTagsPresent = [
    "og:title",
    "og:description",
    "og:image",
    "og:type",
  ].filter((prop) => $(`meta[property="${prop}"]`).attr("content")?.trim());

  if (ogTagsPresent.length < 3) {
    issues.push({
      id: "incomplete-og",
      severity: "low",
      category: "Social Sharing",
      title: "Incomplete Open Graph tags",
      found:
        ogTagsPresent.length > 0
          ? `Found only: ${ogTagsPresent.join(", ")}`
          : "No Open Graph tags found",
      whyItMatters:
        "Open Graph tags control how links preview on LinkedIn, Slack, and Meta.",
      fix: 'Add og:title, og:description, og:image, and og:type meta tags in <head>.',
    });
  }

  // Structured data (JSON-LD)
  const structuredDataTypes: string[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).html()?.trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as { "@type"?: string | string[] };
      if (parsed["@type"]) {
        structuredDataTypes.push(
          Array.isArray(parsed["@type"])
            ? parsed["@type"].join(", ")
            : parsed["@type"]
        );
      } else {
        structuredDataTypes.push("JSON-LD");
      }
    } catch {
      structuredDataTypes.push("Invalid JSON-LD");
    }
  });

  if (structuredDataTypes.length === 0) {
    issues.push({
      id: "no-structured-data",
      severity: "low",
      category: "Rich Results",
      title: "No JSON-LD structured data found",
      found: "0 application/ld+json blocks",
      whyItMatters:
        "Schema.org JSON-LD helps search engines understand entities and eligibility for rich results.",
      fix: "Add appropriate Schema.org JSON-LD (e.g., Organization, Product, Article, or FAQPage).",
    });
  }

  // Internal & external links + broken link check (capped at 20)
  const uniqueLinks = new Set<string>();
  let internalLinkCount = 0;
  let externalLinkCount = 0;

  $("a[href]").each((_, el) => {
    const href = $(el).attr("href")?.trim();
    if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:")) {
      return;
    }
    try {
      const resolved = new URL(href, fetched.finalUrl);
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return;
      if (resolved.host === finalParsed.host) {
        internalLinkCount += 1;
      } else {
        externalLinkCount += 1;
      }
      uniqueLinks.add(resolved.toString());
    } catch {
      // Ignore malformed hrefs
    }
  });

  const linksToCheck = Array.from(uniqueLinks).slice(
    0,
    RUN_CAPS.maxBrokenLinksToCheck
  );
  const brokenLinks: { url: string; status: number | string }[] = [];

  if (!options.skipLinkCheck && linksToCheck.length > 0) {
    await options.onProgress?.(
      `Checking ${linksToCheck.length} links (cap: ${RUN_CAPS.maxBrokenLinksToCheck})...`
    );
    for (const linkUrl of linksToCheck) {
      const res = await checkSingleLink(linkUrl, fetchFn, options.lookupFn);
      if (!res.ok) {
        brokenLinks.push({ url: linkUrl, status: res.status });
      }
    }
    if (uniqueLinks.size > RUN_CAPS.maxBrokenLinksToCheck) {
      unchecked.push({
        item: `${uniqueLinks.size - RUN_CAPS.maxBrokenLinksToCheck} additional links`,
        reason: `Broken link check is capped at ${RUN_CAPS.maxBrokenLinksToCheck} unique links per audit.`,
      });
    }
  } else if (options.skipLinkCheck && uniqueLinks.size > 0) {
    unchecked.push({
      item: `${uniqueLinks.size} page links`,
      reason: "Link checking skipped for this run.",
    });
  }

  if (brokenLinks.length > 0) {
    issues.push({
      id: "broken-links",
      severity: "high",
      category: "Links",
      title: `${brokenLinks.length} broken link(s) detected`,
      found: brokenLinks.map((b) => `${b.url} (${b.status})`).join("; "),
      whyItMatters:
        "Broken links frustrate visitors and waste crawl budget.",
      fix: "Update or remove the broken href targets listed above.",
    });
  }

  // Sitemap check
  const sitemapUrls = [...fetched.sitemapUrlsFromRobots];
  let sitemapFound = sitemapUrls.length > 0;
  if (!sitemapFound && !options.skipLinkCheck) {
    const defaultSitemap = `${finalParsed.origin}/sitemap.xml`;
    const smCheck = await checkSingleLink(defaultSitemap, fetchFn, options.lookupFn);
    if (smCheck.ok) {
      sitemapFound = true;
      sitemapUrls.push(defaultSitemap);
    }
  }
  if (!sitemapFound) {
    issues.push({
      id: "missing-sitemap",
      severity: "medium",
      category: "Crawlability",
      title: "No XML sitemap discovered",
      found: "Not declared in robots.txt and /sitemap.xml not reachable",
      whyItMatters:
        "An XML sitemap helps search engines discover and prioritize important URLs.",
      fix: `Publish /sitemap.xml and declare "Sitemap: ${finalParsed.origin}/sitemap.xml" in robots.txt.`,
    });
  }

  // Word count
  const visibleWordCount = fetched.textContent
    ? fetched.textContent.split(/\s+/).filter(Boolean).length
    : 0;
  if (visibleWordCount < 150) {
    issues.push({
      id: "thin-content",
      severity: "medium",
      category: "Content",
      title: "Low visible word count",
      found: `${visibleWordCount} visible words`,
      whyItMatters:
        "Very thin pages often fail to satisfy search intent or may indicate client-side rendering.",
      fix: "Verify the page isn't relying solely on client-side JS, and ensure sufficient helpful copy.",
    });
  }

  // Core Web Vitals (only if PSI returns them)
  let coreWebVitals: CoreWebVitalsData | null = null;
  if (!options.skipCwv) {
    const cwv = await fetchCoreWebVitals(fetched.finalUrl, fetchFn);
    if (cwv.data) {
      coreWebVitals = cwv.data;
    } else if (cwv.reason) {
      unchecked.push({ item: "Core Web Vitals (LCP, CLS, INP)", reason: cwv.reason });
    }
  }

  // Sort issues by severity
  issues.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);

  return {
    ok: true,
    requestedUrl,
    finalUrl: fetched.finalUrl,
    fetchedAt: fetched.fetchedAt,
    status: fetched.status,
    promptInjectionSignals: fetched.promptInjectionSignals,
    metrics: {
      https: isHttps,
      redirectCount: fetched.redirectChain.length,
      title: titleText,
      titleLength: titleLen,
      metaDescription: metaDesc,
      metaDescriptionLength: metaDescLen,
      metaRobots,
      canonical,
      h1Count: h1Values.length,
      h1Values,
      headingOrderIssues,
      totalImages,
      imagesMissingAlt,
      imagesEmptyAlt,
      internalLinkCount,
      externalLinkCount,
      brokenLinksChecked: linksToCheck.length,
      brokenLinks,
      structuredDataTypes,
      ogTagsPresent,
      hasViewport,
      sitemapFound,
      sitemapUrls,
      visibleWordCount,
      coreWebVitals,
    },
    issues,
    unchecked,
  };
}
