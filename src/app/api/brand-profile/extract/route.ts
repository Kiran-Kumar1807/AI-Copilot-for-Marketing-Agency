import { NextResponse } from "next/server";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";
import { extractBrandProfileDraft } from "@/lib/workflows/brand-profile";
import { QuotaExhaustedError } from "@/lib/quota/tracker";
import { LlmUnavailableError } from "@/lib/adapters/llm";

export async function POST() {
  try {
    const ctx = await getAuthenticatedContext();
    const profile = await extractBrandProfileDraft(ctx);
    return NextResponse.json({ brandProfile: profile });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof QuotaExhaustedError || err instanceof LlmUnavailableError) {
      return NextResponse.json({ error: err.message }, { status: 503 });
    }
    const msg = err instanceof Error ? err.message : "Extraction failed";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
