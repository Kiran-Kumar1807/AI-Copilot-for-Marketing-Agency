"use client";

import { useEffect, useState } from "react";
import { Award, CheckCircle, Copy, Download, History, Save } from "lucide-react";
import {
  toAdVariationsCsv,
  toMarkdownExport,
  toPlainTextExport,
  toRichTextHtmlExport,
  toSlackExport,
} from "@/lib/exports/formatters";

interface OutputListItem {
  id: string;
  title: string;
  type: string;
  status: string;
  created_at: string;
}

interface OutputVersionItem {
  id: string;
  version_number: number;
  content_json: Record<string, unknown>;
  created_at: string;
}

export function OutputsAndApprovalsPanel({
  workspaceName,
}: {
  workspaceName: string;
}) {
  const [outputs, setOutputs] = useState<OutputListItem[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [detail, setDetail] = useState<{
    output: OutputListItem;
    version: OutputVersionItem | null;
    versions: OutputVersionItem[];
  } | null>(null);

  const [editJson, setEditJson] = useState("");
  const [approvalNotes, setApprovalNotes] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadOutputs() {
    const res = await fetch("/api/outputs", { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      const list = (data.outputs ?? []) as OutputListItem[];
      setOutputs(list);
      if (list[0]?.id && !selectedId) {
        setSelectedId(list[0].id);
      }
    }
  }

  async function loadDetail(id: string) {
    if (!id) {
      setDetail(null);
      return;
    }
    const res = await fetch(`/api/outputs/${id}`, { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      setDetail(data);
      setEditJson(
        data.version?.content_json
          ? JSON.stringify(data.version.content_json, null, 2)
          : "{}"
      );
    }
  }

  useEffect(() => {
    loadOutputs();
  }, []);

  useEffect(() => {
    if (selectedId) loadDetail(selectedId);
  }, [selectedId]);

  async function handleSaveVersion() {
    if (!detail) return;
    setError(null);
    setFeedback(null);
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(editJson);
    } catch {
      setError("Invalid JSON in editor.");
      return;
    }

    const res = await fetch(`/api/outputs/${detail.output.id}/versions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contentJson: parsed }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? "Failed to save new version.");
      return;
    }
    setFeedback(`Saved version v${data.version.version_number} as Draft.`);
    await loadOutputs();
    await loadDetail(detail.output.id);
  }

  async function handleApprove(decision: "approved" | "changes_requested") {
    if (!detail) return;
    setError(null);
    setFeedback(null);
    const res = await fetch(`/api/outputs/${detail.output.id}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision, notes: approvalNotes }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? "Approval action failed.");
      return;
    }
    setApprovalNotes("");
    setFeedback(`Marked output as ${decision}.`);
    await loadOutputs();
    await loadDetail(detail.output.id);
  }

  async function handlePromoteWinner() {
    if (!detail) return;
    setError(null);
    setFeedback(null);
    const res = await fetch(`/api/outputs/${detail.output.id}/promote-winner`, {
      method: "POST",
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? "Failed to promote winner.");
      return;
    }
    setFeedback(`Added "${data.document.title}" to ${workspaceName}'s Past Winners.`);
  }

  async function copyFormatted(format: "md" | "slack" | "plain" | "richtext") {
    if (!detail?.version) return;
    const ctx = {
      clientName: workspaceName,
      title: detail.output.title,
      status: detail.output.status,
      date: new Date(detail.output.created_at).toLocaleDateString(),
      content: detail.version.content_json,
    };
    const text =
      format === "md"
        ? toMarkdownExport(ctx)
        : format === "slack"
        ? toSlackExport(ctx)
        : format === "richtext"
        ? toRichTextHtmlExport(ctx)
        : toPlainTextExport(ctx);

    await navigator.clipboard.writeText(text);
    setFeedback(`Copied ${format.toUpperCase()} export (client-facing, internal notes stripped).`);
  }

  function downloadCsv() {
    if (!detail?.version) return;
    const csv = toAdVariationsCsv(detail.version.content_json);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${detail.output.title.replace(/[^a-z0-9]/gi, "_")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold text-slate-900">
            Outputs, Versions &amp; Approvals — {workspaceName}
          </h2>
          <p className="text-xs text-slate-500">
            Review, edit, approve, export, or promote approved work to Past Winners. No publish/launch actions exist.
          </p>
        </div>

        <button
          type="button"
          onClick={loadOutputs}
          className="px-3 py-1.5 border border-slate-300 rounded-lg text-xs hover:bg-slate-50"
        >
          Refresh list
        </button>
      </div>

      {error && (
        <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
          {error}
        </div>
      )}
      {feedback && (
        <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
          {feedback}
        </div>
      )}

      <div className="flex flex-wrap gap-2 items-center">
        <select
          value={selectedId}
          onChange={(e) => setSelectedId(e.target.value)}
          className="flex-1 min-w-[240px] px-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"
        >
          {outputs.length === 0 ? (
            <option value="">No outputs generated yet for {workspaceName}</option>
          ) : (
            outputs.map((o) => (
              <option key={o.id} value={o.id}>
                [{o.status.toUpperCase()}] {o.title} ({new Date(o.created_at).toLocaleDateString()})
              </option>
            ))
          )}
        </select>
      </div>

      {detail && (
        <div className="space-y-4 border-t border-slate-100 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-medium">
                <History className="h-3 w-3" />
                {detail.versions.length} version(s)
              </span>
              <span className="uppercase px-2 py-0.5 rounded bg-slate-900 text-white font-medium">
                {detail.output.status}
              </span>
            </div>

            {/* Export buttons */}
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => copyFormatted("md")}
                className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-50"
              >
                <Copy className="h-3 w-3" /> Markdown
              </button>
              <button
                type="button"
                onClick={() => copyFormatted("richtext")}
                className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-50"
              >
                <Copy className="h-3 w-3" /> Rich text
              </button>
              <button
                type="button"
                onClick={() => copyFormatted("slack")}
                className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-50"
              >
                <Copy className="h-3 w-3" /> Slack
              </button>
              <button
                type="button"
                onClick={() => copyFormatted("plain")}
                className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-50"
              >
                <Copy className="h-3 w-3" /> Plain text
              </button>
              <button
                type="button"
                onClick={downloadCsv}
                className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-50"
              >
                <Download className="h-3 w-3" /> CSV
              </button>
            </div>
          </div>

          <textarea
            rows={10}
            value={editJson}
            onChange={(e) => setEditJson(e.target.value)}
            className="w-full p-3 font-mono text-xs border border-slate-300 rounded-lg bg-slate-50"
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={handleSaveVersion}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-medium rounded-lg"
            >
              <Save className="h-3.5 w-3.5" />
              Save edited version
            </button>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={approvalNotes}
                onChange={(e) => setApprovalNotes(e.target.value)}
                placeholder="Review notes (optional)"
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs"
              />
              <button
                type="button"
                onClick={() => handleApprove("changes_requested")}
                className="px-3 py-1.5 border border-amber-300 bg-amber-50 text-amber-900 text-xs font-medium rounded-lg"
              >
                Request changes
              </button>
              <button
                type="button"
                onClick={() => handleApprove("approved")}
                className="inline-flex items-center gap-1 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium rounded-lg"
              >
                <CheckCircle className="h-3.5 w-3.5" />
                Approve
              </button>
              {detail.output.status === "approved" && (
                <button
                  type="button"
                  onClick={handlePromoteWinner}
                  className="inline-flex items-center gap-1 px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium rounded-lg"
                >
                  <Award className="h-3.5 w-3.5" />
                  Add to Past Winners
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
