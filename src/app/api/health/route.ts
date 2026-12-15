import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const dynamic = "force-dynamic";

export async function GET() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  const envConfigured = Boolean(
    url &&
      anonKey &&
      !url.includes("your-project-ref") &&
      !anonKey.includes("your-supabase-anon-key")
  );

  let dbStatus: "ok" | "paused_or_unreachable" | "unconfigured" = "unconfigured";

  if (envConfigured && url && anonKey) {
    try {
      const client = createClient(
        new URL(url).origin,
        serviceKey || anonKey,
        {
          auth: { persistSession: false, autoRefreshToken: false },
        }
      );
      const { error } = await client
        .from("agencies")
        .select("id", { head: true, count: "exact" });
      if (!error || error.code === "PGRST301" || error.code === "42501") {
        dbStatus = "ok";
      } else {
        dbStatus = "paused_or_unreachable";
      }
    } catch {
      dbStatus = "paused_or_unreachable";
    }
  }

  return NextResponse.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    envConfigured,
    dbStatus,
  });
}
