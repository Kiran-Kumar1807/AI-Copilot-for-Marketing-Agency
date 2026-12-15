/**
 * Client-facing export formatters.
 * Internal notes (assumptionsAndPlaceholders, validation warnings, etc.) are excluded
 * from all client-facing exports.
 */

export interface ExportContext {
  clientName: string;
  title: string;
  status: string;
  date: string;
  content: Record<string, unknown>;
}

function formatStatusLabel(status: string): string {
  if (status === "approved") return "Approved";
  if (status === "changes_requested") return "Changes requested";
  return "Draft";
}

function stripInternalKeys(obj: unknown): unknown {
  if (Array.isArray(obj)) {
    return obj.map(stripInternalKeys);
  }
  if (obj && typeof obj === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (
        k === "assumptionsAndPlaceholders" ||
        k === "promptInjectionSignals" ||
        k === "validation_json" ||
        k === "internalNotes"
      ) {
        continue;
      }
      out[k] = stripInternalKeys(v);
    }
    return out;
  }
  return obj;
}

export function toPlainTextExport(ctx: ExportContext): string {
  const clean = stripInternalKeys(ctx.content) as Record<string, unknown>;
  const header = [
    `Client: ${ctx.clientName}`,
    `Deliverable: ${ctx.title}`,
    `Date: ${ctx.date}`,
    `Status: ${formatStatusLabel(ctx.status)}`,
    "",
  ];

  if (clean.kind === "on_brand_copy" && clean.draft && typeof clean.draft === "object") {
    const d = clean.draft as Record<string, unknown>;
    const lines = [...header];
    if (Array.isArray(d.headlines) && d.headlines.length > 0) {
      lines.push("Headlines:", ...d.headlines.map((h) => `- ${String(h)}`), "");
    }
    if (Array.isArray(d.descriptions) && d.descriptions.length > 0) {
      lines.push("Descriptions:", ...d.descriptions.map((x) => `- ${String(x)}`), "");
    }
    if (d.primaryText) lines.push(`Primary Text:\n${String(d.primaryText)}`, "");
    if (d.subject) lines.push(`Subject: ${String(d.subject)}`, "");
    if (d.body) lines.push(`Body:\n${String(d.body)}`, "");
    if (d.cta) lines.push(`CTA: ${String(d.cta)}`);
    return lines.join("\n").trim();
  }

  return [...header, JSON.stringify(clean, null, 2)].join("\n");
}

export function toMarkdownExport(ctx: ExportContext): string {
  const clean = stripInternalKeys(ctx.content) as Record<string, unknown>;
  const lines = [
    `# ${ctx.title}`,
    "",
    `- **Client:** ${ctx.clientName}`,
    `- **Date:** ${ctx.date}`,
    `- **Status:** ${formatStatusLabel(ctx.status)}`,
    "",
  ];

  if (clean.kind === "on_brand_copy" && clean.draft && typeof clean.draft === "object") {
    const d = clean.draft as Record<string, unknown>;
    if (Array.isArray(d.headlines) && d.headlines.length > 0) {
      lines.push("## Headlines", ...d.headlines.map((h) => `- ${String(h)}`), "");
    }
    if (Array.isArray(d.descriptions) && d.descriptions.length > 0) {
      lines.push("## Descriptions", ...d.descriptions.map((x) => `- ${String(x)}`), "");
    }
    if (d.primaryText) lines.push("## Primary Text", String(d.primaryText), "");
    if (d.subject) lines.push(`**Subject:** ${String(d.subject)}`, "");
    if (d.body) lines.push("## Body", String(d.body), "");
    if (d.cta) lines.push(`**CTA:** ${String(d.cta)}`);
    return lines.join("\n").trim();
  }

  lines.push("```json", JSON.stringify(clean, null, 2), "```");
  return lines.join("\n");
}

export function toSlackExport(ctx: ExportContext): string {
  const clean = stripInternalKeys(ctx.content) as Record<string, unknown>;
  const lines = [
    `*${ctx.title}*`,
    `_Client:_ ${ctx.clientName} | _Date:_ ${ctx.date} | _Status:_ ${formatStatusLabel(ctx.status)}`,
    "",
  ];

  if (clean.kind === "on_brand_copy" && clean.draft && typeof clean.draft === "object") {
    const d = clean.draft as Record<string, unknown>;
    if (Array.isArray(d.headlines) && d.headlines.length > 0) {
      lines.push("*Headlines:*", ...d.headlines.map((h) => `• ${String(h)}`), "");
    }
    if (Array.isArray(d.descriptions) && d.descriptions.length > 0) {
      lines.push("*Descriptions:*", ...d.descriptions.map((x) => `• ${String(x)}`), "");
    }
    if (d.primaryText) lines.push(`*Primary Text:*\n${String(d.primaryText)}`, "");
    if (d.subject) lines.push(`*Subject:* ${String(d.subject)}`, "");
    if (d.body) lines.push(`${String(d.body)}`, "");
    if (d.cta) lines.push(`*CTA:* ${String(d.cta)}`);
    return lines.join("\n").trim();
  }

  return [...lines, "```", JSON.stringify(clean, null, 2), "```"].join("\n");
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function toRichTextHtmlExport(ctx: ExportContext): string {
  const plain = toPlainTextExport(ctx);
  const paragraphs = plain
    .split(/\n\n+/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br/>")}</p>`)
    .join("");
  return `<div><h2>${escapeHtml(ctx.title)}</h2>${paragraphs}</div>`;
}

function csvCell(value: string): string {
  const escaped = value.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function toAdVariationsCsv(content: Record<string, unknown>): string {
  const rows: string[][] = [
    ["Angle", "Channel", "Headline", "Description", "PrimaryText", "CTA"],
  ];

  if (content.kind === "campaign_pack" && content.package && typeof content.package === "object") {
    const pkg = content.package as {
      angles?: {
        angleName?: string;
        googleRsa?: { headlines?: string[]; descriptions?: string[] };
        metaAd?: { primaryText?: string; headline?: string };
      }[];
    };
    for (const angle of pkg.angles ?? []) {
      const name = angle.angleName ?? "";
      const headlines = angle.googleRsa?.headlines ?? [];
      const descs = angle.googleRsa?.descriptions ?? [];
      const maxLen = Math.max(headlines.length, descs.length, 1);
      for (let i = 0; i < maxLen; i++) {
        rows.push([
          name,
          "Google Search RSA",
          headlines[i] ?? "",
          descs[i] ?? "",
          "",
          "",
        ]);
      }
      if (angle.metaAd) {
        rows.push([
          name,
          "Meta Ad",
          angle.metaAd.headline ?? "",
          "",
          angle.metaAd.primaryText ?? "",
          "",
        ]);
      }
    }
  } else if (content.kind === "on_brand_copy" && content.draft && typeof content.draft === "object") {
    const d = content.draft as {
      headlines?: string[];
      descriptions?: string[];
      primaryText?: string;
      cta?: string;
    };
    const headlines = d.headlines ?? [];
    const descs = d.descriptions ?? [];
    const maxLen = Math.max(headlines.length, descs.length, 1);
    for (let i = 0; i < maxLen; i++) {
      rows.push([
        "Primary",
        String(content.channel ?? "Ad"),
        headlines[i] ?? "",
        descs[i] ?? "",
        d.primaryText ?? "",
        d.cta ?? "",
      ]);
    }
  }

  return rows.map((r) => r.map(csvCell).join(",")).join("\n");
}
