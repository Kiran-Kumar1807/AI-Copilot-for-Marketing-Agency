import { NextResponse } from "next/server";
import { z } from "zod";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { DEFAULT_BANNED_PHRASES } from "@/config/banned-phrases";

const bootstrapSchema = z.object({
  agencyName: z.string().min(2).max(120),
  email: z.string().email(),
  password: z.string().min(8).max(128),
  fullName: z.string().min(1).max(100),
});

/**
 * One-time bootstrap for the very first agency & admin account.
 * Disabled automatically once any agency exists.
 */
export async function POST(request: Request) {
  const admin = createSupabaseAdminClient();

  const { count, error: countError } = await admin
    .from("agencies")
    .select("id", { count: "exact", head: true });

  if (countError) {
    return NextResponse.json(
      {
        error: `Database schema not initialized (${countError.message}). Run supabase/migrations/0001_initial_schema.sql in Supabase SQL Editor first.`,
      },
      { status: 500 }
    );
  }

  if ((count ?? 0) > 0) {
    return NextResponse.json(
      { error: "Agency already initialized. Sign-up is invite-only." },
      { status: 403 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = bootstrapSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid bootstrap input." },
      { status: 400 }
    );
  }

  const email = parsed.data.email.trim().toLowerCase();

  let userId: string | null = null;
  const { data: authData, error: authError } =
    await admin.auth.admin.createUser({
      email,
      password: parsed.data.password,
      email_confirm: true,
      user_metadata: { full_name: parsed.data.fullName.trim() },
    });

  if (authData?.user) {
    userId = authData.user.id;
  } else if (authError?.message?.toLowerCase().includes("already")) {
    const { data: listed } = await admin.auth.admin.listUsers({
      page: 1,
      perPage: 100,
    });
    const existing = listed?.users?.find(
      (u) => u.email?.toLowerCase() === email
    );
    if (existing) {
      await admin.auth.admin.updateUserById(existing.id, {
        password: parsed.data.password,
        email_confirm: true,
      });
      userId = existing.id;
    }
  }

  if (!userId) {
    return NextResponse.json(
      { error: authError?.message ?? "Failed to create admin user." },
      { status: 400 }
    );
  }

  const { data: agency, error: agencyError } = await admin
    .from("agencies")
    .insert({
      name: parsed.data.agencyName.trim(),
      banned_phrases: [...DEFAULT_BANNED_PHRASES],
    })
    .select("id, name")
    .single();

  if (agencyError || !agency) {
    return NextResponse.json(
      { error: agencyError?.message ?? "Failed to create agency." },
      { status: 500 }
    );
  }

  await admin.from("users").upsert({
    id: userId,
    email,
    full_name: parsed.data.fullName.trim(),
  });

  await admin.from("memberships").insert({
    agency_id: agency.id,
    user_id: userId,
    role: "admin",
    workspace_ids: [],
  });

  return NextResponse.json({ ok: true, agencyId: agency.id });
}
