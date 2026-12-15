import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

const updateMemberSchema = z.object({
  membershipId: z.string().uuid(),
  workspaceIds: z.array(z.string().uuid()),
});

export async function GET() {
  try {
    const ctx = await getAuthenticatedContext();
    if (ctx.membership.role !== "admin") {
      return NextResponse.json({ error: "Admin access required." }, { status: 403 });
    }

    const admin = createSupabaseAdminClient();
    const { data: members, error } = await admin
      .from("memberships")
      .select("id, user_id, role, workspace_ids, users(email, full_name)")
      .eq("agency_id", ctx.agency.id)
      .order("created_at", { ascending: true });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ members: members ?? [] });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const ctx = await getAuthenticatedContext();
    if (ctx.membership.role !== "admin") {
      return NextResponse.json({ error: "Admin access required." }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    const parsed = updateMemberSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid request." }, { status: 400 });
    }

    // Ensure all workspaceIds belong to this agency
    const allowedIds = new Set(ctx.workspaces.map((w) => w.id));
    for (const wid of parsed.data.workspaceIds) {
      if (!allowedIds.has(wid)) {
        return NextResponse.json(
          { error: "Cannot assign a workspace outside this agency." },
          { status: 403 }
        );
      }
    }

    const { data, error } = await ctx.supabase
      .from("memberships")
      .update({ workspace_ids: parsed.data.workspaceIds })
      .eq("id", parsed.data.membershipId)
      .eq("agency_id", ctx.agency.id)
      .select("id, user_id, role, workspace_ids")
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ member: data });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
