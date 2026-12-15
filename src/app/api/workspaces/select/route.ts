import { NextResponse } from "next/server";
import { z } from "zod";
import {
  ACTIVE_WORKSPACE_COOKIE,
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";

const selectSchema = z.object({
  workspaceId: z.string().uuid(),
});

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const parsed = selectSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Valid workspaceId UUID is required." },
      { status: 400 }
    );
  }

  try {
    const ctx = await getAuthenticatedContext(parsed.data.workspaceId);
    if (!ctx.activeWorkspace) {
      return NextResponse.json(
        { error: "Workspace not found or not accessible." },
        { status: 403 }
      );
    }

    const response = NextResponse.json({
      activeWorkspace: ctx.activeWorkspace,
    });

    response.cookies.set(ACTIVE_WORKSPACE_COOKIE, ctx.activeWorkspace.id, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });

    return response;
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
