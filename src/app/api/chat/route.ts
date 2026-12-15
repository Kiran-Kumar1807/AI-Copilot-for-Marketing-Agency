import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";
import { searchClientKnowledge } from "@/lib/tools/search-client-knowledge";
import { getLlmAdapter, LlmUnavailableError } from "@/lib/adapters/llm";
import {
  assertQuotaAvailable,
  QuotaExhaustedError,
  recordQuotaUsage,
} from "@/lib/quota/tracker";
import { buildCopilotSystemPrompt } from "@/lib/prompts/system-prompt";
import { checkRateLimit } from "@/lib/security/rate-limit";

const chatSchema = z.object({
  message: z.string().min(1).max(4000),
  conversationId: z.string().uuid().optional(),
});

export async function POST(request: Request) {
  try {
    const ctx = await getAuthenticatedContext();
    if (!ctx.activeWorkspace) {
      return NextResponse.json(
        { error: "Select a client workspace first." },
        { status: 400 }
      );
    }

    const rl = checkRateLimit(`chat:${ctx.user.id}`, 30, 60_000);
    if (!rl.allowed) {
      return NextResponse.json({ error: "Rate limit exceeded." }, { status: 429 });
    }

    const body = await request.json().catch(() => null);
    const parsed = chatSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Message is required." }, { status: 400 });
    }

    const workspaceId = ctx.activeWorkspace.id;
    let conversationId = parsed.data.conversationId;

    if (!conversationId) {
      const { data: conv } = await ctx.supabase
        .from("conversations")
        .insert({
          agency_id: ctx.agency.id,
          workspace_id: workspaceId,
          user_id: ctx.user.id,
          title: parsed.data.message.slice(0, 60),
        })
        .select("id")
        .single();
      conversationId = conv?.id;
    }

    if (conversationId) {
      await ctx.supabase.from("messages").insert({
        agency_id: ctx.agency.id,
        workspace_id: workspaceId,
        conversation_id: conversationId,
        role: "user",
        content: parsed.data.message,
      });
    }

    const knowledge = await searchClientKnowledge(ctx, {
      query: parsed.data.message,
      limit: 5,
    });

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

    const llm = getLlmAdapter();
    await assertQuotaAvailable(ctx.supabase, ctx.agency.id, llm.provider);

    const completion = await llm.complete({
      maxTokens: 1000,
      temperature: 0.3,
      messages: [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content: `Client knowledge retrieved for ${ctx.activeWorkspace.name}:
${knowledge.chunks.map((c) => c.content.slice(0, 400)).join("\n---\n") || "(No matching client documents found.)"}

User request:
${parsed.data.message}`,
        },
      ],
    });

    await recordQuotaUsage(
      ctx.supabase,
      ctx.agency.id,
      llm.provider,
      completion.tokensUsed
    );

    if (conversationId) {
      await ctx.supabase.from("messages").insert({
        agency_id: ctx.agency.id,
        workspace_id: workspaceId,
        conversation_id: conversationId,
        role: "assistant",
        content: completion.content,
      });
    }

    return NextResponse.json({
      conversationId,
      reply: completion.content,
      workspaceName: ctx.activeWorkspace.name,
      chunksUsed: knowledge.chunks.length,
    });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof QuotaExhaustedError || err instanceof LlmUnavailableError) {
      return NextResponse.json({ error: err.message }, { status: 503 });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
