import { NextResponse } from "next/server";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";
import { executeUrlAuditRun } from "@/lib/workflows/url-audit-runner";
import { executeCompetitorGapRun } from "@/lib/workflows/competitor-gap";
import { executeContentBriefRun } from "@/lib/workflows/content-brief";
import { executeOnBrandCopyRun } from "@/lib/workflows/on-brand-copy";
import { executeCampaignMultiplierRun } from "@/lib/workflows/campaign-multiplier";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await getAuthenticatedContext();
    if (!ctx.activeWorkspace) {
      return NextResponse.json({ error: "No active workspace." }, { status: 400 });
    }

    const { id } = await params;
    const { data: run, error } = await ctx.supabase
      .from("runs")
      .select("id, type, input_json")
      .eq("id", id)
      .eq("workspace_id", ctx.activeWorkspace.id)
      .maybeSingle();

    if (error || !run) {
      return NextResponse.json({ error: "Run not found." }, { status: 404 });
    }

    await ctx.supabase
      .from("runs")
      .update({
        status: "queued",
        error_message: null,
        completed_at: null,
      })
      .eq("id", id)
      .eq("workspace_id", ctx.activeWorkspace.id);

    if (run.type === "url_audit" && typeof run.input_json?.url === "string") {
      void executeUrlAuditRun(ctx, id, run.input_json.url);
    } else if (run.type === "competitor_gap" && typeof run.input_json?.keyword === "string") {
      void executeCompetitorGapRun(ctx, id, run.input_json);
    } else if (run.type === "content_brief" && typeof run.input_json?.gapOutputId === "string") {
      void executeContentBriefRun(ctx, id, run.input_json.gapOutputId);
    } else if (run.type === "on_brand_copy" && run.input_json?.channel) {
      void executeOnBrandCopyRun(ctx, id, run.input_json);
    } else if (run.type === "campaign_multiplier") {
      void executeCampaignMultiplierRun(ctx, id, run.input_json ?? {});
    }

    return NextResponse.json({ ok: true, runId: id });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
