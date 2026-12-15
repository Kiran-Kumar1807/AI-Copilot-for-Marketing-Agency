import { NextResponse } from "next/server";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const ctx = await getAuthenticatedContext(id);

    if (ctx.membership.role !== "admin") {
      return NextResponse.json(
        { error: "Only agency admins can delete a client workspace." },
        { status: 403 }
      );
    }

    // Remove any stored files for this workspace first
    const { data: docs } = await ctx.supabase
      .from("documents")
      .select("storage_path")
      .eq("workspace_id", id)
      .not("storage_path", "is", null);

    const paths = (docs ?? [])
      .map((d: { storage_path: string | null }) => d.storage_path)
      .filter((p): p is string => Boolean(p));

    if (paths.length > 0) {
      await ctx.supabase.storage
        .from("client-documents")
        .remove(paths)
        .catch(() => null);
    }

    // Deleting the workspace cascades to documents, document_chunks, brand_profiles,
    // conversations, messages, runs, run_events, sources, outputs, output_versions,
    // approvals, and search_cache.
    const { error } = await ctx.supabase
      .from("workspaces")
      .delete()
      .eq("id", id)
      .eq("agency_id", ctx.agency.id);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ ok: true, deletedWorkspaceId: id });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
