import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";

const approveSchema = z.object({
  decision: z.enum(["approved", "changes_requested"]),
  notes: z.string().max(1000).optional(),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await getAuthenticatedContext();
    if (!ctx.activeWorkspace) {
      return NextResponse.json({ error: "No active workspace." }, { status: 400 });
    }

    const { id } = await params;
    const workspaceId = ctx.activeWorkspace.id;

    const body = await request.json().catch(() => null);
    const parsed = approveSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid approval decision." }, { status: 400 });
    }

    const { data: output } = await ctx.supabase
      .from("outputs")
      .select("id, current_version_id")
      .eq("id", id)
      .eq("workspace_id", workspaceId)
      .maybeSingle();

    if (!output || !output.current_version_id) {
      return NextResponse.json({ error: "Output not found." }, { status: 404 });
    }

    const { error: appErr } = await ctx.supabase.from("approvals").insert({
      agency_id: ctx.agency.id,
      workspace_id: workspaceId,
      output_id: output.id,
      version_id: output.current_version_id,
      decision: parsed.data.decision,
      notes: parsed.data.notes?.trim() || null,
      decided_by: ctx.user.id,
    });

    if (appErr) {
      return NextResponse.json({ error: appErr.message }, { status: 400 });
    }

    await ctx.supabase
      .from("outputs")
      .update({
        status: parsed.data.decision,
        updated_at: new Date().toISOString(),
      })
      .eq("id", output.id)
      .eq("workspace_id", workspaceId);

    return NextResponse.json({ ok: true, status: parsed.data.decision });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
