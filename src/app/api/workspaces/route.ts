import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";
import { checkRateLimit } from "@/lib/security/rate-limit";

const createWorkspaceSchema = z.object({
  name: z.string().min(2).max(120),
  domain: z.string().max(255).optional().nullable(),
  defaultCountry: z.string().min(2).max(10).default("us"),
  defaultLanguage: z.string().min(2).max(10).default("en"),
});

export async function GET() {
  try {
    const ctx = await getAuthenticatedContext();
    return NextResponse.json({
      agency: ctx.agency,
      role: ctx.membership.role,
      activeWorkspace: ctx.activeWorkspace,
      workspaces: ctx.workspaces,
    });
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
      return NextResponse.json(
        { error: "Only agency admins can create client workspaces." },
        { status: 403 }
      );
    }

    const rl = checkRateLimit(`ws-create:${ctx.user.id}`, 20, 60_000);
    if (!rl.allowed) {
      return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 });
    }

    const body = await request.json().catch(() => null);
    const parsed = createWorkspaceSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid workspace fields." },
        { status: 400 }
      );
    }

    const { data: workspace, error } = await ctx.supabase
      .from("workspaces")
      .insert({
        agency_id: ctx.agency.id,
        name: parsed.data.name.trim(),
        domain: parsed.data.domain?.trim() || null,
        default_country: parsed.data.defaultCountry.toLowerCase(),
        default_language: parsed.data.defaultLanguage.toLowerCase(),
      })
      .select(
        "id, agency_id, name, domain, default_country, default_language, banned_phrases_override"
      )
      .single();

    if (error || !workspace) {
      return NextResponse.json(
        { error: error?.message ?? "Could not create workspace." },
        { status: 400 }
      );
    }

    return NextResponse.json({ workspace }, { status: 201 });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
