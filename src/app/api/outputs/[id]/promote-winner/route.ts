import { NextResponse } from "next/server";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";
import { chunkText } from "@/lib/documents/chunker";
import { toPlainTextExport } from "@/lib/exports/formatters";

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
    const workspaceId = ctx.activeWorkspace.id;

    const { data: output } = await ctx.supabase
      .from("outputs")
      .select("id, title, status, current_version_id, created_at")
      .eq("id", id)
      .eq("workspace_id", workspaceId)
      .maybeSingle();

    if (!output) {
      return NextResponse.json({ error: "Output not found." }, { status: 404 });
    }

    // Strict rule: Only human-approved work can be added to a client's past winners
    if (output.status !== "approved") {
      return NextResponse.json(
        {
          error:
            "Only human-approved outputs can be added to a client's past winners.",
        },
        { status: 400 }
      );
    }

    const { data: version } = await ctx.supabase
      .from("output_versions")
      .select("content_json")
      .eq("id", output.current_version_id)
      .eq("workspace_id", workspaceId)
      .single();

    const plainText = toPlainTextExport({
      clientName: ctx.activeWorkspace.name,
      title: output.title,
      status: output.status,
      date: new Date(output.created_at).toLocaleDateString(),
      content: (version?.content_json as Record<string, unknown>) ?? {},
    });

    const { data: doc, error: docErr } = await ctx.supabase
      .from("documents")
      .insert({
        agency_id: ctx.agency.id,
        workspace_id: workspaceId,
        title: `Winner: ${output.title}`,
        file_type: "winner",
        raw_text: plainText,
        status: "ready",
        is_past_winner: true,
        created_by: ctx.user.id,
      })
      .select("id, title")
      .single();

    if (docErr || !doc) {
      return NextResponse.json(
        { error: docErr?.message ?? "Failed to promote winner." },
        { status: 400 }
      );
    }

    const chunks = chunkText(plainText);
    if (chunks.length > 0) {
      await ctx.supabase.from("document_chunks").insert(
        chunks.map((c) => ({
          agency_id: ctx.agency.id,
          workspace_id: workspaceId,
          document_id: doc.id,
          chunk_index: c.index,
          content: c.content,
        }))
      );
    }

    return NextResponse.json({ ok: true, document: doc }, { status: 201 });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
