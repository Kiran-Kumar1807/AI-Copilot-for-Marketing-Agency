import { NextResponse } from "next/server";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";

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
    const { error } = await ctx.supabase
      .from("runs")
      .update({
        status: "cancelled",
        completed_at: new Date().toISOString(),
      })
      .eq("id", id)
      .eq("workspace_id", ctx.activeWorkspace.id)
      .in("status", ["queued", "running"]);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
