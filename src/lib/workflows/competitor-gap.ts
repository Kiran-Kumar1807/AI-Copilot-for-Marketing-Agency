import * as cheerio from "cheerio";
import { z } from "zod";
import type { AuthenticatedContext } from "@/lib/supabase/workspace-context";
import { RunEventEmitter } from "@/lib/queue/run-manager";
import { searchSerp, type SearchSerpResult } from "@/lib/tools/search-serp";
import { fetchPage, type FetchPageOptions } from "@/lib/tools/fetch-page";
import { getLlmAdapter, type LlmAdapter } from "@/lib/adapters/llm";
import { assertQuotaAvailable, recordQuotaUsage } from "@/lib/quota/tracker";
import { buildCopilotSystemPrompt } from "@/lib/prompts/system-prompt";
import type { SerpAdapter } from "@/lib/adapters/serp";

export interface CompetitorPageSummary {
  position: number;
  url: string;
  domain: string;
  title: string;
  h1: string | null;
  headings: string[];
  wordCount: number;
  fetchedAt: string;
  promptInjectionSignals: string[];
}

export interface BlockedCompetitorPage {
  position: number;
  url: string;
  reason: string;
}

export interface CompetitorGapReport {
  keyword: string;
  country: string;
  language: string;
  device: "desktop" | "mobile";
  serpFetchedAt: string;
  serpCached: boolean;
  clientDomain: string | null;
  clientPosition: number | null;
  clientUrlObserved: string | null;
  pagesReadCount: number;
  analysisStrength: "solid" | "weak";
  strengthNote: string;
  competitorPages: CompetitorPageSummary[];
  blockedPages: BlockedCompetitorPage[];
  searchIntent: string;
  dominantPageType: string;
  topics: { topic: string; coveredByUrls: string[]; clientMissing: boolean }[];
  questions: { question: string; coveredByUrls: string[] }[];
  clientGaps: string[];
  observedPatterns: string[];
  inferenceDisclaimer: string;
}

const gapSynthesisSchema = z.object({
  searchIntent: z.string().default("informational"),
  dominantPageType: z.string().default("guide"),
  topics: z
    .array(
      z.object({
        topic: z.string(),
        coveredByUrls: z.array(z.string()).default([]),
        clientMissing: z.boolean().default(true),
      })
    )
    .default([]),
  questions: z
    .array(
      z.object({
        question: z.string(),
        coveredByUrls: z.array(z.string()).default([]),
      })
    )
    .default([]),
  clientGaps: z.array(z.string()).default([]),
  observedPatterns: z.array(z.string()).default([]),
});

function normalizeDomain(domainOrUrl: string | null | undefined): string | null {
  if (!domainOrUrl) return null;
  const cleaned = domainOrUrl.trim().toLowerCase();
  if (!cleaned) return null;
  try {
    const u = cleaned.includes("://") ? new URL(cleaned) : new URL(`https://${cleaned}`);
    return u.hostname.replace(/^www\./, "");
  } catch {
    return cleaned.replace(/^www\./, "");
  }
}

function summarizeHtmlPage(
  html: string,
  textContent: string
): { title: string; h1: string | null; headings: string[]; wordCount: number } {
  const $ = cheerio.load(html);
  const title = $("head title").first().text().trim() || "";
  const h1 = $("h1").first().text().replace(/\s+/g, " ").trim() || null;
  const headings = $("h1, h2, h3")
    .map((_, el) => `${el.tagName.toUpperCase()}: ${$(el).text().replace(/\s+/g, " ").trim()}`)
    .get()
    .filter(Boolean)
    .slice(0, 25);
  const wordCount = textContent ? textContent.split(/\s+/).filter(Boolean).length : 0;
  return { title, h1, headings, wordCount };
}

export interface CompetitorGapInput {
  keyword: string;
  country?: string;
  language?: string;
  device?: "desktop" | "mobile";
  clientPageUrl?: string;
}

export async function analyzeCompetitorGaps(
  ctx: AuthenticatedContext,
  input: CompetitorGapInput,
  deps?: {
    serpAdapter?: SerpAdapter;
    llmAdapter?: LlmAdapter;
    fetchOptions?: FetchPageOptions;
    onProgress?: (msg: string) => Promise<void> | void;
  }
): Promise<CompetitorGapReport> {
  if (!ctx.activeWorkspace) {
    throw new Error("No active client workspace selected.");
  }

  const clientDomain = normalizeDomain(ctx.activeWorkspace.domain);
  await deps?.onProgress?.(`Fetching live Google SERP for "${input.keyword}"...`);

  const serp: SearchSerpResult = await searchSerp(
    ctx,
    {
      keyword: input.keyword,
      country: input.country,
      language: input.language,
      device: input.device,
    },
    deps?.serpAdapter
  );

  // Locate client domain in SERP and exclude it from competitors
  let clientPosition: number | null = null;
  let clientUrlObserved: string | null = input.clientPageUrl?.trim() || null;

  const competitorCandidates = serp.organicResults.filter((r) => {
    const rDomain = normalizeDomain(r.domain || r.url);
    if (clientDomain && rDomain && (rDomain === clientDomain || rDomain.endsWith(`.${clientDomain}`))) {
      if (clientPosition === null) {
        clientPosition = r.position;
        if (!clientUrlObserved) clientUrlObserved = r.url;
      }
      return false;
    }
    return true;
  });

  // Take up to top 5 relevant organic competitor pages; never silently replace blocked ones
  const top5 = competitorCandidates.slice(0, 5);
  const competitorPages: CompetitorPageSummary[] = [];
  const blockedPages: BlockedCompetitorPage[] = [];

  for (let i = 0; i < top5.length; i++) {
    const item = top5[i];
    await deps?.onProgress?.(
      `Reading competitor page ${i + 1} of ${top5.length}: ${item.domain || item.url}`
    );

    const fetched = await fetchPage(item.url, deps?.fetchOptions);
    if (!fetched.ok) {
      blockedPages.push({
        position: item.position,
        url: item.url,
        reason: fetched.error ?? `HTTP ${fetched.status}`,
      });
      continue;
    }

    const parsed = summarizeHtmlPage(fetched.rawHtml, fetched.textContent);
    competitorPages.push({
      position: item.position,
      url: fetched.finalUrl,
      domain: item.domain,
      title: parsed.title || item.title,
      h1: parsed.h1,
      headings: parsed.headings,
      wordCount: parsed.wordCount,
      fetchedAt: fetched.fetchedAt,
      promptInjectionSignals: fetched.promptInjectionSignals,
    });
  }

  // Optionally read client's own page if known
  let clientPageSummary: { url: string; headings: string[]; wordCount: number } | null = null;
  if (clientUrlObserved) {
    await deps?.onProgress?.(`Reading client page: ${clientUrlObserved}`);
    const clientFetched = await fetchPage(clientUrlObserved, deps?.fetchOptions);
    if (clientFetched.ok) {
      const parsed = summarizeHtmlPage(clientFetched.rawHtml, clientFetched.textContent);
      clientPageSummary = {
        url: clientFetched.finalUrl,
        headings: parsed.headings,
        wordCount: parsed.wordCount,
      };
    }
  }

  const pagesReadCount = competitorPages.length;
  const analysisStrength: "solid" | "weak" = pagesReadCount >= 3 ? "solid" : "weak";
  const strengthNote =
    analysisStrength === "weak"
      ? `Analysis is weak: only ${pagesReadCount} of ${top5.length} competitor pages could be read.`
      : `Analyzed ${pagesReadCount} of ${top5.length} top organic competitor pages.`;

  // Default deterministic fallback if no pages were read or LLM is unavailable
  let synthesis: z.infer<typeof gapSynthesisSchema> = {
    searchIntent: "Unable to determine reliably",
    dominantPageType: "Unknown",
    topics: [],
    questions: serp.relatedQuestions.map((q) => ({ question: q, coveredByUrls: [] })),
    clientGaps: [],
    observedPatterns: [],
  };

  if (competitorPages.length > 0) {
    const llm = deps?.llmAdapter ?? getLlmAdapter();
    await assertQuotaAvailable(ctx.supabase, ctx.agency.id, llm.provider);
    await deps?.onProgress?.("Synthesizing competitor topics, intent, and gaps...");

    const { data: brandProfile } = await ctx.supabase
      .from("brand_profiles")
      .select("*")
      .eq("workspace_id", ctx.activeWorkspace.id)
      .maybeSingle();

    const systemPrompt = buildCopilotSystemPrompt({
      agencyName: ctx.agency.name,
      clientName: ctx.activeWorkspace.name,
      brandProfile,
      agencyBannedPhrases: ctx.agency.banned_phrases,
      workspaceBannedPhrasesOverride: ctx.activeWorkspace.banned_phrases_override,
    });

    const completion = await llm.complete({
      jsonMode: true,
      maxTokens: 1500,
      temperature: 0.2,
      messages: [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content: `Analyze these observed SERP and competitor page structures for keyword "${serp.keyword}".
Rules:
- Never report search volume, keyword difficulty, backlinks, or traffic.
- Present patterns strictly as inferences from the ${pagesReadCount} pages observed, never as known Google ranking rules.
- Only cite URLs from the provided list.
Return valid JSON:
{
  "searchIntent": string,
  "dominantPageType": string,
  "topics": [{ "topic": string, "coveredByUrls": string[], "clientMissing": boolean }],
  "questions": [{ "question": string, "coveredByUrls": string[] }],
  "clientGaps": string[],
  "observedPatterns": string[]
}

Observed data:
${JSON.stringify({
  keyword: serp.keyword,
  relatedQuestions: serp.relatedQuestions,
  competitorPages: competitorPages.map((p) => ({
    url: p.url,
    position: p.position,
    title: p.title,
    wordCount: p.wordCount,
    headings: p.headings.slice(0, 15),
  })),
  clientPage: clientPageSummary,
})}`,
        },
      ],
    });

    await recordQuotaUsage(ctx.supabase, ctx.agency.id, llm.provider, completion.tokensUsed);

    try {
      synthesis = gapSynthesisSchema.parse(JSON.parse(completion.content));
    } catch {
      // Keep deterministic fallback if JSON parsing fails
    }
  }

  return {
    keyword: serp.keyword,
    country: serp.country,
    language: serp.language,
    device: serp.device,
    serpFetchedAt: serp.fetchedAt,
    serpCached: serp.cached,
    clientDomain,
    clientPosition,
    clientUrlObserved,
    pagesReadCount,
    analysisStrength,
    strengthNote,
    competitorPages,
    blockedPages,
    ...synthesis,
    inferenceDisclaimer: `Patterns above are inferences from the ${pagesReadCount} competitor page(s) read, not confirmed Google ranking rules. No search volume, keyword difficulty, or traffic metrics are reported without a connected data source.`,
  };
}

export async function executeCompetitorGapRun(
  ctx: AuthenticatedContext,
  runId: string,
  input: CompetitorGapInput
): Promise<void> {
  if (!ctx.activeWorkspace) return;
  const workspaceId = ctx.activeWorkspace.id;
  const agencyId = ctx.agency.id;

  const emitter = new RunEventEmitter(ctx.supabase, agencyId, workspaceId, runId);

  try {
    await ctx.supabase
      .from("runs")
      .update({ status: "running", started_at: new Date().toISOString() })
      .eq("id", runId)
      .eq("workspace_id", workspaceId);

    const report = await analyzeCompetitorGaps(ctx, input, {
      onProgress: async (msg) => {
        if (!(await emitter.isCancelled())) {
          await emitter.emit("tool_progress", msg);
        }
      },
    });

    if (await emitter.isCancelled()) {
      await emitter.emit("done", "Run cancelled by user.");
      return;
    }

    // Record sources
    for (const page of report.competitorPages) {
      await ctx.supabase.from("sources").insert({
        agency_id: agencyId,
        workspace_id: workspaceId,
        run_id: runId,
        url: page.url,
        source_type: "webpage",
        status: "ok",
        title: page.title,
        fetched_at: page.fetchedAt,
        metadata_json: { position: page.position, wordCount: page.wordCount },
      });
    }
    for (const blocked of report.blockedPages) {
      await ctx.supabase.from("sources").insert({
        agency_id: agencyId,
        workspace_id: workspaceId,
        run_id: runId,
        url: blocked.url,
        source_type: "webpage",
        status: "blocked",
        fetched_at: new Date().toISOString(),
        metadata_json: { position: blocked.position, reason: blocked.reason },
      });
    }

    const contentJson = {
      kind: "competitor_gap",
      clientName: ctx.activeWorkspace.name,
      generatedAt: new Date().toISOString(),
      report,
    };

    const { data: output } = await ctx.supabase
      .from("outputs")
      .insert({
        agency_id: agencyId,
        workspace_id: workspaceId,
        run_id: runId,
        type: "competitor_gap",
        title: `Competitor Gap: ${report.keyword}`,
        status: "draft",
        created_by: ctx.user.id,
      })
      .select("id")
      .single();

    if (output) {
      const { data: version } = await ctx.supabase
        .from("output_versions")
        .insert({
          agency_id: agencyId,
          workspace_id: workspaceId,
          output_id: output.id,
          version_number: 1,
          content_json: contentJson,
          created_by: ctx.user.id,
        })
        .select("id")
        .single();

      if (version) {
        await ctx.supabase
          .from("outputs")
          .update({ current_version_id: version.id })
          .eq("id", output.id)
          .eq("workspace_id", workspaceId);
      }

      await emitter.emit("done", report.strengthNote, { outputId: output.id });
    }

    await ctx.supabase
      .from("runs")
      .update({ status: "completed", completed_at: new Date().toISOString() })
      .eq("id", runId)
      .eq("workspace_id", workspaceId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Competitor analysis failed.";
    await emitter.emit("error", msg);
    await ctx.supabase
      .from("runs")
      .update({
        status: "failed",
        error_message: msg,
        completed_at: new Date().toISOString(),
      })
      .eq("id", runId)
      .eq("workspace_id", workspaceId);
    await emitter.emit("done", "Run failed.");
  }
}
