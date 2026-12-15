import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";
import { executeOnBrandCopyRun } from "@/lib/workflows/on-brand-copy";
import { checkRateLimit } from "@/lib/security/rate-limit";

const copySchema = z.object({
  channel: z.enum([
    "google_rsa",
    "meta_ad",
    "linkedin_post",
    "email",
    "landing_section",
  ]),
  goal: z.string().min(2).max(300),
  audience: z.string().min(2).max(300),
  offer: z.string().min(2).max(500),
  framework: z.enum(["PAS", "AIDA", "BAB", "FAB"]).default("PAS"),
});

export async function POST(request: Request) {
  try {
    const ctx = await getAuthenticatedContext();
    if (!ctx.activeWorkspace) {
      return NextResponse.json(
        { error: "Select a client workspace first." },
        { status: 400 }
      );
    }

    const rl = checkRateLimit(`copy:${ctx.user.id}`, 15, 60_000);
    if (!rl.allowed) {
      return NextResponse.json({ error: "Rate limit exceeded." }, { status: 429 });
    }

    const body = await request.json().catch(() => null);
    const parsed = copySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Channel, goal, audience, and offer are required." },
        { status: 400 }
      );
    }

    const { data: run, error } = await ctx.supabase
      .from("runs")
      .insert({
        agency_id: ctx.agency.id,
        workspace_id: ctx.activeWorkspace.id,
        user_id: ctx.user.id,
        type: "on_brand_copy",
        status: "queued",
        input_json: parsed.data,
      })
      .select("id")
      .single();

    if (error || !run) {
      return NextResponse.json(
        { error: error?.message ?? "Failed to queue copy run." },
        { status: 400 }
      );
    }

    void executeOnBrandCopyRun(ctx, run.id, parsed.data);

    return NextResponse.json({ runId: run.id }, { status: 202 });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
