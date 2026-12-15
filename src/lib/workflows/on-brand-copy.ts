import { z } from "zod";
import type { AuthenticatedContext } from "@/lib/supabase/workspace-context";
import { RunEventEmitter } from "@/lib/queue/run-manager";
import { searchClientKnowledge } from "@/lib/tools/search-client-knowledge";
import { getLlmAdapter, type LlmAdapter } from "@/lib/adapters/llm";
import { assertQuotaAvailable, recordQuotaUsage } from "@/lib/quota/tracker";
import { buildCopilotSystemPrompt } from "@/lib/prompts/system-prompt";
import {
  validateCopyFields,
  type ValidatableField,
  type ValidationResult,
} from "@/lib/validators/copy-validator";

export type CopyChannel =
  | "google_rsa"
  | "meta_ad"
  | "linkedin_post"
  | "email"
  | "landing_section";

export type CopyFramework = "PAS" | "AIDA" | "BAB" | "FAB";

export interface OnBrandCopyInput {
  channel: CopyChannel;
  goal: string;
  audience: string;
  offer: string;
  framework?: CopyFramework;
}

export const copyOutputSchema = z.object({
  headlines: z.array(z.string()).default([]),
  descriptions: z.array(z.string()).default([]),
  primaryText: z.string().default(""),
  subject: z.string().default(""),
  body: z.string().default(""),
  cta: z.string().default(""),
  assumptionsAndPlaceholders: z.array(z.string()).default([]),
});

export type CopyDraftPayload = z.infer<typeof copyOutputSchema>;

export function buildValidatableFieldsForChannel(
  channel: CopyChannel,
  draft: CopyDraftPayload
): ValidatableField[] {
  const fields: ValidatableField[] = [];

  if (channel === "google_rsa") {
    draft.headlines.forEach((h, i) =>
      fields.push({
        field: `headline_${i + 1}`,
        text: h,
        limitKey: "google_rsa_headline",
        required: i === 0,
      })
    );
    draft.descriptions.forEach((d, i) =>
      fields.push({
        field: `description_${i + 1}`,
        text: d,
        limitKey: "google_rsa_description",
        required: i === 0,
      })
    );
  } else if (channel === "meta_ad") {
    draft.headlines.forEach((h, i) =>
      fields.push({
        field: `headline_${i + 1}`,
        text: h,
        limitKey: "meta_headline",
        required: i === 0,
      })
    );
    fields.push({
      field: "primaryText",
      text: draft.primaryText,
      limitKey: "meta_primary_text",
      required: true,
    });
  } else if (channel === "linkedin_post") {
    fields.push({
      field: "body",
      text: draft.body,
      limitKey: "linkedin_post",
      required: true,
    });
  } else if (channel === "email") {
    fields.push({
      field: "subject",
      text: draft.subject,
      limitKey: "email_subject",
      required: true,
    });
    fields.push({ field: "body", text: draft.body, required: true });
  } else {
    fields.push({ field: "headline", text: draft.headlines[0] ?? "", required: true });
    fields.push({ field: "body", text: draft.body, required: true });
  }

  return fields;
}

export async function generateOnBrandCopy(
  ctx: AuthenticatedContext,
  input: OnBrandCopyInput,
  deps?: {
    llmAdapter?: LlmAdapter;
    onProgress?: (msg: string) => Promise<void> | void;
  }
): Promise<{
  draft: CopyDraftPayload;
  validation: ValidationResult;
  attempts: number;
  usedConfirmedProfile: boolean;
}> {
  if (!ctx.activeWorkspace) {
    throw new Error("No active client workspace selected.");
  }

  const workspaceId = ctx.activeWorkspace.id;
  const framework = input.framework ?? "PAS";

  const { data: brandProfile } = await ctx.supabase
    .from("brand_profiles")
    .select("*")
    .eq("workspace_id", workspaceId)
    .maybeSingle();

  const knowledge = await searchClientKnowledge(ctx, {
    query: `${input.goal} ${input.offer} ${input.audience}`,
    limit: 5,
  });

  const systemPrompt = buildCopilotSystemPrompt({
    agencyName: ctx.agency.name,
    clientName: ctx.activeWorkspace.name,
    brandProfile,
    agencyBannedPhrases: ctx.agency.banned_phrases,
    workspaceBannedPhrasesOverride: ctx.activeWorkspace.banned_phrases_override,
  });

  const validationOpts = {
    agencyBannedPhrases: ctx.agency.banned_phrases,
    workspaceBannedPhrasesOverride: ctx.activeWorkspace.banned_phrases_override,
    wordsToAvoid: brandProfile?.words_to_avoid ?? [],
    approvedTerms: brandProfile?.words_to_use ?? [],
  };

  const llm = deps?.llmAdapter ?? getLlmAdapter();
  let lastDraft: CopyDraftPayload = {
    headlines: [],
    descriptions: [],
    primaryText: "",
    subject: "",
    body: "",
    cta: "",
    assumptionsAndPlaceholders: [],
  };
  let lastValidation: ValidationResult = {
    valid: false,
    hardFailures: [],
    guidanceWarnings: [],
    styleWarnings: [],
  };
  let feedback = "";

  for (let attempt = 1; attempt <= 3; attempt++) {
    await deps?.onProgress?.(
      attempt === 1
        ? `Drafting ${input.channel} copy using ${framework} framework...`
        : `Regenerating to fix ${lastValidation.hardFailures.length} limit/phrase failure(s) (attempt ${attempt}/3)...`
    );

    await assertQuotaAvailable(ctx.supabase, ctx.agency.id, llm.provider);

    const completion = await llm.complete({
      jsonMode: true,
      maxTokens: 1400,
      temperature: 0.4,
      messages: [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content: `Write ${input.channel} copy for ${ctx.activeWorkspace.name}.
Framework: ${framework}
Goal: ${input.goal}
Audience: ${input.audience}
Offer: ${input.offer}

Hard rules:
- Google RSA headlines MUST be <= 30 characters; descriptions MUST be <= 90 characters.
- LinkedIn post <= 3000 chars. Email subject ~50 chars. Meta primary text ~125 chars, headline ~40 chars.
- Every product claim, number, testimonial, and guarantee MUST come from the client material below or user input. Otherwise insert a visible placeholder like "[ADD PROOF: customer result]".
- Never use banned phrases.

Client material retrieved:
${knowledge.chunks.map((c) => c.content.slice(0, 400)).join("\n---\n") || "(No client documents uploaded yet.)"}

${feedback ? `PREVIOUS DRAFT FAILED VALIDATION — FIX THESE EXACT ISSUES WITHOUT TRUNCATING MID-WORD:\n${feedback}\n` : ""}
Return valid JSON:
{
  "headlines": string[],
  "descriptions": string[],
  "primaryText": string,
  "subject": string,
  "body": string,
  "cta": string,
  "assumptionsAndPlaceholders": string[]
}`,
        },
      ],
    });

    await recordQuotaUsage(ctx.supabase, ctx.agency.id, llm.provider, completion.tokensUsed);

    lastDraft = copyOutputSchema.parse(JSON.parse(completion.content));
    const fields = buildValidatableFieldsForChannel(input.channel, lastDraft);
    lastValidation = validateCopyFields(fields, validationOpts);

    if (lastValidation.valid) {
      return {
        draft: lastDraft,
        validation: lastValidation,
        attempts: attempt,
        usedConfirmedProfile: Boolean(brandProfile?.confirmed_at),
      };
    }

    feedback = lastValidation.hardFailures
      .map((f) => `- ${f.field}: ${f.message}`)
      .join("\n");
  }

  return {
    draft: lastDraft,
    validation: lastValidation,
    attempts: 3,
    usedConfirmedProfile: Boolean(brandProfile?.confirmed_at),
  };
}

export async function executeOnBrandCopyRun(
  ctx: AuthenticatedContext,
  runId: string,
  input: OnBrandCopyInput
): Promise<void> {
  if (!ctx.activeWorkspace) return;
  const workspaceId = ctx.activeWorkspace.id;
  const agencyId = ctx.agency.id;
  const emitter = new RunEventEmitter(ctx.supabase, agencyId, workspaceId, runId);

  try {
    await ctx.supabase
      .from("runs")
      .update({ status: "running", started_at: new Date().toISOString() })
      .eq("id", runId)
      .eq("workspace_id", workspaceId);

    const result = await generateOnBrandCopy(ctx, input, {
      onProgress: async (msg) => {
        if (!(await emitter.isCancelled())) {
          await emitter.emit("tool_progress", msg);
        }
      },
    });

    const { data: output } = await ctx.supabase
      .from("outputs")
      .insert({
        agency_id: agencyId,
        workspace_id: workspaceId,
        run_id: runId,
        type: `copy_${input.channel}`,
        title: `${input.channel.toUpperCase()} Copy: ${input.offer.slice(0, 60)}`,
        status: "draft",
        created_by: ctx.user.id,
      })
      .select("id")
      .single();

    if (output) {
      const { data: version } = await ctx.supabase
        .from("output_versions")
        .insert({
          agency_id: agencyId,
          workspace_id: workspaceId,
          output_id: output.id,
          version_number: 1,
          content_json: {
            kind: "on_brand_copy",
            channel: input.channel,
            framework: input.framework ?? "PAS",
            clientName: ctx.activeWorkspace.name,
            generatedAt: new Date().toISOString(),
            usedConfirmedProfile: result.usedConfirmedProfile,
            draft: result.draft,
          },
          validation_json: result.validation,
          created_by: ctx.user.id,
        })
        .select("id")
        .single();

      if (version) {
        await ctx.supabase
          .from("outputs")
          .update({ current_version_id: version.id })
          .eq("id", output.id)
          .eq("workspace_id", workspaceId);
      }

      await emitter.emit(
        "done",
        result.validation.valid
          ? "Copy draft validated and saved."
          : "Copy draft saved with validation warnings.",
        { outputId: output.id }
      );
    }

    await ctx.supabase
      .from("runs")
      .update({ status: "completed", completed_at: new Date().toISOString() })
      .eq("id", runId)
      .eq("workspace_id", workspaceId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Copy generation failed.";
    await emitter.emit("error", msg);
    await ctx.supabase
      .from("runs")
      .update({
        status: "failed",
        error_message: msg,
        completed_at: new Date().toISOString(),
      })
      .eq("id", runId)
      .eq("workspace_id", workspaceId);
    await emitter.emit("done", "Run failed.");
  }
}
