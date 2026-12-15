import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";
import { executeCompetitorGapRun } from "@/lib/workflows/competitor-gap";
import { checkRateLimit } from "@/lib/security/rate-limit";

const gapSchema = z.object({
  keyword: z.string().min(2).max(200),
  country: z.string().min(2).max(10).optional(),
  language: z.string().min(2).max(10).optional(),
  device: z.enum(["desktop", "mobile"]).default("desktop"),
  clientPageUrl: z.string().url().optional().or(z.literal("")),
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

    const rl = checkRateLimit(`gap:${ctx.user.id}`, 10, 60_000);
    if (!rl.allowed) {
      return NextResponse.json({ error: "Rate limit exceeded." }, { status: 429 });
    }

    const body = await request.json().catch(() => null);
    const parsed = gapSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Keyword is required (2-200 chars)." },
        { status: 400 }
      );
    }

    const input = {
      keyword: parsed.data.keyword.trim(),
      country: parsed.data.country ?? ctx.activeWorkspace.default_country,
      language: parsed.data.language ?? ctx.activeWorkspace.default_language,
      device: parsed.data.device,
      clientPageUrl: parsed.data.clientPageUrl || undefined,
    };

    const { data: run, error } = await ctx.supabase
      .from("runs")
      .insert({
        agency_id: ctx.agency.id,
        workspace_id: ctx.activeWorkspace.id,
        user_id: ctx.user.id,
        type: "competitor_gap",
        status: "queued",
        input_json: input,
      })
      .select("id")
      .single();

    if (error || !run) {
      return NextResponse.json(
        { error: error?.message ?? "Failed to queue competitor analysis." },
        { status: 400 }
      );
    }

    void executeCompetitorGapRun(ctx, run.id, input);

    return NextResponse.json({ runId: run.id }, { status: 202 });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
