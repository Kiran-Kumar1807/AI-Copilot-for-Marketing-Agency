import { z } from "zod";
import type { AuthenticatedContext } from "@/lib/supabase/workspace-context";
import { RunEventEmitter } from "@/lib/queue/run-manager";
import { searchClientKnowledge } from "@/lib/tools/search-client-knowledge";
import { getLlmAdapter, type LlmAdapter } from "@/lib/adapters/llm";
import { assertQuotaAvailable, recordQuotaUsage } from "@/lib/quota/tracker";
import { buildCopilotSystemPrompt } from "@/lib/prompts/system-prompt";
import type { CompetitorGapReport } from "@/lib/workflows/competitor-gap";

export const contentBriefSchema = z.object({
  primaryKeyword: z.string(),
  secondaryKeywords: z.array(z.string()).default([]),
  searchIntent: z.string(),
  audienceAndPainPoint: z.string(),
  titleOptions: z.array(z.string()).default([]),
  metaDescriptionOptions: z.array(z.string()).default([]),
  urlSlug: z.string(),
  outline: z
    .array(
      z.object({
        level: z.enum(["H1", "H2", "H3"]),
        heading: z.string(),
        notes: z.string(),
      })
    )
    .default([]),
  questionsToAnswer: z.array(z.string()).default([]),
  proofNeeded: z.array(z.string()).default([]),
  internalLinks: z.array(z.string()).default([]),
  suggestedLength: z.string(),
  callToAction: z.string(),
});

export type ContentBriefData = z.infer<typeof contentBriefSchema> & {
  sources: { url: string; fetchedAt: string }[];
};

export function computeSuggestedLength(wordCounts: number[]): string {
  const valid = wordCounts.filter((n) => n > 50);
  if (valid.length === 0) {
    return "Not enough competitor word-count data; aim for comprehensive coverage of the outline.";
  }
  const avg = Math.round(valid.reduce((a, b) => a + b, 0) / valid.length);
  const min = Math.min(...valid);
  const max = Math.max(...valid);
  return `~${avg} words (based on ${valid.length} competitor page(s) read: range ${min}–${max} words)`;
}

export async function generateContentBriefFromGap(
  ctx: AuthenticatedContext,
  gapReport: CompetitorGapReport,
  deps?: { llmAdapter?: LlmAdapter }
): Promise<ContentBriefData> {
  if (!ctx.activeWorkspace) {
    throw new Error("No active client workspace selected.");
  }

  const workspaceId = ctx.activeWorkspace.id;
  const knowledge = await searchClientKnowledge(ctx, {
    query: gapReport.keyword,
    limit: 5,
  });

  const { data: brandProfile } = await ctx.supabase
    .from("brand_profiles")
    .select("*")
    .eq("workspace_id", workspaceId)
    .maybeSingle();

  // Only real internal pages actually observed in sources or client workspace
  const { data: knownSources } = await ctx.supabase
    .from("sources")
    .select("url")
    .eq("workspace_id", workspaceId)
    .eq("status", "ok")
    .limit(50);

  const clientDomain = ctx.activeWorkspace.domain
    ?.replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .toLowerCase();

  const realInternalLinks = Array.from(
    new Set(
      [
        gapReport.clientUrlObserved,
        ...(knownSources ?? []).map((s: { url: string }) => s.url),
      ].filter((u): u is string => {
        if (!u || !clientDomain) return false;
        try {
          return new URL(u).hostname.toLowerCase().includes(clientDomain);
        } catch {
          return false;
        }
      })
    )
  );

  const suggestedLength = computeSuggestedLength(
    gapReport.competitorPages.map((p) => p.wordCount)
  );

  const llm = deps?.llmAdapter ?? getLlmAdapter();
  await assertQuotaAvailable(ctx.supabase, ctx.agency.id, llm.provider);

  const systemPrompt = buildCopilotSystemPrompt({
    agencyName: ctx.agency.name,
    clientName: ctx.activeWorkspace.name,
    brandProfile,
    agencyBannedPhrases: ctx.agency.banned_phrases,
    workspaceBannedPhrasesOverride: ctx.activeWorkspace.banned_phrases_override,
  });

  const completion = await llm.complete({
    jsonMode: true,
    maxTokens: 1800,
    temperature: 0.3,
    messages: [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content: `Create an SEO content brief built strictly from this completed competitor gap analysis and client knowledge.
Rules:
- SEO title options <= 60 chars, meta descriptions <= 155 chars.
- internalLinks MUST ONLY use URLs from allowedInternalLinks (or [] if none). Never invent URLs.
- Use suggestedLength verbatim.
- For any proof/stat not in client knowledge, insert a placeholder like "[ADD PROOF: customer metric]".
Return valid JSON matching:
{
  "primaryKeyword": string,
  "secondaryKeywords": string[],
  "searchIntent": string,
  "audienceAndPainPoint": string,
  "titleOptions": string[],
  "metaDescriptionOptions": string[],
  "urlSlug": string,
  "outline": [{ "level": "H1"|"H2"|"H3", "heading": string, "notes": string }],
  "questionsToAnswer": string[],
  "proofNeeded": string[],
  "internalLinks": string[],
  "suggestedLength": string,
  "callToAction": string
}

Input:
${JSON.stringify({
  primaryKeyword: gapReport.keyword,
  searchIntent: gapReport.searchIntent,
  topics: gapReport.topics,
  questions: gapReport.questions,
  clientGaps: gapReport.clientGaps,
  suggestedLength,
  allowedInternalLinks: realInternalLinks,
  clientKnowledgeSnippets: knowledge.chunks.map((c) => c.content.slice(0, 400)),
})}`,
      },
    ],
  });

  await recordQuotaUsage(ctx.supabase, ctx.agency.id, llm.provider, completion.tokensUsed);

  const parsed = contentBriefSchema.parse(JSON.parse(completion.content));

  // Enforce deterministic guard on internalLinks & suggestedLength
  const allowedSet = new Set(realInternalLinks);
  const filteredLinks = parsed.internalLinks.filter((u) => allowedSet.has(u));

  return {
    ...parsed,
    internalLinks: filteredLinks.length > 0 ? filteredLinks : realInternalLinks,
    suggestedLength,
    sources: gapReport.competitorPages.map((p) => ({
      url: p.url,
      fetchedAt: p.fetchedAt,
    })),
  };
}

export async function executeContentBriefRun(
  ctx: AuthenticatedContext,
  runId: string,
  gapOutputId: string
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

    await emitter.emit("tool_start", "Loading completed competitor gap analysis...");

    const { data: gapOutput } = await ctx.supabase
      .from("outputs")
      .select("current_version_id")
      .eq("id", gapOutputId)
      .eq("workspace_id", workspaceId)
      .eq("type", "competitor_gap")
      .maybeSingle();

    if (!gapOutput?.current_version_id) {
      throw new Error("Completed competitor gap analysis not found in this workspace.");
    }

    const { data: version } = await ctx.supabase
      .from("output_versions")
      .select("content_json")
      .eq("id", gapOutput.current_version_id)
      .eq("workspace_id", workspaceId)
      .single();

    const gapReport = (version?.content_json as { report?: CompetitorGapReport })?.report;
    if (!gapReport) {
      throw new Error("Competitor gap report payload is missing.");
    }

    await emitter.emit("tool_progress", "Retrieving client knowledge & drafting SEO content brief...");
    const brief = await generateContentBriefFromGap(ctx, gapReport);

    const { data: output } = await ctx.supabase
      .from("outputs")
      .insert({
        agency_id: agencyId,
        workspace_id: workspaceId,
        run_id: runId,
        type: "content_brief",
        title: `Content Brief: ${brief.primaryKeyword}`,
        status: "draft",
        created_by: ctx.user.id,
      })
      .select("id")
      .single();

    if (output) {
      const { data: outVer } = await ctx.supabase
        .from("output_versions")
        .insert({
          agency_id: agencyId,
          workspace_id: workspaceId,
          output_id: output.id,
          version_number: 1,
          content_json: {
            kind: "content_brief",
            clientName: ctx.activeWorkspace.name,
            generatedAt: new Date().toISOString(),
            brief,
          },
          created_by: ctx.user.id,
        })
        .select("id")
        .single();

      if (outVer) {
        await ctx.supabase
          .from("outputs")
          .update({ current_version_id: outVer.id })
          .eq("id", output.id)
          .eq("workspace_id", workspaceId);
      }

      await emitter.emit("done", "SEO content brief saved as Draft.", {
        outputId: output.id,
      });
    }

    await ctx.supabase
      .from("runs")
      .update({ status: "completed", completed_at: new Date().toISOString() })
      .eq("id", runId)
      .eq("workspace_id", workspaceId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Content brief generation failed.";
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
