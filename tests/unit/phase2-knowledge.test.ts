import { describe, it, expect, vi, beforeEach } from "vitest";
import { chunkText } from "@/lib/documents/chunker";
import { extractDocumentText, inferFileType } from "@/lib/documents/parser";
import { searchClientKnowledge } from "@/lib/tools/search-client-knowledge";
import type { AuthenticatedContext } from "@/lib/supabase/workspace-context";

describe("Phase 2: Document Parsing & Chunking", () => {
  it("infers supported file types and rejects unsupported extensions", () => {
    expect(inferFileType("brand.pdf")).toBe("pdf");
    expect(inferFileType("icp.docx")).toBe("docx");
    expect(inferFileType("notes.txt")).toBe("txt");
    expect(inferFileType("guide.md")).toBe("md");
    expect(inferFileType("image.png")).toBeNull();
  });

  it("extracts UTF-8 text for txt, md, and pasted formats", async () => {
    const text = await extractDocumentText(
      Buffer.from("Line 1\r\nLine 2  "),
      "md"
    );
    expect(text).toBe("Line 1\nLine 2");
  });

  it("chunks long documents with overlap and preserves short ones", () => {
    expect(chunkText("Short note.")).toEqual([
      { index: 0, content: "Short note." },
    ]);
    expect(chunkText("   ")).toEqual([]);

    const longText = Array.from({ length: 30 }, (_, i) =>
      `Paragraph ${i}: Acme Robotics builds warehouse cobots with 99.4% uptime.`
    ).join("\n\n");

    const chunks = chunkText(longText, 400, 80);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks[0].index).toBe(0);
    expect(chunks[1].index).toBe(1);
    for (const c of chunks) {
      expect(c.content.length).toBeLessThanOrEqual(450);
    }
  });
});

describe("Phase 2: Cross-Client Knowledge Isolation (Acceptance Test #1)", () => {
  const SECRET_PHRASE = "ORCHID-VAULT-7741-CLIENT-A-ONLY";
  const clientAId = "aaaa1111-1111-1111-1111-111111111111";
  const clientBId = "bbbb2222-2222-2222-2222-222222222222";

  const storedChunks = [
    {
      id: "chunk-a1",
      workspace_id: clientAId,
      document_id: "doc-a1",
      content: `Confidential proof point: ${SECRET_PHRASE}`,
    },
    {
      id: "chunk-b1",
      workspace_id: clientBId,
      document_id: "doc-b1",
      content: "Client B sells organic dog treats in Portland.",
    },
  ];

  function makeScopedCtx(activeWorkspaceId: string, activeName: string): AuthenticatedContext {
    let filteredWorkspaceId: string | null = null;

    const queryBuilder = {
      select: () => queryBuilder,
      eq: (col: string, val: string) => {
        if (col === "workspace_id") filteredWorkspaceId = val;
        return queryBuilder;
      },
      limit: () => queryBuilder,
      or: () => queryBuilder,
      then: (resolve: (res: { data: unknown[]; error: null }) => void) => {
        const rows = storedChunks.filter(
          (c) => c.workspace_id === filteredWorkspaceId
        );
        resolve({ data: rows, error: null });
      },
    };

    return {
      supabase: {
        from: () => queryBuilder,
        rpc: vi.fn(),
      } as unknown as AuthenticatedContext["supabase"],
      user: { id: "user-1" } as AuthenticatedContext["user"],
      membership: {
        id: "mem-1",
        agency_id: "agency-1",
        user_id: "user-1",
        role: "strategist",
        workspace_ids: [clientAId, clientBId],
      },
      agency: { id: "agency-1", name: "Agency", banned_phrases: [] },
      workspaces: [],
      activeWorkspace: {
        id: activeWorkspaceId,
        agency_id: "agency-1",
        name: activeName,
        domain: null,
        default_country: "us",
        default_language: "en",
        banned_phrases_override: [],
      },
    };
  }

  beforeEach(() => {
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    delete process.env.CLOUDFLARE_API_TOKEN;
  });

  it("never returns Client A secret phrase when querying inside Client B", async () => {
    const ctxB = makeScopedCtx(clientBId, "Client B");
    const resultB = await searchClientKnowledge(ctxB, {
      query: SECRET_PHRASE,
    });

    expect(resultB.workspaceName).toBe("Client B");
    const serialized = JSON.stringify(resultB.chunks);
    expect(serialized).not.toContain(SECRET_PHRASE);
  });

  it("returns Client A secret phrase only when active workspace is Client A", async () => {
    const ctxA = makeScopedCtx(clientAId, "Client A");
    const resultA = await searchClientKnowledge(ctxA, {
      query: SECRET_PHRASE,
    });

    expect(resultA.workspaceName).toBe("Client A");
    expect(JSON.stringify(resultA.chunks)).toContain(SECRET_PHRASE);
  });
});
