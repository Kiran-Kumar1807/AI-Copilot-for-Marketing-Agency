"use client";

import { useEffect, useRef, useState } from "react";
import { FileSpreadsheet, Loader2, SearchCheck } from "lucide-react";

interface OutputSummary {
  id: string;
  title: string;
  type: string;
  status: string;
  created_at: string;
}

interface RunEvent {
  seq: number;
  event_type: string;
  message: string;
  payload_json?: { outputId?: string };
}

export function CompetitorAndBriefPanel({
  workspaceName,
  defaultCountry,
  defaultLanguage,
}: {
  workspaceName: string;
  defaultCountry: string;
  defaultLanguage: string;
}) {
  const [keyword, setKeyword] = useState("");
  const [country, setCountry] = useState(defaultCountry);
  const [language, setLanguage] = useState(defaultLanguage);
  const [clientPageUrl, setClientPageUrl] = useState("");

  const [events, setEvents] = useState<RunEvent[]>([]);
  const [runStatus, setRunStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [gapOutputs, setGapOutputs] = useState<OutputSummary[]>([]);
  const [selectedGapId, setSelectedGapId] = useState("");
  const [activeOutput, setActiveOutput] = useState<Record<string, unknown> | null>(null);
  const esRef = useRef<EventSource | null>(null);

  async function loadGapOutputs() {
    const res = await fetch("/api/outputs?type=competitor_gap", { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      setGapOutputs(data.outputs ?? []);
      if (data.outputs?.[0]?.id && !selectedGapId) {
        setSelectedGapId(data.outputs[0].id);
      }
    }
  }

  useEffect(() => {
    loadGapOutputs();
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
              setActiveOutput(d.version.content_json as Record<string, unknown>);
              loadGapOutputs();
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

  async function handleRunGap(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setEvents([]);
    setActiveOutput(null);
    setRunStatus("running");

    const res = await fetch("/api/runs/competitor-gap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keyword, country, language, clientPageUrl }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? "Failed to start competitor analysis.");
      setRunStatus("failed");
      return;
    }
    subscribeRun(data.runId);
  }

  async function handleRunBrief(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedGapId) return;
    setError(null);
    setEvents([]);
    setActiveOutput(null);
    setRunStatus("running");

    const res = await fetch("/api/runs/content-brief", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gapOutputId: selectedGapId }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? "Failed to build content brief.");
      setRunStatus("failed");
      return;
    }
    subscribeRun(data.runId);
  }

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
      <div className="grid md:grid-cols-2 gap-5">
        {/* Preset: Find competitor gaps */}
        <form onSubmit={handleRunGap} className="space-y-3 border border-slate-200 rounded-lg p-4">
          <h2 className="font-semibold text-slate-900 flex items-center gap-2 text-sm">
            <SearchCheck className="h-4 w-4" />
            Find Competitor Gaps — {workspaceName}
          </h2>
          <input
            type="text"
            required
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="Target keyword (e.g., warehouse cobots)"
            className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-xs"
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              value={country}
              onChange={(e) => setCountry(e.target.value)}
              placeholder="Country (us)"
              className="px-3 py-1.5 border border-slate-300 rounded-md text-xs"
            />
            <input
              type="text"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              placeholder="Language (en)"
              className="px-3 py-1.5 border border-slate-300 rounded-md text-xs"
            />
          </div>
          <input
            type="url"
            value={clientPageUrl}
            onChange={(e) => setClientPageUrl(e.target.value)}
            placeholder="Client page URL to compare (optional)"
            className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-xs"
          />
          <button
            type="submit"
            disabled={runStatus === "running"}
            className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-medium rounded-md"
          >
            Find competitor gaps
          </button>
        </form>

        {/* Preset: Build a content brief */}
        <form onSubmit={handleRunBrief} className="space-y-3 border border-slate-200 rounded-lg p-4">
          <h2 className="font-semibold text-slate-900 flex items-center gap-2 text-sm">
            <FileSpreadsheet className="h-4 w-4" />
            Build a Content Brief — {workspaceName}
          </h2>
          <p className="text-xs text-slate-500">
            Select a completed competitor gap analysis to generate an outline, titles, meta, and proof checklist.
          </p>
          <select
            value={selectedGapId}
            onChange={(e) => setSelectedGapId(e.target.value)}
            className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-xs bg-white"
          >
            {gapOutputs.length === 0 ? (
              <option value="">Run a competitor gap analysis first</option>
            ) : (
              gapOutputs.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title} ({new Date(g.created_at).toLocaleDateString()})
                </option>
              ))
            )}
          </select>
          <button
            type="submit"
            disabled={!selectedGapId || runStatus === "running"}
            className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-medium rounded-md"
          >
            Build a content brief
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

      {activeOutput && (
        <pre className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs overflow-auto max-h-96">
          {JSON.stringify(activeOutput, null, 2)}
        </pre>
      )}
    </section>
  );
}
