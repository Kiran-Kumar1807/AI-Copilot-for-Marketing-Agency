import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";

const newVersionSchema = z.object({
  contentJson: z.record(z.unknown()),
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
    const parsed = newVersionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Valid contentJson is required." }, { status: 400 });
    }

    const { data: latest } = await ctx.supabase
      .from("output_versions")
      .select("version_number")
      .eq("output_id", id)
      .eq("workspace_id", workspaceId)
      .order("version_number", { ascending: false })
      .limit(1)
      .maybeSingle();

    const nextNumber = (latest?.version_number ?? 0) + 1;

    const { data: version, error } = await ctx.supabase
      .from("output_versions")
      .insert({
        agency_id: ctx.agency.id,
        workspace_id: workspaceId,
        output_id: id,
        version_number: nextNumber,
        content_json: parsed.data.contentJson,
        created_by: ctx.user.id,
      })
      .select("*")
      .single();

    if (error || !version) {
      return NextResponse.json(
        { error: error?.message ?? "Failed to save new version." },
        { status: 400 }
      );
    }

    await ctx.supabase
      .from("outputs")
      .update({
        current_version_id: version.id,
        status: "draft",
        updated_at: new Date().toISOString(),
      })
      .eq("id", id)
      .eq("workspace_id", workspaceId);

    return NextResponse.json({ version }, { status: 201 });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
