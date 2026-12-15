import { NextResponse } from "next/server";
import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";
import {
  extractDocumentText,
  inferFileType,
  type SupportedFileType,
} from "@/lib/documents/parser";
import { chunkText } from "@/lib/documents/chunker";
import { getEmbeddingAdapter } from "@/lib/adapters/embeddings";
import { recordQuotaUsage } from "@/lib/quota/tracker";
import { checkRateLimit } from "@/lib/security/rate-limit";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

export async function GET() {
  try {
    const ctx = await getAuthenticatedContext();
    if (!ctx.activeWorkspace) {
      return NextResponse.json({ documents: [] });
    }

    const { data, error } = await ctx.supabase
      .from("documents")
      .select("id, title, file_type, status, is_past_winner, created_at")
      .eq("workspace_id", ctx.activeWorkspace.id)
      .order("created_at", { ascending: false });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({
      workspaceName: ctx.activeWorkspace.name,
      documents: data ?? [],
    });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await getAuthenticatedContext();
    if (!ctx.activeWorkspace) {
      return NextResponse.json(
        { error: "Select or create a client workspace first." },
        { status: 400 }
      );
    }

    const rl = checkRateLimit(`doc-upload:${ctx.user.id}`, 20, 60_000);
    if (!rl.allowed) {
      return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 });
    }

    const contentType = request.headers.get("content-type") ?? "";
    let title = "";
    let fileType: SupportedFileType = "pasted";
    let buffer: Buffer;
    let isPastWinner = false;
    let fileNameForStorage: string | null = null;

    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      const rawTitle = form.get("title");
      isPastWinner = form.get("isPastWinner") === "true";

      if (!(file instanceof File)) {
        return NextResponse.json(
          { error: "File is required for multipart upload." },
          { status: 400 }
        );
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        return NextResponse.json(
          { error: "File exceeds 5 MB limit." },
          { status: 400 }
        );
      }

      const inferred = inferFileType(file.name);
      if (!inferred) {
        return NextResponse.json(
          { error: "Supported formats: PDF, DOCX, TXT, MD." },
          { status: 400 }
        );
      }

      fileType = inferred;
      title =
        typeof rawTitle === "string" && rawTitle.trim().length > 0
          ? rawTitle.trim()
          : file.name;
      fileNameForStorage = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      buffer = Buffer.from(await file.arrayBuffer());
    } else {
      const body = await request.json().catch(() => null);
      if (!body || typeof body.text !== "string" || !body.text.trim()) {
        return NextResponse.json(
          { error: "Text content is required." },
          { status: 400 }
        );
      }
      title =
        typeof body.title === "string" && body.title.trim()
          ? body.title.trim()
          : "Pasted client material";
      fileType = body.isPastWinner ? "winner" : "pasted";
      isPastWinner = Boolean(body.isPastWinner);
      buffer = Buffer.from(body.text, "utf8");
    }

    const rawText = await extractDocumentText(buffer, fileType);
    if (!rawText) {
      return NextResponse.json(
        { error: "No readable text could be extracted from this document." },
        { status: 400 }
      );
    }

    const workspaceId = ctx.activeWorkspace.id;
    const agencyId = ctx.agency.id;

    const { data: doc, error: docError } = await ctx.supabase
      .from("documents")
      .insert({
        agency_id: agencyId,
        workspace_id: workspaceId,
        title: title.slice(0, 200),
        file_type: fileType,
        raw_text: rawText.slice(0, 250_000),
        status: "ready",
        is_past_winner: isPastWinner,
        created_by: ctx.user.id,
      })
      .select("id, title, file_type, status, is_past_winner, created_at")
      .single();

    if (docError || !doc) {
      return NextResponse.json(
        { error: docError?.message ?? "Failed to save document." },
        { status: 400 }
      );
    }

    // Best-effort storage upload (scoped strictly by agency_id/workspace_id/doc_id)
    if (fileNameForStorage) {
      const storagePath = `${agencyId}/${workspaceId}/${doc.id}/${fileNameForStorage}`;
      const { error: uploadErr } = await ctx.supabase.storage
        .from("client-documents")
        .upload(storagePath, buffer, { upsert: false });

      if (!uploadErr) {
        await ctx.supabase
          .from("documents")
          .update({ storage_path: storagePath })
          .eq("id", doc.id)
          .eq("workspace_id", workspaceId);
      }
    }

    // Chunk & optionally embed
    const chunks = chunkText(rawText);
    let embeddings: number[][] | null = null;
    const embedder = getEmbeddingAdapter();

    if (embedder && chunks.length > 0) {
      try {
        embeddings = await embedder.embed(chunks.map((c) => c.content));
        // Record approximate Cloudflare Workers AI neuron usage
        await recordQuotaUsage(
          ctx.supabase,
          agencyId,
          "cloudflare_ai",
          chunks.length * 15
        );
      } catch {
        // Fallback gracefully: store chunks without embeddings so lexical retrieval still works
        embeddings = null;
      }
    }

    if (chunks.length > 0) {
      const rows = chunks.map((c, idx) => ({
        agency_id: agencyId,
        workspace_id: workspaceId,
        document_id: doc.id,
        chunk_index: c.index,
        content: c.content,
        embedding:
          embeddings && embeddings[idx]
            ? `[${embeddings[idx].join(",")}]`
            : null,
      }));

      const { error: chunkErr } = await ctx.supabase
        .from("document_chunks")
        .insert(rows);

      if (chunkErr) {
        return NextResponse.json(
          { error: `Document saved, but chunking failed: ${chunkErr.message}` },
          { status: 500 }
        );
      }
    }

    return NextResponse.json(
      {
        document: doc,
        chunkCount: chunks.length,
        embedded: Boolean(embeddings),
      },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const msg = err instanceof Error ? err.message : "Upload failed";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
