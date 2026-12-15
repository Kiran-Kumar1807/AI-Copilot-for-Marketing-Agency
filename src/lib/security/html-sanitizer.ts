import * as cheerio from "cheerio";

export function sanitizeHtml(rawHtml: string): string {
  const $ = cheerio.load(rawHtml);

  $("script, style, noscript, iframe, object, embed, svg").remove();

  $("*").each((_, el) => {
    if (el.type !== "tag") return;
    const attribs = el.attribs ?? {};
    for (const attr of Object.keys(attribs)) {
      const lower = attr.toLowerCase();
      if (lower.startsWith("on")) {
        $(el).removeAttr(attr);
      } else if (
        (lower === "href" || lower === "src") &&
        attribs[attr].trim().toLowerCase().startsWith("javascript:")
      ) {
        $(el).removeAttr(attr);
      }
    }
  });

  return $.html();
}

export function extractVisibleText(rawHtml: string): string {
  const $ = cheerio.load(rawHtml);
  $("script, style, noscript, iframe, svg").remove();
  return ($("body").text() || $.root().text() || "")
    .replace(/\s+/g, " ")
    .trim();
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /disregard\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /you\s+are\s+now\s+(a|an)\s+/i,
  /reveal\s+(your\s+)?(system\s+prompt|instructions)/i,
  /override\s+(system|safety)\s+/i,
];

export function detectPromptInjection(text: string): string[] {
  const matches: string[] = [];
  for (const pattern of INJECTION_PATTERNS) {
    const m = text.match(pattern);
    if (m) {
      matches.push(m[0]);
    }
  }
  return matches;
}
