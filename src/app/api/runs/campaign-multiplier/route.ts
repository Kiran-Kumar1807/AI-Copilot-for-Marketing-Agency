import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";
import { executeCampaignMultiplierRun } from "@/lib/workflows/campaign-multiplier";
import { checkRateLimit } from "@/lib/security/rate-limit";

const campaignSchema = z.object({
  sourceOutputId: z.string().uuid().optional(),
  sourceText: z.string().max(15000).optional(),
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

    const rl = checkRateLimit(`campaign:${ctx.user.id}`, 10, 60_000);
    if (!rl.allowed) {
      return NextResponse.json({ error: "Rate limit exceeded." }, { status: 429 });
    }

    const body = await request.json().catch(() => null);
    const parsed = campaignSchema.safeParse(body);
    if (!parsed.success || (!parsed.data.sourceOutputId && !parsed.data.sourceText?.trim())) {
      return NextResponse.json(
        { error: "Select a brief/asset or paste source text." },
        { status: 400 }
      );
    }

    const { data: run, error } = await ctx.supabase
      .from("runs")
      .insert({
        agency_id: ctx.agency.id,
        workspace_id: ctx.activeWorkspace.id,
        user_id: ctx.user.id,
        type: "campaign_multiplier",
        status: "queued",
        input_json: parsed.data,
      })
      .select("id")
      .single();

    if (error || !run) {
      return NextResponse.json(
        { error: error?.message ?? "Failed to queue campaign multiplier." },
        { status: 400 }
      );
    }

    void executeCampaignMultiplierRun(ctx, run.id, parsed.data);

    return NextResponse.json({ runId: run.id }, { status: 202 });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
