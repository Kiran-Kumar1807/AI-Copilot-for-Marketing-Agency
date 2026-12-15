import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  toAdVariationsCsv,
  toMarkdownExport,
  toPlainTextExport,
  toRichTextHtmlExport,
  toSlackExport,
} from "@/lib/exports/formatters";
import {
  assertQuotaAvailable,
  getQuotaStatus,
  QuotaExhaustedError,
} from "@/lib/quota/tracker";
import type { SupabaseClient } from "@supabase/supabase-js";

function walkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      files.push(...walkFiles(full));
    } else {
      files.push(full);
    }
  }
  return files;
}

describe("Phase 6: Human Approval First — No Publish Capabilities (Acceptance Test #7)", () => {
  it("contains no API route or agent tool that publishes, sends, or launches campaigns", () => {
    const apiFiles = walkFiles(path.resolve(process.cwd(), "src/app/api"));
    const toolFiles = walkFiles(path.resolve(process.cwd(), "src/lib/tools"));
    const allPaths = [...apiFiles, ...toolFiles].map((p) =>
      p.toLowerCase().replace(/\\/g, "/")
    );

    const forbiddenSegments = ["/publish", "/launch", "/send-email", "/post-ad"];
    for (const filePath of allPaths) {
      for (const seg of forbiddenSegments) {
        expect(filePath).not.toContain(seg);
      }
    }
  });
});

describe("Phase 6: Client-Facing Exporters & Internal Notes Stripping", () => {
  const sampleCtx = {
    clientName: "Acme Robotics",
    title: "Google RSA Draft",
    status: "approved",
    date: "2026-12-14",
    content: {
      kind: "on_brand_copy",
      channel: "google_rsa",
      draft: {
        headlines: ["Fast Packing Cobots"],
        descriptions: ["Automate palletizing in 14 days."],
        cta: "Book demo",
        assumptionsAndPlaceholders: ["INTERNAL NOTE: verify throughput metric"],
      },
    },
  };

  it("strips internal notes from Markdown, Slack, Rich Text, and Plain Text exports", () => {
    const md = toMarkdownExport(sampleCtx);
    const slack = toSlackExport(sampleCtx);
    const html = toRichTextHtmlExport(sampleCtx);
    const plain = toPlainTextExport(sampleCtx);

    for (const out of [md, slack, html, plain]) {
      expect(out).toContain("Acme Robotics");
      expect(out).toContain("Fast Packing Cobots");
      expect(out).not.toContain("INTERNAL NOTE");
    }
    expect(md).toContain("# Google RSA Draft");
    expect(slack).toContain("*Google RSA Draft*");
    expect(html).toContain("<h2>Google RSA Draft</h2>");
  });

  it("exports ad variations as valid CSV", () => {
    const csv = toAdVariationsCsv(sampleCtx.content);
    expect(csv).toContain('"Angle","Channel","Headline","Description","PrimaryText","CTA"');
    expect(csv).toContain('"Fast Packing Cobots"');
  });
});

describe("Phase 6: Quota 80% Warning & Hard Stop", () => {
  function makeQuotaSupabase(used: number, limit: number): SupabaseClient {
    const chain: Record<string, unknown> = {};
    chain.select = () => chain;
    chain.eq = () => chain;
    chain.maybeSingle = async () => ({
      data: { used_amount: used, limit_amount: limit },
      error: null,
    });
    return { from: () => chain } as unknown as SupabaseClient;
  }

  it("warns at 80% usage and throws QuotaExhaustedError at 100%", async () => {
    const warnStatus = await getQuotaStatus(
      makeQuotaSupabase(200, 250),
      "agency-1",
      "serpapi"
    );
    expect(warnStatus.percentUsed).toBe(80);
    expect(warnStatus.warning).toBe(true);
    expect(warnStatus.exhausted).toBe(false);

    await expect(
      assertQuotaAvailable(makeQuotaSupabase(250, 250), "agency-1", "serpapi")
    ).rejects.toBeInstanceOf(QuotaExhaustedError);
  });
});
