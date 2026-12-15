import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";
import { executeUrlAuditRun } from "@/lib/workflows/url-audit-runner";
import { checkRateLimit } from "@/lib/security/rate-limit";

const auditRequestSchema = z.object({
  url: z.string().url(),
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

    const rl = checkRateLimit(`url-audit:${ctx.user.id}`, 10, 60_000);
    if (!rl.allowed) {
      return NextResponse.json({ error: "Rate limit exceeded." }, { status: 429 });
    }

    const body = await request.json().catch(() => null);
    const parsed = auditRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Please enter a valid http/https URL." },
        { status: 400 }
      );
    }

    const { data: run, error } = await ctx.supabase
      .from("runs")
      .insert({
        agency_id: ctx.agency.id,
        workspace_id: ctx.activeWorkspace.id,
        user_id: ctx.user.id,
        type: "url_audit",
        status: "queued",
        input_json: { url: parsed.data.url },
      })
      .select("id")
      .single();

    if (error || !run) {
      return NextResponse.json(
        { error: error?.message ?? "Failed to queue audit run." },
        { status: 400 }
      );
    }

    // Start background execution inside the web service
    void executeUrlAuditRun(ctx, run.id, parsed.data.url);

    return NextResponse.json({ runId: run.id }, { status: 202 });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
