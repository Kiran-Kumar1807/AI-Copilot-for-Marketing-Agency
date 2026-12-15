"use client";

import { useEffect, useState } from "react";
import { Users } from "lucide-react";

interface MemberRow {
  id: string;
  user_id: string;
  role: "admin" | "strategist" | "copywriter";
  workspace_ids: string[];
  users?: { email?: string; full_name?: string } | null;
}

interface WorkspaceOption {
  id: string;
  name: string;
}

export function TeamMembersPanel({
  workspaces,
}: {
  workspaces: WorkspaceOption[];
}) {
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function loadMembers() {
    const res = await fetch("/api/admin/members", { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      setMembers(data.members ?? []);
    }
  }

  useEffect(() => {
    loadMembers();
  }, [workspaces.length]);

  async function toggleWorkspace(
    member: MemberRow,
    workspaceId: string,
    checked: boolean
  ) {
    setSavingId(member.id);
    setMessage(null);
    const nextIds = checked
      ? Array.from(new Set([...(member.workspace_ids ?? []), workspaceId]))
      : (member.workspace_ids ?? []).filter((id) => id !== workspaceId);

    const res = await fetch("/api/admin/members", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ membershipId: member.id, workspaceIds: nextIds }),
    });
    if (res.ok) {
      setMembers((prev) =>
        prev.map((m) =>
          m.id === member.id ? { ...m, workspace_ids: nextIds } : m
        )
      );
      setMessage(
        `Updated workspace access for ${member.users?.email ?? "member"}.`
      );
    }
    setSavingId(null);
  }

  if (members.length === 0) return null;

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
      <h2 className="font-semibold text-slate-900 flex items-center gap-2 text-sm">
        <Users className="h-4 w-4" />
        Team Workspace Access
      </h2>
      {message && (
        <div className="p-2 rounded bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
          {message}
        </div>
      )}
      <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
        {members.map((m) => (
          <div
            key={m.id}
            className="p-3 flex flex-wrap items-center justify-between gap-3 text-xs"
          >
            <div>
              <span className="font-medium text-slate-900">
                {m.users?.full_name || m.users?.email || m.user_id}
              </span>{" "}
              <span className="text-slate-500">({m.users?.email})</span>
              <span className="ml-2 px-2 py-0.5 rounded bg-slate-100 text-slate-700 capitalize">
                {m.role}
              </span>
            </div>

            {m.role === "admin" ? (
              <span className="text-slate-500">All agency workspaces</span>
            ) : workspaces.length === 0 ? (
              <span className="text-slate-400">Create a workspace first</span>
            ) : (
              <div className="flex flex-wrap gap-3">
                {workspaces.map((ws) => {
                  const checked = (m.workspace_ids ?? []).includes(ws.id);
                  return (
                    <label
                      key={ws.id}
                      className="inline-flex items-center gap-1.5 text-slate-700"
                    >
                      <input
                        type="checkbox"
                        disabled={savingId === m.id}
                        checked={checked}
                        onChange={(e) =>
                          toggleWorkspace(m, ws.id, e.target.checked)
                        }
                      />
                      {ws.name}
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
