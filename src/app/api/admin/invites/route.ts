import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";

const inviteSchema = z.object({
  email: z.string().email(),
  role: z.enum(["admin", "strategist", "copywriter"]),
  workspaceIds: z.array(z.string().uuid()).default([]),
});

export async function GET() {
  try {
    const ctx = await getAuthenticatedContext();
    if (ctx.membership.role !== "admin") {
      return NextResponse.json({ error: "Admin access required." }, { status: 403 });
    }

    const { data, error } = await ctx.supabase
      .from("invites")
      .select("id, email, role, workspace_ids, accepted_at, created_at")
      .eq("agency_id", ctx.agency.id)
      .order("created_at", { ascending: false });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ invites: data ?? [] });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await getAuthenticatedContext();
    if (ctx.membership.role !== "admin") {
      return NextResponse.json({ error: "Admin access required." }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    const parsed = inviteSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid invite fields." }, { status: 400 });
    }

    // Verify all assigned workspaceIds belong to this agency
    const allowedIds = new Set(ctx.workspaces.map((w) => w.id));
    for (const wid of parsed.data.workspaceIds) {
      if (!allowedIds.has(wid)) {
        return NextResponse.json(
          { error: "Cannot assign a workspace outside this agency." },
          { status: 403 }
        );
      }
    }

    const { data: invite, error } = await ctx.supabase
      .from("invites")
      .upsert(
        {
          agency_id: ctx.agency.id,
          email: parsed.data.email.trim().toLowerCase(),
          role: parsed.data.role,
          workspace_ids: parsed.data.workspaceIds,
          invited_by: ctx.user.id,
          accepted_at: null,
        },
        { onConflict: "agency_id,email" }
      )
      .select("id, email, role, workspace_ids, accepted_at, created_at")
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ invite }, { status: 201 });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
