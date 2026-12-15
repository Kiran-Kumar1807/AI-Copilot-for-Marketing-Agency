import { NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const admin = createSupabaseAdminClient();
    const { count, error } = await admin
      .from("agencies")
      .select("id", { count: "exact", head: true });

    if (error) {
      return NextResponse.json({ initialized: false, schemaReady: false });
    }

    return NextResponse.json({
      initialized: (count ?? 0) > 0,
      schemaReady: true,
    });
  } catch {
    return NextResponse.json({ initialized: false, schemaReady: false });
  }
}
