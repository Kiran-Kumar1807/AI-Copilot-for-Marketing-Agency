"use client";

import { useState } from "react";
import { MessageSquare, Send } from "lucide-react";

interface ChatMsg {
  role: "user" | "assistant";
  content: string;
}

export function WorkspaceChatPanel({ workspaceName }: { workspaceName: string }) {
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState("");
  const [conversationId, setConversationId] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed) return;

    setMessages((prev) => [...prev, { role: "user", content: trimmed }]);
    setInput("");
    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: trimmed, conversationId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Chat request failed.");
        return;
      }
      if (data.conversationId) setConversationId(data.conversationId);
      setMessages((prev) => [...prev, { role: "assistant", content: data.reply }]);
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
      <div>
        <h2 className="font-semibold text-slate-900 flex items-center gap-2 text-sm">
          <MessageSquare className="h-4 w-4" />
          Copilot Chat — {workspaceName}
        </h2>
        <p className="text-xs text-slate-500">
          Isolated to {workspaceName}. Switching clients starts a clean session.
        </p>
      </div>

      {messages.length > 0 && (
        <div className="space-y-2 max-h-72 overflow-y-auto border border-slate-100 rounded-lg p-3 bg-slate-50">
          {messages.map((m, idx) => (
            <div
              key={idx}
              className={`text-xs p-2.5 rounded-lg whitespace-pre-wrap ${
                m.role === "user"
                  ? "bg-slate-900 text-white ml-8"
                  : "bg-white border border-slate-200 text-slate-800 mr-8"
              }`}
            >
              {m.content}
            </div>
          ))}
        </div>
      )}

      {error && (
        <div className="p-2 rounded bg-red-50 border border-red-200 text-xs text-red-800">
          {error}
        </div>
      )}

      <form onSubmit={handleSend} className="flex gap-2">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={`Ask ${workspaceName} copilot...`}
          className="flex-1 px-3 py-1.5 border border-slate-300 rounded-lg text-xs"
        />
        <button
          type="submit"
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg"
        >
          <Send className="h-3.5 w-3.5" />
          {loading ? "Thinking..." : "Send"}
        </button>
      </form>
    </section>
  );
}
