import { NextResponse } from "next/server";
import { z } from "zod";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { checkRateLimit } from "@/lib/security/rate-limit";

const acceptInviteSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
  fullName: z.string().min(1).max(100),
});

export async function POST(request: Request) {
  const ip = request.headers.get("x-forwarded-for") ?? "local";
  const rl = checkRateLimit(`accept-invite:${ip}`, 10, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many attempts. Please wait a minute." },
      { status: 429 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = acceptInviteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input. Password must be at least 8 characters." },
      { status: 400 }
    );
  }

  const email = parsed.data.email.trim().toLowerCase();
  const admin = createSupabaseAdminClient();

  const { data: invite, error: inviteError } = await admin
    .from("invites")
    .select("id, agency_id, role, workspace_ids, accepted_at")
    .eq("email", email)
    .is("accepted_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (inviteError || !invite) {
    return NextResponse.json(
      {
        error:
          "Sign-up is invite-only. No pending invitation was found for this email.",
      },
      { status: 403 }
    );
  }

  const { data: authData, error: createError } =
    await admin.auth.admin.createUser({
      email,
      password: parsed.data.password,
      email_confirm: true,
      user_metadata: { full_name: parsed.data.fullName.trim() },
    });

  if (createError || !authData.user) {
    return NextResponse.json(
      { error: createError?.message ?? "Could not create user account." },
      { status: 400 }
    );
  }

  const userId = authData.user.id;

  await admin.from("users").upsert({
    id: userId,
    email,
    full_name: parsed.data.fullName.trim(),
  });

  const { error: memError } = await admin.from("memberships").insert({
    agency_id: invite.agency_id,
    user_id: userId,
    role: invite.role,
    workspace_ids: invite.workspace_ids ?? [],
  });

  if (memError) {
    return NextResponse.json(
      { error: "Failed to attach agency membership." },
      { status: 500 }
    );
  }

  await admin
    .from("invites")
    .update({ accepted_at: new Date().toISOString() })
    .eq("id", invite.id);

  return NextResponse.json({ ok: true, email });
}
