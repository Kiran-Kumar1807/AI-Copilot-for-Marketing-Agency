import { NextResponse } from "next/server";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";
import { getQuotaStatus, type QuotaProvider } from "@/lib/quota/tracker";

const ALL_PROVIDERS: QuotaProvider[] = [
  "gemini",
  "groq",
  "cloudflare_ai",
  "duckduckgo",
  "serpapi",
  "serper",
];

export async function GET() {
  try {
    const ctx = await getAuthenticatedContext();
    const statuses = await Promise.all(
      ALL_PROVIDERS.map((p) => getQuotaStatus(ctx.supabase, ctx.agency.id, p))
    );

    return NextResponse.json({
      agencyName: ctx.agency.name,
      role: ctx.membership.role,
      quotas: statuses,
    });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
