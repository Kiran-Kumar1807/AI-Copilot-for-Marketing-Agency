import type { AuthenticatedContext } from "@/lib/supabase/workspace-context";
import { getEmbeddingAdapter } from "@/lib/adapters/embeddings";
import { recordQuotaUsage } from "@/lib/quota/tracker";

export interface KnowledgeSearchInput {
  query: string;
  limit?: number;
}

export interface KnowledgeChunkMatch {
  id: string;
  documentId: string;
  content: string;
  similarity: number | null;
}

export interface KnowledgeSearchResult {
  workspaceName: string;
  retrievalMode: "vector" | "lexical";
  chunks: KnowledgeChunkMatch[];
}

/**
 * Retrieves client knowledge strictly from the server-resolved active workspace.
 * Never accepts workspaceId as an argument.
 */
export async function searchClientKnowledge(
  ctx: AuthenticatedContext,
  input: KnowledgeSearchInput
): Promise<KnowledgeSearchResult> {
  if (!ctx.activeWorkspace) {
    throw new Error("No active client workspace selected.");
  }

  const workspaceId = ctx.activeWorkspace.id;
  const workspaceName = ctx.activeWorkspace.name;
  const query = input.query.trim();
  const limit = Math.min(Math.max(input.limit ?? 6, 1), 20);

  if (!query) {
    return { workspaceName, retrievalMode: "lexical", chunks: [] };
  }

  const embedder = getEmbeddingAdapter();
  if (embedder) {
    try {
      const [queryEmbedding] = await embedder.embed([query]);
      if (queryEmbedding && queryEmbedding.length > 0) {
        await recordQuotaUsage(ctx.supabase, ctx.agency.id, "cloudflare_ai", 15);
        const { data, error } = await ctx.supabase.rpc("match_document_chunks", {
          p_workspace_id: workspaceId,
          p_query_embedding: `[${queryEmbedding.join(",")}]`,
          p_match_count: limit,
        });

        if (!error && Array.isArray(data) && data.length > 0) {
          return {
            workspaceName,
            retrievalMode: "vector",
            chunks: data.map(
              (row: {
                id: string;
                document_id: string;
                content: string;
                similarity: number;
              }) => ({
                id: row.id,
                documentId: row.document_id,
                content: row.content,
                similarity: row.similarity,
              })
            ),
          };
        }
      }
    } catch {
      // Fall back to workspace-scoped lexical search below
    }
  }

  // Lexical fallback: strictly scoped to workspaceId
  const terms = query
    .split(/\s+/)
    .map((t) => t.replace(/[%_,()]/g, "").trim())
    .filter((t) => t.length >= 2)
    .slice(0, 5);

  let dbQuery = ctx.supabase
    .from("document_chunks")
    .select("id, document_id, content")
    .eq("workspace_id", workspaceId)
    .limit(limit);

  if (terms.length > 0) {
    const orFilter = terms.map((t) => `content.ilike.%${t}%`).join(",");
    dbQuery = dbQuery.or(orFilter);
  }

  const { data: lexicalRows, error: lexError } = await dbQuery;
  if (lexError) {
    throw new Error(`Knowledge search failed: ${lexError.message}`);
  }

  return {
    workspaceName,
    retrievalMode: "lexical",
    chunks: (lexicalRows ?? []).map(
      (row: { id: string; document_id: string; content: string }) => ({
        id: row.id,
        documentId: row.document_id,
        content: row.content,
        similarity: null,
      })
    ),
  };
}
