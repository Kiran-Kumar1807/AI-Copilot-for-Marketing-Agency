import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";
import { searchClientKnowledge } from "@/lib/tools/search-client-knowledge";

const searchSchema = z.object({
  query: z.string().min(1).max(500),
  limit: z.number().int().min(1).max(20).optional(),
});

export async function POST(request: Request) {
  try {
    const ctx = await getAuthenticatedContext();
    const body = await request.json().catch(() => null);
    const parsed = searchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Query string is required." },
        { status: 400 }
      );
    }

    const result = await searchClientKnowledge(ctx, parsed.data);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const msg = err instanceof Error ? err.message : "Search failed";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
