"use client";

import { useEffect, useState } from "react";
import { FileText, Search, Trash2, Upload } from "lucide-react";

interface DocItem {
  id: string;
  title: string;
  file_type: string;
  status: string;
  is_past_winner: boolean;
  created_at: string;
}

interface SearchHit {
  id: string;
  documentId: string;
  content: string;
  similarity: number | null;
}

export function WorkspaceLibrary({ workspaceName }: { workspaceName: string }) {
  const [docs, setDocs] = useState<DocItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Paste form
  const [pasteTitle, setPasteTitle] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [isWinner, setIsWinner] = useState(false);
  const [uploading, setUploading] = useState(false);

  // Knowledge search
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [retrievalMode, setRetrievalMode] = useState<string | null>(null);

  async function loadDocs() {
    setLoading(true);
    try {
      const res = await fetch("/api/documents", { cache: "no-store" });
      const data = await res.json();
      if (res.ok) {
        setDocs(data.documents ?? []);
      } else {
        setError(data.error ?? "Failed to load documents.");
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadDocs();
  }, []);

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setError(null);
    setStatusMsg(null);

    try {
      const form = new FormData();
      form.append("file", file);
      form.append("isPastWinner", String(isWinner));
      const res = await fetch("/api/documents", { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Upload failed.");
        return;
      }
      setStatusMsg(
        `Uploaded "${data.document.title}" (${data.chunkCount} chunks${
          data.embedded ? ", embedded" : ", lexical index"
        }).`
      );
      await loadDocs();
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  }

  async function handlePasteSubmit(e: React.FormEvent) {
    e.preventDefault();
    setUploading(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: pasteTitle || "Pasted notes",
          text: pasteText,
          isPastWinner: isWinner,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Save failed.");
        return;
      }
      setPasteTitle("");
      setPasteText("");
      setStatusMsg(
        `Saved "${data.document.title}" (${data.chunkCount} chunks).`
      );
      await loadDocs();
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete(id: string) {
    setError(null);
    const res = await fetch(`/api/documents/${id}`, { method: "DELETE" });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? "Delete failed.");
      return;
    }
    await loadDocs();
  }

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const res = await fetch("/api/knowledge/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, limit: 5 }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? "Search failed.");
      return;
    }
    setHits(data.chunks ?? []);
    setRetrievalMode(data.retrievalMode ?? null);
  }

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold text-slate-900">
            Workspace Library — {workspaceName}
          </h2>
          <p className="text-xs text-slate-500">
            Upload brand guidelines, ICPs, product sheets, or past winners (PDF, DOCX, TXT, MD).
          </p>
        </div>

        <label className="inline-flex items-center gap-2 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg cursor-pointer">
          <Upload className="h-3.5 w-3.5" />
          <span>{uploading ? "Uploading..." : "Upload file"}</span>
          <input
            type="file"
            accept=".pdf,.docx,.txt,.md,.markdown"
            disabled={uploading}
            onChange={handleFileUpload}
            className="hidden"
          />
        </label>
      </div>

      {error && (
        <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
          {error}
        </div>
      )}
      {statusMsg && (
        <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
          {statusMsg}
        </div>
      )}

      {/* Paste Text Form */}
      <form onSubmit={handlePasteSubmit} className="space-y-2 border border-slate-200 rounded-lg p-3 bg-slate-50">
        <div className="flex flex-wrap gap-2 items-center justify-between">
          <input
            type="text"
            value={pasteTitle}
            onChange={(e) => setPasteTitle(e.target.value)}
            placeholder="Title (e.g., Q4 Messaging Guide)"
            className="flex-1 min-w-[200px] px-2.5 py-1.5 border border-slate-300 rounded-md text-xs bg-white"
          />
          <label className="flex items-center gap-1.5 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={isWinner}
              onChange={(e) => setIsWinner(e.target.checked)}
            />
            Past winning campaign
          </label>
        </div>
        <textarea
          rows={3}
          required
          value={pasteText}
          onChange={(e) => setPasteText(e.target.value)}
          placeholder="Or paste client material directly here..."
          className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md text-xs bg-white"
        />
        <button
          type="submit"
          disabled={uploading}
          className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-medium rounded-md"
        >
          Save pasted text
        </button>
      </form>

      {/* Document List */}
      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          Stored Documents ({docs.length})
        </h3>
        {loading ? (
          <p className="text-xs text-slate-500">Loading documents...</p>
        ) : docs.length === 0 ? (
          <p className="text-xs text-slate-500">No documents uploaded for {workspaceName} yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
            {docs.map((doc) => (
              <li
                key={doc.id}
                className="px-3 py-2 flex items-center justify-between gap-3 text-sm"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <FileText className="h-4 w-4 text-slate-400 shrink-0" />
                  <span className="truncate font-medium text-slate-800">
                    {doc.title}
                  </span>
                  <span className="text-[11px] uppercase px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                    {doc.file_type}
                  </span>
                  {doc.is_past_winner && (
                    <span className="text-[11px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                      Winner
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => handleDelete(doc.id)}
                  title="Delete document"
                  className="text-slate-400 hover:text-red-600 p-1"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Scoped Retrieval Test */}
      <div className="pt-2 border-t border-slate-100 space-y-2">
        <form onSubmit={handleSearch} className="flex gap-2">
          <input
            type="text"
            required
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search ${workspaceName} knowledge...`}
            className="flex-1 px-3 py-1.5 border border-slate-300 rounded-lg text-xs"
          />
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Search className="h-3.5 w-3.5" />
            Retrieve
          </button>
        </form>

        {hits !== null && (
          <div className="space-y-1.5">
            <p className="text-[11px] text-slate-500">
              Found {hits.length} chunk(s) in {workspaceName} ({retrievalMode} search)
            </p>
            {hits.map((hit) => (
              <div
                key={hit.id}
                className="p-2.5 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-700 whitespace-pre-wrap"
              >
                {hit.content}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
