"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";

interface HealthResponse {
  status: string;
  envConfigured: boolean;
  dbStatus: "ok" | "paused_or_unreachable" | "unconfigured";
}

export function WakeupBanner() {
  const [state, setState] = useState<
    "checking" | "waking" | "ok" | "db_paused" | "unconfigured"
  >("checking");

  useEffect(() => {
    let cancelled = false;
    const slowTimer = setTimeout(() => {
      if (!cancelled) setState("waking");
    }, 1500);

    fetch("/api/health", { cache: "no-store" })
      .then((res) => res.json() as Promise<HealthResponse>)
      .then((data) => {
        if (cancelled) return;
        clearTimeout(slowTimer);
        if (!data.envConfigured) {
          setState("unconfigured");
        } else if (data.dbStatus === "paused_or_unreachable") {
          setState("db_paused");
        } else {
          setState("ok");
        }
      })
      .catch(() => {
        if (!cancelled) {
          clearTimeout(slowTimer);
          setState("waking");
        }
      });

    return () => {
      cancelled = true;
      clearTimeout(slowTimer);
    };
  }, []);

  if (state === "ok" || state === "checking") return null;

  if (state === "waking") {
    return (
      <div className="bg-amber-50 border-b border-amber-200 px-4 py-2 text-sm text-amber-900 flex items-center justify-center gap-2">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>
          Waking up server (Render free instances sleep after 15 minutes idle and take ~1 minute to wake)...
        </span>
      </div>
    );
  }

  if (state === "db_paused") {
    return (
      <div className="bg-red-50 border-b border-red-200 px-4 py-2 text-sm text-red-900 flex items-center justify-center gap-2">
        <AlertTriangle className="h-4 w-4 shrink-0" />
        <span>
          Supabase database is paused or unreachable. Free Supabase projects pause after 7 days of inactivity — open your Supabase Dashboard and click <strong>Restore project</strong>.
        </span>
      </div>
    );
  }

  return (
    <div className="bg-slate-100 border-b border-slate-200 px-4 py-2 text-sm text-slate-800 flex items-center justify-center gap-2">
      <AlertTriangle className="h-4 w-4 shrink-0" />
      <span>
        Environment variables are not configured yet. Copy <code>.env.example</code> to <code>.env.local</code> and add your Supabase credentials.
      </span>
    </div>
  );
}
