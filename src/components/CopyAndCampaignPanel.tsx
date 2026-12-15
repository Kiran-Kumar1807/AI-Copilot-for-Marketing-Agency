"use client";

import { useEffect, useRef, useState } from "react";
import { Layers, Loader2, Megaphone, Sparkles } from "lucide-react";

interface RunEvent {
  seq: number;
  event_type: string;
  message: string;
  payload_json?: { outputId?: string };
}

export function CopyAndCampaignPanel({ workspaceName }: { workspaceName: string }) {
  const [channel, setChannel] = useState<
    "google_rsa" | "meta_ad" | "linkedin_post" | "email" | "landing_section"
  >("google_rsa");
  const [framework, setFramework] = useState<"PAS" | "AIDA" | "BAB" | "FAB">("PAS");
  const [goal, setGoal] = useState("");
  const [audience, setAudience] = useState("");
  const [offer, setOffer] = useState("");

  const [sourceText, setSourceText] = useState("");
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [runStatus, setRunStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resultJson, setResultJson] = useState<Record<string, unknown> | null>(null);
  const [validationJson, setValidationJson] = useState<Record<string, unknown> | null>(null);
  const esRef = useRef<EventSource | null>(null);

  useEffect(() => {
    return () => esRef.current?.close();
  }, []);

  function subscribeRun(runId: string) {
    esRef.current?.close();
    const es = new EventSource(`/api/runs/${runId}/events`);
    esRef.current = es;

    es.addEventListener("progress", (ev) => {
      const parsed = JSON.parse((ev as MessageEvent).data) as RunEvent;
      setEvents((prev) => [...prev, parsed]);
      if (parsed.payload_json?.outputId) {
        fetch(`/api/outputs/${parsed.payload_json.outputId}`)
          .then((r) => r.json())
          .then((d) => {
            if (d.version?.content_json) {
              setResultJson(d.version.content_json as Record<string, unknown>);
              setValidationJson(d.version.validation_json ?? null);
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
  }

  async function handleCopySubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setEvents([]);
    setResultJson(null);
    setValidationJson(null);
    setRunStatus("running");

    const res = await fetch("/api/runs/on-brand-copy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel, framework, goal, audience, offer }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? "Failed to start copy generation.");
      setRunStatus("failed");
      return;
    }
    subscribeRun(data.runId);
  }

  async function handleMultiplySubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setEvents([]);
    setResultJson(null);
    setValidationJson(null);
    setRunStatus("running");

    const res = await fetch("/api/runs/campaign-multiplier", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sourceText }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? "Failed to multiply campaign.");
      setRunStatus("failed");
      return;
    }
    subscribeRun(data.runId);
  }

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setChannel("google_rsa")}
          className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium hover:bg-slate-50"
        >
          Write ad copy
        </button>
        <button
          type="button"
          onClick={() => setChannel("linkedin_post")}
          className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium hover:bg-slate-50"
        >
          Draft a LinkedIn post
        </button>
      </div>

      <div className="grid md:grid-cols-2 gap-5">
        <form onSubmit={handleCopySubmit} className="space-y-3 border border-slate-200 rounded-lg p-4">
          <h2 className="font-semibold text-slate-900 flex items-center gap-2 text-sm">
            <Megaphone className="h-4 w-4" />
            On-Brand Copy — {workspaceName}
          </h2>
          <div className="grid grid-cols-2 gap-2">
            <select
              value={channel}
              onChange={(e) => setChannel(e.target.value as typeof channel)}
              className="px-2.5 py-1.5 border border-slate-300 rounded-md text-xs bg-white"
            >
              <option value="google_rsa">Google Search Ads (RSA)</option>
              <option value="meta_ad">Meta Ad</option>
              <option value="linkedin_post">LinkedIn Post</option>
              <option value="email">Email</option>
              <option value="landing_section">Landing Page Section</option>
            </select>
            <select
              value={framework}
              onChange={(e) => setFramework(e.target.value as typeof framework)}
              className="px-2.5 py-1.5 border border-slate-300 rounded-md text-xs bg-white"
            >
              <option value="PAS">Problem-Agitate-Solve (PAS)</option>
              <option value="AIDA">AIDA</option>
              <option value="BAB">Before-After-Bridge</option>
              <option value="FAB">Feature-Advantage-Benefit</option>
            </select>
          </div>
          <input
            type="text"
            required
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder="Goal (e.g., Book warehouse automation demos)"
            className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-xs"
          />
          <input
            type="text"
            required
            value={audience}
            onChange={(e) => setAudience(e.target.value)}
            placeholder="Audience (e.g., 3PL Operations Directors)"
            className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-xs"
          />
          <input
            type="text"
            required
            value={offer}
            onChange={(e) => setOffer(e.target.value)}
            placeholder="Offer (e.g., 14-day pilot on your packing line)"
            className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-xs"
          />
          <button
            type="submit"
            disabled={runStatus === "running"}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-medium rounded-md"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Generate validated draft
          </button>
        </form>

        <form onSubmit={handleMultiplySubmit} className="space-y-3 border border-slate-200 rounded-lg p-4">
          <h2 className="font-semibold text-slate-900 flex items-center gap-2 text-sm">
            <Layers className="h-4 w-4" />
            Multiply a Campaign — {workspaceName}
          </h2>
          <p className="text-xs text-slate-500">
            Paste an approved brief or blog post to generate 3 distinct angles across Google Ads, Meta, LinkedIn, Email, and Newsletter.
          </p>
          <textarea
            rows={5}
            required
            value={sourceText}
            onChange={(e) => setSourceText(e.target.value)}
            placeholder="Paste approved brief or article text..."
            className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-xs"
          />
          <button
            type="submit"
            disabled={runStatus === "running"}
            className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-medium rounded-md"
          >
            Multiply a campaign
          </button>
        </form>
      </div>

      {events.length > 0 && (
        <div className="border border-slate-200 rounded-lg p-3 bg-slate-50 space-y-1 text-xs text-slate-600">
          <div className="font-medium text-slate-800 flex items-center gap-1.5">
            {runStatus === "running" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Live Progress ({runStatus})
          </div>
          {events.map((ev) => (
            <div key={ev.seq}>• {ev.message}</div>
          ))}
        </div>
      )}

      {error && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
          {error}
        </div>
      )}

      {validationJson && (
        <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs">
          <strong>Validator:</strong>{" "}
          {String((validationJson as { valid?: boolean }).valid) === "true"
            ? "Passed all hard limits & banned-phrase checks."
            : "Flagged warnings — review before approval."}
        </div>
      )}

      {resultJson && (
        <pre className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs overflow-auto max-h-96">
          {JSON.stringify(resultJson, null, 2)}
        </pre>
      )}
    </section>
  );
}
