import { z } from "zod";
import type { AuthenticatedContext } from "@/lib/supabase/workspace-context";
import { RunEventEmitter } from "@/lib/queue/run-manager";
import { getLlmAdapter, type LlmAdapter } from "@/lib/adapters/llm";
import { assertQuotaAvailable, recordQuotaUsage } from "@/lib/quota/tracker";
import { buildCopilotSystemPrompt } from "@/lib/prompts/system-prompt";
import {
  validateCopyFields,
  type ValidatableField,
  type ValidationResult,
} from "@/lib/validators/copy-validator";

export const campaignPackageSchema = z.object({
  angles: z
    .array(
      z.object({
        angleName: z.string(),
        painOrBenefit: z.string(),
        googleRsa: z.object({
          headlines: z.array(z.string()).default([]),
          descriptions: z.array(z.string()).default([]),
        }),
        metaAd: z.object({
          primaryText: z.string(),
          headline: z.string(),
        }),
        linkedinPost: z.string(),
        email: z.object({
          subject: z.string(),
          body: z.string(),
        }),
        newsletterBlurb: z.string(),
      })
    )
    .default([]),
});

export type CampaignPackage = z.infer<typeof campaignPackageSchema>;

export function validateCampaignPackage(
  pkg: CampaignPackage,
  options: Parameters<typeof validateCopyFields>[1]
): ValidationResult {
  const fields: ValidatableField[] = [];
  pkg.angles.forEach((angle, idx) => {
    const prefix = `angle_${idx + 1}`;
    angle.googleRsa.headlines.forEach((h, hi) =>
      fields.push({
        field: `${prefix}.google_headline_${hi + 1}`,
        text: h,
        limitKey: "google_rsa_headline",
      })
    );
    angle.googleRsa.descriptions.forEach((d, di) =>
      fields.push({
        field: `${prefix}.google_desc_${di + 1}`,
        text: d,
        limitKey: "google_rsa_description",
      })
    );
    fields.push({
      field: `${prefix}.meta_primary`,
      text: angle.metaAd.primaryText,
      limitKey: "meta_primary_text",
    });
    fields.push({
      field: `${prefix}.meta_headline`,
      text: angle.metaAd.headline,
      limitKey: "meta_headline",
    });
    fields.push({
      field: `${prefix}.linkedin`,
      text: angle.linkedinPost,
      limitKey: "linkedin_post",
    });
    fields.push({
      field: `${prefix}.email_subject`,
      text: angle.email.subject,
      limitKey: "email_subject",
    });
    fields.push({ field: `${prefix}.email_body`, text: angle.email.body });
    fields.push({ field: `${prefix}.newsletter`, text: angle.newsletterBlurb });
  });

  return validateCopyFields(fields, options);
}

export async function generateCampaignMultiplier(
  ctx: AuthenticatedContext,
  sourceText: string,
  deps?: {
    llmAdapter?: LlmAdapter;
    onProgress?: (msg: string) => Promise<void> | void;
  }
): Promise<{ package: CampaignPackage; validation: ValidationResult }> {
  if (!ctx.activeWorkspace) {
    throw new Error("No active client workspace selected.");
  }

  const workspaceId = ctx.activeWorkspace.id;
  const { data: brandProfile } = await ctx.supabase
    .from("brand_profiles")
    .select("*")
    .eq("workspace_id", workspaceId)
    .maybeSingle();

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
  let lastPkg: CampaignPackage = { angles: [] };
  let lastValidation: ValidationResult = {
    valid: false,
    hardFailures: [],
    guidanceWarnings: [],
    styleWarnings: [],
  };
  let feedback = "";

  for (let attempt = 1; attempt <= 2; attempt++) {
    await deps?.onProgress?.(
      attempt === 1
        ? "Multiplying source asset into 3 distinct campaign angles..."
        : "Regenerating campaign assets to fix limit/phrase violations..."
    );

    await assertQuotaAvailable(ctx.supabase, ctx.agency.id, llm.provider);

    const completion = await llm.complete({
      jsonMode: true,
      maxTokens: 2800,
      temperature: 0.4,
      messages: [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content: `Turn this approved client asset into 3 distinct campaign angles (different pains, benefits, or proof — NOT reworded duplicates).
Each angle must include:
- googleRsa: 3 headlines (<=30 chars each) and 2 descriptions (<=90 chars each)
- metaAd: primaryText (~125 chars) and headline (~40 chars)
- linkedinPost (<=3000 chars)
- email: subject (~50 chars) and body
- newsletterBlurb
Insert "[ADD PROOF: ...]" for any missing proof/stat. Never use banned phrases.

${feedback ? `FIX THESE VALIDATION FAILURES:\n${feedback}\n` : ""}
Source asset:
${sourceText.slice(0, 6000)}

Return valid JSON:
{
  "angles": [
    {
      "angleName": string,
      "painOrBenefit": string,
      "googleRsa": { "headlines": string[], "descriptions": string[] },
      "metaAd": { "primaryText": string, "headline": string },
      "linkedinPost": string,
      "email": { "subject": string, "body": string },
      "newsletterBlurb": string
    }
  ]
}`,
        },
      ],
    });

    await recordQuotaUsage(ctx.supabase, ctx.agency.id, llm.provider, completion.tokensUsed);

    lastPkg = campaignPackageSchema.parse(JSON.parse(completion.content));
    lastValidation = validateCampaignPackage(lastPkg, validationOpts);
    if (lastValidation.valid) {
      return { package: lastPkg, validation: lastValidation };
    }

    feedback = lastValidation.hardFailures
      .map((f) => `- ${f.field}: ${f.message}`)
      .join("\n");
  }

  return { package: lastPkg, validation: lastValidation };
}

export async function executeCampaignMultiplierRun(
  ctx: AuthenticatedContext,
  runId: string,
  input: { sourceOutputId?: string; sourceText?: string }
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

    let sourceText = input.sourceText?.trim() ?? "";

    if (input.sourceOutputId) {
      const { data: out } = await ctx.supabase
        .from("outputs")
        .select("title, current_version_id")
        .eq("id", input.sourceOutputId)
        .eq("workspace_id", workspaceId)
        .maybeSingle();

      if (out?.current_version_id) {
        const { data: ver } = await ctx.supabase
          .from("output_versions")
          .select("content_json")
          .eq("id", out.current_version_id)
          .eq("workspace_id", workspaceId)
          .single();
        if (ver?.content_json) {
          sourceText = JSON.stringify(ver.content_json);
        }
      }
    }

    if (!sourceText) {
      throw new Error("Provide source text or select an existing brief/asset.");
    }

    const result = await generateCampaignMultiplier(ctx, sourceText, {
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
        type: "campaign_pack",
        title: `Campaign Pack (${result.package.angles.length} angles)`,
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
            kind: "campaign_pack",
            clientName: ctx.activeWorkspace.name,
            generatedAt: new Date().toISOString(),
            package: result.package,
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

      await emitter.emit("done", "Campaign multiplier pack saved as Draft.", {
        outputId: output.id,
      });
    }

    await ctx.supabase
      .from("runs")
      .update({ status: "completed", completed_at: new Date().toISOString() })
      .eq("id", runId)
      .eq("workspace_id", workspaceId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Campaign multiplier failed.";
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
