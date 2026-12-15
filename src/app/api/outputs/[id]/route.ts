import { NextResponse } from "next/server";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await getAuthenticatedContext();
    if (!ctx.activeWorkspace) {
      return NextResponse.json({ error: "No active workspace." }, { status: 400 });
    }

    const { id } = await params;
    const workspaceId = ctx.activeWorkspace.id;

    const { data: output, error } = await ctx.supabase
      .from("outputs")
      .select("id, title, type, status, current_version_id, created_at, updated_at")
      .eq("id", id)
      .eq("workspace_id", workspaceId)
      .maybeSingle();

    if (error || !output) {
      return NextResponse.json({ error: "Output not found." }, { status: 404 });
    }

    const { data: versions } = await ctx.supabase
      .from("output_versions")
      .select("id, version_number, content_json, validation_json, created_at")
      .eq("output_id", output.id)
      .eq("workspace_id", workspaceId)
      .order("version_number", { ascending: false });

    const { data: approvals } = await ctx.supabase
      .from("approvals")
      .select("id, version_id, decision, notes, decided_by, created_at")
      .eq("output_id", output.id)
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: false });

    return NextResponse.json({
      output,
      version: versions?.[0] ?? null,
      versions: versions ?? [],
      approvals: approvals ?? [],
    });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
