"use client";

import { useEffect, useState } from "react";

type Mode = "signin" | "invite" | "bootstrap";

export default function LoginPage() {
  const [mode, setMode] = useState<Mode>("signin");
  const [initialized, setInitialized] = useState<boolean | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [agencyName, setAgencyName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlMode = params.get("mode");
    const urlEmail = params.get("email");
    if (urlEmail) setEmail(urlEmail);
    if (urlMode === "invite") setMode("invite");

    fetch("/api/auth/status", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { initialized?: boolean }) => {
        const isInit = Boolean(d.initialized);
        setInitialized(isInit);
        if (!isInit && urlMode !== "invite") {
          setMode("bootstrap");
        }
      })
      .catch(() => setInitialized(null));
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setLoading(true);

    try {
      if (mode === "signin") {
        const res = await fetch("/api/auth/signin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        const data = await res.json();
        if (!res.ok) {
          setError(data.error ?? "Invalid email or password.");
          return;
        }
        window.location.assign("/");
      } else if (mode === "invite") {
        const res = await fetch("/api/auth/accept-invite", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password, fullName }),
        });
        const data = await res.json();
        if (!res.ok) {
          setError(data.error ?? "Invite acceptance failed.");
          return;
        }
        setMessage("Account created from invite. You can now sign in.");
        setMode("signin");
      } else {
        const res = await fetch("/api/auth/bootstrap", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ agencyName, email, password, fullName }),
        });
        const data = await res.json();
        if (!res.ok) {
          setError(data.error ?? "Bootstrap failed.");
          return;
        }
        setInitialized(true);
        setMessage("Agency initialized. Sign in with your admin credentials.");
        setMode("signin");
      }
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen flex items-center justify-center p-6 bg-slate-50">
      <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-5">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">
            Agency SEO &amp; Marketing Copilot
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Invite-only workspace. Client data is strictly isolated per workspace.
          </p>
        </div>

        <div className="flex gap-1 bg-slate-100 p-1 rounded-lg text-sm">
          <button
            type="button"
            onClick={() => {
              setMode("signin");
              setError(null);
            }}
            className={`flex-1 py-1.5 rounded-md font-medium ${
              mode === "signin"
                ? "bg-white text-slate-900 shadow-xs"
                : "text-slate-600"
            }`}
          >
            Sign in
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("invite");
              setError(null);
            }}
            className={`flex-1 py-1.5 rounded-md font-medium ${
              mode === "invite"
                ? "bg-white text-slate-900 shadow-xs"
                : "text-slate-600"
            }`}
          >
            Accept invite
          </button>
          {initialized === false && (
            <button
              type="button"
              onClick={() => {
                setMode("bootstrap");
                setError(null);
              }}
              className={`flex-1 py-1.5 rounded-md font-medium ${
                mode === "bootstrap"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600"
              }`}
            >
              First setup
            </button>
          )}
        </div>

        {error && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
            {error}
          </div>
        )}
        {message && (
          <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">
            {message}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === "bootstrap" && (
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                Agency name
              </label>
              <input
                type="text"
                required
                value={agencyName}
                onChange={(e) => setAgencyName(e.target.value)}
                placeholder="Northstar Digital"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
            </div>
          )}

          {(mode === "invite" || mode === "bootstrap") && (
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                Full name
              </label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Alex Rivera"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              Work email
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="alex@agency.com"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              Password
            </label>
            <input
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 8 characters"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2 px-4 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-sm font-medium rounded-lg"
          >
            {loading
              ? "Please wait..."
              : mode === "signin"
              ? "Sign in"
              : mode === "invite"
              ? "Create invited account"
              : "Initialize agency"}
          </button>
        </form>
      </div>
    </main>
  );
}
