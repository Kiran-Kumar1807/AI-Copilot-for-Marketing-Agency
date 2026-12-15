"use client";

import { useEffect, useRef, useState } from "react";
import { AlertCircle, Globe, Loader2, RotateCcw, XCircle } from "lucide-react";

interface RunEvent {
  seq: number;
  event_type: string;
  message: string;
  payload_json?: { outputId?: string };
}

interface AuditIssue {
  id: string;
  severity: "critical" | "high" | "medium" | "low";
  category: string;
  title: string;
  found: string;
  whyItMatters: string;
  fix: string;
}

interface UncheckedItem {
  item: string;
  reason: string;
}

interface AuditOutputPayload {
  clientName: string;
  generatedAt: string;
  summary: string;
  audit: {
    finalUrl: string;
    fetchedAt: string;
    status: number;
    promptInjectionSignals: string[];
    issues: AuditIssue[];
    unchecked: UncheckedItem[];
  };
}

const SEVERITY_STYLE: Record<string, string> = {
  critical: "bg-red-100 text-red-800 border-red-200",
  high: "bg-orange-100 text-orange-800 border-orange-200",
  medium: "bg-amber-100 text-amber-800 border-amber-200",
  low: "bg-slate-100 text-slate-700 border-slate-200",
};

export function UrlAuditPanel({ workspaceName }: { workspaceName: string }) {
  const [url, setUrl] = useState("");
  const [runId, setRunId] = useState<string | null>(null);
  const [runStatus, setRunStatus] = useState<string | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [output, setOutput] = useState<AuditOutputPayload | null>(null);
  const [outputStatus, setOutputStatus] = useState<string>("draft");
  const esRef = useRef<EventSource | null>(null);

  useEffect(() => {
    return () => {
      esRef.current?.close();
    };
  }, []);

  function subscribeToRun(id: string) {
    esRef.current?.close();
    const es = new EventSource(`/api/runs/${id}/events`);
    esRef.current = es;

    es.addEventListener("progress", (ev) => {
      const parsed = JSON.parse((ev as MessageEvent).data) as RunEvent;
      setEvents((prev) => [...prev, parsed]);
      if (parsed.payload_json?.outputId) {
        fetch(`/api/outputs/${parsed.payload_json.outputId}`)
          .then((r) => r.json())
          .then((d) => {
            if (d.version?.content_json) {
              setOutput(d.version.content_json as AuditOutputPayload);
              setOutputStatus(d.output?.status ?? "draft");
            }
          })
          .catch(() => null);
      }
    });

    es.addEventListener("status", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        status: string;
        error?: string | null;
      };
      setRunStatus(data.status);
      if (data.error) setError(data.error);
      es.close();
    });

    es.onerror = () => {
      es.close();
    };
  }

  async function handleStartAudit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setEvents([]);
    setOutput(null);
    setRunStatus("queued");

    const res = await fetch("/api/runs/url-audit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? "Failed to start URL audit.");
      setRunStatus("failed");
      return;
    }

    setRunId(data.runId);
    setRunStatus("running");
    subscribeToRun(data.runId);
  }

  async function handleCancel() {
    if (!runId) return;
    await fetch(`/api/runs/${runId}/cancel`, { method: "POST" });
    setRunStatus("cancelled");
    esRef.current?.close();
  }

  async function handleRetry() {
    if (!runId) return;
    setError(null);
    setEvents([]);
    setOutput(null);
    setRunStatus("running");
    const res = await fetch(`/api/runs/${runId}/retry`, { method: "POST" });
    if (res.ok) {
      subscribeToRun(runId);
    }
  }

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
      <div>
        <h2 className="font-semibold text-slate-900 flex items-center gap-2">
          <Globe className="h-4 w-4" />
          Audit a URL — {workspaceName}
        </h2>
        <p className="text-xs text-slate-500">
          Runs deterministic on-page SEO checks with SSRF protection, robots.txt compliance, and live progress.
        </p>
      </div>

      <form onSubmit={handleStartAudit} className="flex flex-wrap gap-2">
        <input
          type="url"
          required
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://example.com/pricing"
          className="flex-1 min-w-[240px] px-3 py-2 border border-slate-300 rounded-lg text-sm"
        />
        <button
          type="submit"
          disabled={runStatus === "running" || runStatus === "queued"}
          className="px-4 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-sm font-medium rounded-lg"
        >
          Audit a URL
        </button>
      </form>

      {/* Live Progress */}
      {runId && (
        <div className="border border-slate-200 rounded-lg p-3 bg-slate-50 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-700 flex items-center gap-1.5">
              {runStatus === "running" && (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-600" />
              )}
              Run status: <strong className="uppercase">{runStatus}</strong>
            </span>
            <div className="flex gap-2">
              {runStatus === "running" && (
                <button
                  type="button"
                  onClick={handleCancel}
                  className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded text-slate-700 hover:bg-white"
                >
                  <XCircle className="h-3.5 w-3.5" />
                  Cancel
                </button>
              )}
              {(runStatus === "failed" || runStatus === "cancelled") && (
                <button
                  type="button"
                  onClick={handleRetry}
                  className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded text-slate-700 hover:bg-white"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Retry
                </button>
              )}
            </div>
          </div>

          <ul className="space-y-1 text-xs text-slate-600">
            {events.map((ev) => (
              <li key={ev.seq} className="flex items-start gap-2">
                <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-500">
                  {ev.event_type}
                </span>
                <span>{ev.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Audit Output */}
      {output && (
        <div className="border border-slate-200 rounded-xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <p className="text-xs text-slate-500">
                Client: <strong>{output.clientName}</strong> · Source:{" "}
                <span className="underline">{output.audit.finalUrl}</span> · Fetched{" "}
                {new Date(output.audit.fetchedAt).toLocaleString()}
              </p>
              <h3 className="font-semibold text-slate-900 mt-0.5">
                URL Audit Report
              </h3>
            </div>
            <span className="text-xs uppercase px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 font-medium">
              {outputStatus}
            </span>
          </div>

          <div className="text-sm text-slate-700 whitespace-pre-wrap">
            {output.summary}
          </div>

          <div className="space-y-2">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Issues Ordered by Severity ({output.audit.issues.length})
            </h4>
            {output.audit.issues.length === 0 ? (
              <p className="text-xs text-emerald-700">No issues detected in checked items.</p>
            ) : (
              <div className="space-y-2">
                {output.audit.issues.map((issue) => (
                  <div
                    key={issue.id}
                    className="p-3 rounded-lg border border-slate-200 space-y-1.5 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`uppercase text-[10px] font-semibold px-2 py-0.5 rounded border ${
                          SEVERITY_STYLE[issue.severity] ?? SEVERITY_STYLE.low
                        }`}
                      >
                        {issue.severity}
                      </span>
                      <span className="font-semibold text-slate-900">
                        {issue.title}
                      </span>
                    </div>
                    <p className="text-slate-600">
                      <strong>Found:</strong> <code>{issue.found}</code>
                    </p>
                    <p className="text-slate-600">
                      <strong>Why it matters:</strong> {issue.whyItMatters}
                    </p>
                    <p className="text-slate-800 bg-slate-50 p-2 rounded border border-slate-100">
                      <strong>Fix:</strong> <code>{issue.fix}</code>
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {output.audit.unchecked.length > 0 && (
            <div className="space-y-1.5 pt-2 border-t border-slate-100">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                What Could Not Be Checked &amp; Why
              </h4>
              <ul className="list-disc pl-5 text-xs text-slate-600 space-y-1">
                {output.audit.unchecked.map((u, idx) => (
                  <li key={idx}>
                    <strong>{u.item}:</strong> {u.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
