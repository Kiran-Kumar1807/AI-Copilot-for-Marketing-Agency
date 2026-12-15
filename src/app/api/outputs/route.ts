import { NextResponse } from "next/server";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";

export async function GET(request: Request) {
  try {
    const ctx = await getAuthenticatedContext();
    if (!ctx.activeWorkspace) {
      return NextResponse.json({ outputs: [] });
    }

    const url = new URL(request.url);
    const typeFilter = url.searchParams.get("type");

    let query = ctx.supabase
      .from("outputs")
      .select("id, type, title, status, current_version_id, created_at, updated_at")
      .eq("workspace_id", ctx.activeWorkspace.id)
      .order("created_at", { ascending: false })
      .limit(50);

    if (typeFilter) {
      query = query.eq("type", typeFilter);
    }

    const { data, error } = await query;
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ outputs: data ?? [] });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
