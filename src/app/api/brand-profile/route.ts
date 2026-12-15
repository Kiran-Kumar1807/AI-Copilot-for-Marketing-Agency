import { NextResponse } from "next/server";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";
import { brandProfileSchema } from "@/lib/workflows/brand-profile";

export async function GET() {
  try {
    const ctx = await getAuthenticatedContext();
    if (!ctx.activeWorkspace) {
      return NextResponse.json({ brandProfile: null });
    }

    const { data, error } = await ctx.supabase
      .from("brand_profiles")
      .select("*")
      .eq("workspace_id", ctx.activeWorkspace.id)
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ brandProfile: data ?? null });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const ctx = await getAuthenticatedContext();
    if (!ctx.activeWorkspace) {
      return NextResponse.json({ error: "No active workspace." }, { status: 400 });
    }

    const body = await request.json().catch(() => null);
    const parsed = brandProfileSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid brand profile fields." },
        { status: 400 }
      );
    }

    const { data, error } = await ctx.supabase
      .from("brand_profiles")
      .upsert(
        {
          agency_id: ctx.agency.id,
          workspace_id: ctx.activeWorkspace.id,
          ...parsed.data,
          confirmed_at: null,
          confirmed_by: null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "workspace_id" }
      )
      .select("*")
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ brandProfile: data });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
