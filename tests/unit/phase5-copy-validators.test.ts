import { describe, it, expect, vi } from "vitest";
import { validateCopyFields } from "@/lib/validators/copy-validator";
import { generateOnBrandCopy } from "@/lib/workflows/on-brand-copy";
import { buildCopilotSystemPrompt } from "@/lib/prompts/system-prompt";
import type { AuthenticatedContext } from "@/lib/supabase/workspace-context";
import type { LlmAdapter } from "@/lib/adapters/llm";

describe("Phase 5: Copy Validators & Banned Phrases (Acceptance Test #5)", () => {
  it("catches over-limit Google RSA headlines (>30 chars) and descriptions (>90 chars)", () => {
    const res = validateCopyFields([
      {
        field: "headline_1",
        text: "This headline is way longer than thirty characters",
        limitKey: "google_rsa_headline",
      },
      {
        field: "description_1",
        text: "This description is intentionally much longer than ninety characters so that the deterministic Google RSA validator catches it before display.",
        limitKey: "google_rsa_description",
      },
    ]);

    expect(res.valid).toBe(false);
    expect(res.hardFailures).toHaveLength(2);
    expect(res.hardFailures[0].rule).toContain("google_rsa_headline");
    expect(res.hardFailures[1].rule).toContain("google_rsa_description");
  });

  it("catches banned AI cliché phrases unless overridden by client approved terms", () => {
    const res1 = validateCopyFields([
      {
        field: "body",
        text: "In today's fast-paced world, unlock seamless growth.",
      },
    ]);
    expect(res1.valid).toBe(false);
    expect(res1.hardFailures.length).toBeGreaterThanOrEqual(3);

    // Client explicitly approves "seamless"
    const res2 = validateCopyFields(
      [{ field: "body", text: "Enjoy seamless warehouse setup." }],
      { approvedTerms: ["seamless"] }
    );
    expect(res2.valid).toBe(true);
  });

  it("flags rhetorical question openers and excess em dashes", () => {
    const res = validateCopyFields([
      {
        field: "body",
        text: "Struggling with slow fulfillment?\nWe ship fast — really fast — every day — guaranteed.",
      },
    ]);
    expect(res.styleWarnings.some((w) => w.rule === "rhetorical_question_opener")).toBe(
      true
    );
    expect(res.styleWarnings.some((w) => w.rule === "excess_em_dashes")).toBe(
      true
    );
  });

  it("regenerates automatically when initial LLM draft fails hard limits or banned phrases", async () => {
    const chain: Record<string, unknown> = {};
    chain.select = () => chain;
    chain.eq = () => chain;
    chain.or = () => chain;
    chain.limit = () => chain;
    chain.maybeSingle = async () => ({ data: null, error: null });
    chain.insert = async () => ({ error: null });
    chain.update = () => chain;
    chain.then = (r: (v: { data: unknown[]; error: null }) => void) =>
      r({ data: [], error: null });

    const mockCtx = {
      supabase: {
        from: () => chain,
      } as unknown as AuthenticatedContext["supabase"],
      user: { id: "u1" } as AuthenticatedContext["user"],
      membership: {
        id: "m1",
        agency_id: "a1",
        user_id: "u1",
        role: "copywriter",
        workspace_ids: ["ws-1"],
      },
      agency: { id: "a1", name: "Agency", banned_phrases: [] },
      workspaces: [],
      activeWorkspace: {
        id: "ws-1",
        agency_id: "a1",
        name: "Acme Robotics",
        domain: "acme.com",
        default_country: "us",
        default_language: "en",
        banned_phrases_override: [],
      },
    } as AuthenticatedContext;

    const completeMock = vi
      .fn()
      // Attempt 1: fails >30 chars AND uses banned word "unlock"
      .mockResolvedValueOnce({
        provider: "gemini",
        model: "gemini-2.5-flash",
        tokensUsed: 100,
        content: JSON.stringify({
          headlines: ["Unlock seamless warehouse automation today!"],
          descriptions: ["Save time on packing lines."],
          primaryText: "",
          subject: "",
          body: "",
          cta: "Book demo",
          assumptionsAndPlaceholders: [],
        }),
      })
      // Attempt 2: clean, within 30 chars, no banned phrases
      .mockResolvedValueOnce({
        provider: "gemini",
        model: "gemini-2.5-flash",
        tokensUsed: 100,
        content: JSON.stringify({
          headlines: ["Fast Packing Cobots"],
          descriptions: ["Automate palletizing in 14 days. [ADD PROOF: customer throughput]"],
          primaryText: "",
          subject: "",
          body: "",
          cta: "Book demo",
          assumptionsAndPlaceholders: ["[ADD PROOF: customer throughput]"],
        }),
      });

    const llm: LlmAdapter = { provider: "gemini", complete: completeMock };
    const result = await generateOnBrandCopy(
      mockCtx,
      {
        channel: "google_rsa",
        goal: "Book demos",
        audience: "3PL Ops",
        offer: "14-day pilot",
      },
      { llmAdapter: llm }
    );

    expect(completeMock).toHaveBeenCalledTimes(2);
    expect(result.attempts).toBe(2);
    expect(result.validation.valid).toBe(true);
    expect(result.draft.headlines[0].length).toBeLessThanOrEqual(30);
  });
});

describe("Phase 5: Missing Statistic / Proof Placeholder Rule (Acceptance Test #6)", () => {
  it("instructs the copilot to never invent statistics and to use placeholders", () => {
    const prompt = buildCopilotSystemPrompt({
      agencyName: "Northstar",
      clientName: "Acme",
    });
    expect(prompt).toContain("Never invent statistics, rankings, quotes, testimonials, features or results.");
    expect(prompt).toContain("cannot publish, send or launch");
  });
});
