import type { AuthenticatedContext } from "@/lib/supabase/workspace-context";
import { RunEventEmitter } from "@/lib/queue/run-manager";
import { auditPage } from "@/lib/tools/audit-page";
import { getLlmAdapter } from "@/lib/adapters/llm";
import { assertQuotaAvailable, recordQuotaUsage } from "@/lib/quota/tracker";
import { buildCopilotSystemPrompt } from "@/lib/prompts/system-prompt";

export async function executeUrlAuditRun(
  ctx: AuthenticatedContext,
  runId: string,
  targetUrl: string
): Promise<void> {
  if (!ctx.activeWorkspace) return;
  const workspaceId = ctx.activeWorkspace.id;
  const agencyId = ctx.agency.id;

  const { data: lastEvent } = await ctx.supabase
    .from("run_events")
    .select("seq")
    .eq("run_id", runId)
    .order("seq", { ascending: false })
    .limit(1)
    .maybeSingle();

  const emitter = new RunEventEmitter(
    ctx.supabase,
    agencyId,
    workspaceId,
    runId,
    lastEvent?.seq ?? 0
  );

  try {
    await ctx.supabase
      .from("runs")
      .update({ status: "running", started_at: new Date().toISOString() })
      .eq("id", runId)
      .eq("workspace_id", workspaceId);

    await emitter.emit("status", `Starting URL audit for ${targetUrl}`);

    if (await emitter.isCancelled()) {
      await emitter.emit("done", "Run cancelled before fetching.");
      return;
    }

    await emitter.emit("tool_start", `Fetching and auditing ${targetUrl}`);
    const auditResult = await auditPage(targetUrl, {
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

    // Record source fetch outcome
    await ctx.supabase.from("sources").insert({
      agency_id: agencyId,
      workspace_id: workspaceId,
      run_id: runId,
      url: auditResult.finalUrl,
      source_type: "webpage",
      status: auditResult.ok ? "ok" : "blocked",
      title: auditResult.metrics?.title ?? null,
      fetched_at: auditResult.fetchedAt,
      metadata_json: {
        httpStatus: auditResult.status,
        error: auditResult.error ?? null,
      },
    });

    if (!auditResult.ok) {
      await emitter.emit("error", auditResult.error ?? "Audit failed.");
      await ctx.supabase
        .from("runs")
        .update({
          status: "failed",
          error_message: auditResult.error ?? "Fetch failed.",
          completed_at: new Date().toISOString(),
        })
        .eq("id", runId)
        .eq("workspace_id", workspaceId);
      await emitter.emit("done", "Run stopped due to fetch failure.");
      return;
    }

    if (auditResult.promptInjectionSignals.length > 0) {
      await emitter.emit(
        "warning",
        `Untrusted page appeared to contain instruction-like text (${auditResult.promptInjectionSignals.join(
          ", "
        )}). Ignored during analysis.`
      );
    }

    await emitter.saveCheckpoint({ step: "audited", issuesCount: auditResult.issues.length });
    await emitter.emit(
      "tool_result",
      `Completed deterministic checks: ${auditResult.issues.length} issue(s) found.`
    );

    // Optional LLM executive summary (never invents issues or scores)
    let executiveSummary = `Deterministic audit completed for ${auditResult.finalUrl}. Found ${auditResult.issues.length} issue(s) across crawlability, on-page SEO, headings, images, and links.`;

    try {
      const llm = getLlmAdapter();
      await assertQuotaAvailable(ctx.supabase, agencyId, llm.provider);
      await emitter.emit("tool_progress", "Writing concise audit summary...");

      const { data: brandProfile } = await ctx.supabase
        .from("brand_profiles")
        .select("*")
        .eq("workspace_id", workspaceId)
        .maybeSingle();

      const systemPrompt = buildCopilotSystemPrompt({
        agencyName: ctx.agency.name,
        clientName: ctx.activeWorkspace.name,
        brandProfile,
        agencyBannedPhrases: ctx.agency.banned_phrases,
        workspaceBannedPhrasesOverride:
          ctx.activeWorkspace.banned_phrases_override,
      });

      const completion = await llm.complete({
        maxTokens: 500,
        temperature: 0.2,
        messages: [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: `Summarize these deterministic URL audit results in 3-4 crisp sentences for a client report. Do NOT invent a score or add issues not listed here:\n${JSON.stringify(
              {
                url: auditResult.finalUrl,
                title: auditResult.metrics?.title,
                h1Count: auditResult.metrics?.h1Count,
                wordCount: auditResult.metrics?.visibleWordCount,
                topIssues: auditResult.issues.slice(0, 6).map((i) => ({
                  severity: i.severity,
                  title: i.title,
                  found: i.found,
                })),
                unchecked: auditResult.unchecked,
              }
            )}`,
          },
        ],
      });

      if (completion.content.trim()) {
        executiveSummary = completion.content.trim();
      }
      await recordQuotaUsage(
        ctx.supabase,
        agencyId,
        llm.provider,
        completion.tokensUsed
      );
    } catch (llmErr) {
      await emitter.emit(
        "warning",
        `AI summary skipped (${
          llmErr instanceof Error ? llmErr.message : "LLM unavailable"
        }). Deterministic findings are complete.`
      );
    }

    const contentJson = {
      kind: "url_audit",
      clientName: ctx.activeWorkspace.name,
      generatedAt: new Date().toISOString(),
      summary: executiveSummary,
      audit: auditResult,
    };

    const { data: output, error: outErr } = await ctx.supabase
      .from("outputs")
      .insert({
        agency_id: agencyId,
        workspace_id: workspaceId,
        run_id: runId,
        type: "url_audit",
        title: `URL Audit: ${auditResult.finalUrl}`,
        status: "draft",
        created_by: ctx.user.id,
      })
      .select("id")
      .single();

    if (!outErr && output) {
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

      await emitter.emit("done", "URL audit draft saved.", {
        outputId: output.id,
      });
    } else {
      await emitter.emit("done", "URL audit completed.");
    }

    await ctx.supabase
      .from("runs")
      .update({
        status: "completed",
        completed_at: new Date().toISOString(),
      })
      .eq("id", runId)
      .eq("workspace_id", workspaceId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unexpected error during audit.";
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
