"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Building2, LogOut, Plus, ShieldCheck, UserPlus } from "lucide-react";
import { WorkspaceLibrary } from "@/components/WorkspaceLibrary";
import { BrandProfilePanel } from "@/components/BrandProfilePanel";
import { UrlAuditPanel } from "@/components/UrlAuditPanel";
import { CompetitorAndBriefPanel } from "@/components/CompetitorAndBriefPanel";
import { CopyAndCampaignPanel } from "@/components/CopyAndCampaignPanel";
import { OutputsAndApprovalsPanel } from "@/components/OutputsAndApprovalsPanel";
import { WorkspaceChatPanel } from "@/components/WorkspaceChatPanel";
import { AdminQuotaPanel } from "@/components/AdminQuotaPanel";
import { TeamMembersPanel } from "@/components/TeamMembersPanel";

interface Workspace {
  id: string;
  agency_id: string;
  name: string;
  domain: string | null;
  default_country: string;
  default_language: string;
}

interface WorkspaceState {
  agency: { id: string; name: string };
  role: "admin" | "strategist" | "copywriter";
  activeWorkspace: Workspace | null;
  workspaces: Workspace[];
}

export default function DashboardPage() {
  const router = useRouter();
  const [state, setState] = useState<WorkspaceState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Create workspace form
  const [wsName, setWsName] = useState("");
  const [wsDomain, setWsDomain] = useState("");
  const [creatingWs, setCreatingWs] = useState(false);

  // Invite form
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"strategist" | "copywriter" | "admin">("strategist");
  const [inviteWorkspaceIds, setInviteWorkspaceIds] = useState<string[]>([]);
  const [inviteMessage, setInviteMessage] = useState<string | null>(null);
  const [inviteLink, setInviteLink] = useState<string | null>(null);

  async function loadWorkspaces() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/workspaces", { cache: "no-store" });
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Failed to load workspaces.");
        return;
      }
      setState(data);
    } catch {
      setError("Unable to reach server.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadWorkspaces();
  }, []);

  async function handleSelectWorkspace(workspaceId: string) {
    const res = await fetch("/api/workspaces/select", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId }),
    });
    if (res.ok) {
      await loadWorkspaces();
    }
  }

  async function handleCreateWorkspace(e: React.FormEvent) {
    e.preventDefault();
    setCreatingWs(true);
    setError(null);
    try {
      const res = await fetch("/api/workspaces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: wsName, domain: wsDomain || null }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Could not create client workspace.");
        return;
      }
      setWsName("");
      setWsDomain("");
      await handleSelectWorkspace(data.workspace.id);
    } finally {
      setCreatingWs(false);
    }
  }

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    setInviteMessage(null);
    setInviteLink(null);
    setError(null);
    const chosenWorkspaces =
      inviteWorkspaceIds.length > 0
        ? inviteWorkspaceIds
        : state?.activeWorkspace
        ? [state.activeWorkspace.id]
        : [];
    const res = await fetch("/api/admin/invites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: inviteEmail,
        role: inviteRole,
        workspaceIds: chosenWorkspaces,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? "Failed to create invite.");
      return;
    }
    const link = `${window.location.origin}/login?mode=invite&email=${encodeURIComponent(
      data.invite.email
    )}`;
    setInviteEmail("");
    setInviteLink(link);
    setInviteMessage(
      `Permission granted for ${data.invite.email}. Share the invite link below so they can set their own password.`
    );
  }

  async function handleSignOut() {
    await fetch("/api/auth/signout", { method: "POST" });
    window.location.assign("/login");
  }

  if (loading) {
    return (
      <main className="min-h-screen flex items-center justify-center text-slate-600 text-sm">
        Loading workspace...
      </main>
    );
  }

  if (!state) {
    return (
      <main className="min-h-screen flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-6 space-y-3">
          <h1 className="font-semibold text-slate-900">Session unavailable</h1>
          <p className="text-sm text-red-700">{error ?? "Please sign in."}</p>
          <button
            onClick={() => router.push("/login")}
            className="px-4 py-2 bg-slate-900 text-white text-sm rounded-lg"
          >
            Go to sign in
          </button>
        </div>
      </main>
    );
  }

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Bar with Active Client */}
      <header className="bg-white border-b border-slate-200 px-6 py-3 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2 text-slate-900 font-semibold">
            <Building2 className="h-5 w-5 text-slate-700" />
            <span>{state.agency.name}</span>
          </div>

          <div className="h-5 w-px bg-slate-200" />

          <div className="flex items-center gap-2">
            <span className="text-xs uppercase tracking-wide text-slate-500 font-medium">
              Active Client:
            </span>
            <select
              aria-label="Active client workspace"
              value={state.activeWorkspace?.id ?? ""}
              onChange={(e) => handleSelectWorkspace(e.target.value)}
              className="px-3 py-1.5 border border-slate-300 rounded-lg text-sm font-medium bg-slate-50 text-slate-900"
            >
              {state.workspaces.length === 0 ? (
                <option value="">No client workspaces yet</option>
              ) : (
                state.workspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.name} {ws.domain ? `(${ws.domain})` : ""}
                  </option>
                ))
              )}
            </select>
          </div>
        </div>

        <div className="flex items-center gap-3 text-sm">
          <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 font-medium capitalize">
            {state.role}
          </span>
          <button
            onClick={handleSignOut}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50"
          >
            <LogOut className="h-4 w-4" />
            Sign out
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto p-6 space-y-6">
        {error && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
            {error}
          </div>
        )}

        {/* Active Workspace Banner */}
        <section className="bg-white border border-slate-200 rounded-xl p-5 flex items-start justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full mb-2">
              <ShieldCheck className="h-3.5 w-3.5" />
              Row-Level Security &amp; Client Isolation Active
            </div>
            <h1 className="text-lg font-semibold text-slate-900">
              {state.activeWorkspace
                ? `Client Workspace: ${state.activeWorkspace.name}`
                : "Create your first client workspace"}
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              {state.activeWorkspace
                ? `All documents, brand profiles, SERP caches, runs, and drafts in this session are strictly scoped to ${state.activeWorkspace.name}.`
                : "Add a client workspace below to begin."}
            </p>
          </div>
        </section>

        {state.activeWorkspace && (
          <div className="space-y-6" key={state.activeWorkspace.id}>
            <UrlAuditPanel workspaceName={state.activeWorkspace.name} />
            <CompetitorAndBriefPanel
              workspaceName={state.activeWorkspace.name}
              defaultCountry={state.activeWorkspace.default_country}
              defaultLanguage={state.activeWorkspace.default_language}
            />
            <CopyAndCampaignPanel workspaceName={state.activeWorkspace.name} />
            <OutputsAndApprovalsPanel workspaceName={state.activeWorkspace.name} />
            <WorkspaceChatPanel workspaceName={state.activeWorkspace.name} />
            <AdminQuotaPanel />
            <WorkspaceLibrary workspaceName={state.activeWorkspace.name} />
            <BrandProfilePanel workspaceName={state.activeWorkspace.name} />
          </div>
        )}

        {state.role === "admin" && (
          <div className="space-y-6">
          <div className="grid md:grid-cols-2 gap-6">
            {/* Create Client Workspace */}
            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                <Plus className="h-4 w-4" />
                Create Client Workspace
              </h2>
              <form onSubmit={handleCreateWorkspace} className="space-y-3">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Client name
                  </label>
                  <input
                    type="text"
                    required
                    value={wsName}
                    onChange={(e) => setWsName(e.target.value)}
                    placeholder="Acme Robotics"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Primary domain (optional)
                  </label>
                  <input
                    type="text"
                    value={wsDomain}
                    onChange={(e) => setWsDomain(e.target.value)}
                    placeholder="acmerobotics.com"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
                <button
                  type="submit"
                  disabled={creatingWs}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-lg"
                >
                  {creatingWs ? "Creating..." : "Create workspace"}
                </button>
              </form>
            </section>

            {/* Invite Team Member */}
            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                <UserPlus className="h-4 w-4" />
                Invite Team Member
              </h2>
              {inviteMessage && (
                <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 space-y-1.5">
                  <p>{inviteMessage}</p>
                  {inviteLink && (
                    <button
                      type="button"
                      onClick={() => navigator.clipboard.writeText(inviteLink)}
                      className="px-2 py-1 bg-white border border-emerald-300 rounded text-[11px] font-medium text-emerald-900 hover:bg-emerald-100"
                    >
                      Copy invite link
                    </button>
                  )}
                </div>
              )}
              <form onSubmit={handleInvite} className="space-y-3">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Teammate email
                  </label>
                  <input
                    type="email"
                    required
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="strategist@agency.com"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Role
                  </label>
                  <select
                    value={inviteRole}
                    onChange={(e) =>
                      setInviteRole(
                        e.target.value as "strategist" | "copywriter" | "admin"
                      )
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  >
                    <option value="strategist">SEO Strategist</option>
                    <option value="copywriter">Marketer / Copywriter</option>
                    <option value="admin">Agency Admin</option>
                  </select>
                </div>
                {inviteRole !== "admin" && state.workspaces.length > 0 && (
                  <div className="space-y-1">
                    <span className="block text-xs font-medium text-slate-700">
                      Allowed client workspaces
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {state.workspaces.map((ws) => {
                        const checked = inviteWorkspaceIds.includes(ws.id);
                        return (
                          <label key={ws.id} className="inline-flex items-center gap-1.5 text-xs text-slate-700">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                setInviteWorkspaceIds((prev) =>
                                  e.target.checked
                                    ? [...prev, ws.id]
                                    : prev.filter((id) => id !== ws.id)
                                );
                              }}
                            />
                            {ws.name}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
                <button
                  type="submit"
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-lg"
                >
                  Send invite
                </button>
              </form>
            </section>
          </div>
          <TeamMembersPanel workspaces={state.workspaces} />
          </div>
        )}
      </main>
    </div>
  );
}
