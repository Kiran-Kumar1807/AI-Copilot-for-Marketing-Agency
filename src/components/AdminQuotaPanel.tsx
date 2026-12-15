"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Gauge } from "lucide-react";

interface QuotaItem {
  provider: string;
  metric: string;
  periodKey: string;
  used: number;
  limit: number;
  percentUsed: number;
  warning: boolean;
  exhausted: boolean;
}

export function AdminQuotaPanel() {
  const [quotas, setQuotas] = useState<QuotaItem[]>([]);

  useEffect(() => {
    fetch("/api/admin/quota", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => setQuotas(d.quotas ?? []))
      .catch(() => null);
  }, []);

  if (quotas.length === 0) return null;

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
      <h2 className="font-semibold text-slate-900 flex items-center gap-2 text-sm">
        <Gauge className="h-4 w-4" />
        Free-Tier Quota &amp; Usage (warns at 80%)
      </h2>

      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {quotas.map((q) => (
          <div
            key={`${q.provider}-${q.periodKey}`}
            className={`p-3 rounded-lg border text-xs space-y-1 ${
              q.exhausted
                ? "bg-red-50 border-red-200 text-red-900"
                : q.warning
                ? "bg-amber-50 border-amber-200 text-amber-900"
                : "bg-slate-50 border-slate-200 text-slate-800"
            }`}
          >
            <div className="flex items-center justify-between font-semibold uppercase">
              <span>{q.provider}</span>
              <span>{q.percentUsed}%</span>
            </div>
            <div>
              {q.used.toLocaleString()} / {q.limit.toLocaleString()} {q.metric} (
              {q.periodKey})
            </div>
            {(q.warning || q.exhausted) && (
              <div className="flex items-center gap-1 font-medium">
                <AlertTriangle className="h-3.5 w-3.5" />
                {q.exhausted ? "Quota exhausted" : "Approaching 80% limit"}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
