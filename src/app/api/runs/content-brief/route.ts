import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";
import { executeContentBriefRun } from "@/lib/workflows/content-brief";

const briefSchema = z.object({
  gapOutputId: z.string().uuid(),
});

export async function POST(request: Request) {
  try {
    const ctx = await getAuthenticatedContext();
    if (!ctx.activeWorkspace) {
      return NextResponse.json(
        { error: "Select a client workspace first." },
        { status: 400 }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = briefSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "A completed competitor gap output ID is required." },
        { status: 400 }
      );
    }

    const { data: run, error } = await ctx.supabase
      .from("runs")
      .insert({
        agency_id: ctx.agency.id,
        workspace_id: ctx.activeWorkspace.id,
        user_id: ctx.user.id,
        type: "content_brief",
        status: "queued",
        input_json: { gapOutputId: parsed.data.gapOutputId },
      })
      .select("id")
      .single();

    if (error || !run) {
      return NextResponse.json(
        { error: error?.message ?? "Failed to queue content brief." },
        { status: 400 }
      );
    }

    void executeContentBriefRun(ctx, run.id, parsed.data.gapOutputId);

    return NextResponse.json({ runId: run.id }, { status: 202 });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
