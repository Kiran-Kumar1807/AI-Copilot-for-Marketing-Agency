"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Sparkles } from "lucide-react";

interface BrandProfileData {
  voice_traits: string[];
  words_to_use: string[];
  words_to_avoid: string[];
  audience: string;
  pains: string[];
  offers: string[];
  proof_points: string[];
  legal_restrictions: string[];
  confirmed_at: string | null;
}

const EMPTY_PROFILE: BrandProfileData = {
  voice_traits: [],
  words_to_use: [],
  words_to_avoid: [],
  audience: "",
  pains: [],
  offers: [],
  proof_points: [],
  legal_restrictions: [],
  confirmed_at: null,
};

function toLines(arr: string[]): string {
  return arr.join("\n");
}

function fromLines(text: string): string[] {
  return text
    .split(/\n|,/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function BrandProfilePanel({ workspaceName }: { workspaceName: string }) {
  const [profile, setProfile] = useState<BrandProfileData>(EMPTY_PROFILE);
  const [loading, setLoading] = useState(true);
  const [extracting, setExtracting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function loadProfile() {
    setLoading(true);
    try {
      const res = await fetch("/api/brand-profile", { cache: "no-store" });
      const data = await res.json();
      if (res.ok && data.brandProfile) {
        setProfile(data.brandProfile);
      } else {
        setProfile(EMPTY_PROFILE);
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadProfile();
  }, []);

  async function handleExtract() {
    setExtracting(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/brand-profile/extract", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Brand profile extraction failed.");
        return;
      }
      setProfile(data.brandProfile);
      setMessage(
        "Draft extracted from client documents. Review and edit below, then click Confirm."
      );
    } finally {
      setExtracting(false);
    }
  }

  async function handleConfirm(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/brand-profile/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          voice_traits: profile.voice_traits,
          words_to_use: profile.words_to_use,
          words_to_avoid: profile.words_to_avoid,
          audience: profile.audience,
          pains: profile.pains,
          offers: profile.offers,
          proof_points: profile.proof_points,
          legal_restrictions: profile.legal_restrictions,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Failed to confirm profile.");
        return;
      }
      setProfile(data.brandProfile);
      setMessage(`Brand profile confirmed for ${workspaceName}.`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="font-semibold text-slate-900">
              Brand Profile — {workspaceName}
            </h2>
            {profile.confirmed_at ? (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                <CheckCircle2 className="h-3 w-3" />
                Confirmed
              </span>
            ) : (
              <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                Draft (Unconfirmed)
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500">
            Human-confirmed voice, audience, proof points, and legal boundaries used in all copy.
          </p>
        </div>

        <button
          type="button"
          onClick={handleExtract}
          disabled={extracting}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded-lg text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
        >
          <Sparkles className="h-3.5 w-3.5" />
          {extracting ? "Extracting..." : "Extract draft from docs"}
        </button>
      </div>

      {error && (
        <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
          {error}
        </div>
      )}
      {message && (
        <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
          {message}
        </div>
      )}

      {loading ? (
        <p className="text-xs text-slate-500">Loading brand profile...</p>
      ) : (
        <form onSubmit={handleConfirm} className="grid md:grid-cols-2 gap-3 text-xs">
          <div className="md:col-span-2">
            <label className="block font-medium text-slate-700 mb-1">
              Target Audience / ICP
            </label>
            <input
              type="text"
              value={profile.audience}
              onChange={(e) =>
                setProfile({ ...profile, audience: e.target.value })
              }
              placeholder="e.g., B2B SaaS VP of Marketing at 50-500 person companies"
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
            />
          </div>

          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Voice traits (one per line or comma-separated)
            </label>
            <textarea
              rows={3}
              value={toLines(profile.voice_traits)}
              onChange={(e) =>
                setProfile({
                  ...profile,
                  voice_traits: fromLines(e.target.value),
                })
              }
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
            />
          </div>

          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Approved proof points
            </label>
            <textarea
              rows={3}
              value={toLines(profile.proof_points)}
              onChange={(e) =>
                setProfile({
                  ...profile,
                  proof_points: fromLines(e.target.value),
                })
              }
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
            />
          </div>

          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Words to use
            </label>
            <textarea
              rows={2}
              value={toLines(profile.words_to_use)}
              onChange={(e) =>
                setProfile({
                  ...profile,
                  words_to_use: fromLines(e.target.value),
                })
              }
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
            />
          </div>

          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Words to avoid
            </label>
            <textarea
              rows={2}
              value={toLines(profile.words_to_avoid)}
              onChange={(e) =>
                setProfile({
                  ...profile,
                  words_to_avoid: fromLines(e.target.value),
                })
              }
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
            />
          </div>

          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Customer pains
            </label>
            <textarea
              rows={2}
              value={toLines(profile.pains)}
              onChange={(e) =>
                setProfile({ ...profile, pains: fromLines(e.target.value) })
              }
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
            />
          </div>

          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Offers &amp; legal restrictions
            </label>
            <textarea
              rows={2}
              value={toLines([
                ...profile.offers,
                ...profile.legal_restrictions.map((l) => `LEGAL: ${l}`),
              ])}
              onChange={(e) => {
                const lines = fromLines(e.target.value);
                setProfile({
                  ...profile,
                  offers: lines.filter((l) => !l.startsWith("LEGAL:")),
                  legal_restrictions: lines
                    .filter((l) => l.startsWith("LEGAL:"))
                    .map((l) => l.replace(/^LEGAL:\s*/, "")),
                });
              }}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
            />
          </div>

          <div className="md:col-span-2 flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg"
            >
              {saving ? "Confirming..." : "Confirm Brand Profile"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
