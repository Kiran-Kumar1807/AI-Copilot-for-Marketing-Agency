import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { checkRateLimit } from "@/lib/security/rate-limit";

// Mock next/headers cookies and supabase server client for unit testing
const mockCookieGet = vi.fn();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: mockCookieGet,
    getAll: () => [],
    set: vi.fn(),
  }),
}));

const mockGetUser = vi.fn();
const mockFrom = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: { getUser: mockGetUser },
    from: mockFrom,
  }),
}));

import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";

function makeChain(result: { data: unknown; error: unknown }) {
  const chain: Record<string, unknown> = {};
  const fn = () => chain;
  chain.select = fn;
  chain.eq = fn;
  chain.order = fn;
  chain.limit = async () => result;
  chain.single = async () => result;
  // Also allow awaiting directly after order()
  chain.then = (resolve: (val: unknown) => void) => resolve(result);
  return chain;
}

describe("Phase 1: Workspace Isolation & Auth Guards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCookieGet.mockReturnValue(undefined);
  });

  it("rejects unauthenticated users with AuthError", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(getAuthenticatedContext()).rejects.toBeInstanceOf(AuthError);
  });

  it("rejects authenticated users without an invite-backed membership", async () => {
    mockGetUser.mockResolvedValue({
      data: { user: { id: "user-1", email: "stranger@example.com" } },
      error: null,
    });
    mockFrom.mockImplementation((table: string) => {
      if (table === "memberships") {
        return makeChain({ data: [], error: null });
      }
      return makeChain({ data: null, error: null });
    });

    await expect(getAuthenticatedContext()).rejects.toBeInstanceOf(
      WorkspaceAccessError
    );
  });

  it("blocks access when requesting a client workspace outside membership", async () => {
    const clientAId = "11111111-1111-1111-1111-111111111111";
    const clientBId = "22222222-2222-2222-2222-222222222222";

    mockGetUser.mockResolvedValue({
      data: { user: { id: "user-1", email: "seo@agency.com" } },
      error: null,
    });

    mockFrom.mockImplementation((table: string) => {
      if (table === "memberships") {
        return makeChain({
          data: [
            {
              id: "mem-1",
              agency_id: "agency-1",
              user_id: "user-1",
              role: "strategist",
              workspace_ids: [clientAId],
            },
          ],
          error: null,
        });
      }
      if (table === "agencies") {
        return makeChain({
          data: { id: "agency-1", name: "Test Agency", banned_phrases: [] },
          error: null,
        });
      }
      if (table === "workspaces") {
        return makeChain({
          data: [
            {
              id: clientAId,
              agency_id: "agency-1",
              name: "Client A",
              domain: "clienta.com",
              default_country: "us",
              default_language: "en",
              banned_phrases_override: [],
            },
          ],
          error: null,
        });
      }
      return makeChain({ data: null, error: null });
    });

    await expect(getAuthenticatedContext(clientBId)).rejects.toBeInstanceOf(
      WorkspaceAccessError
    );

    const validCtx = await getAuthenticatedContext(clientAId);
    expect(validCtx.activeWorkspace?.id).toBe(clientAId);
    expect(validCtx.activeWorkspace?.name).toBe("Client A");
  });

  it("enforces per-user rate limits", () => {
    const key = `test-rl-${Date.now()}`;
    expect(checkRateLimit(key, 2, 60_000).allowed).toBe(true);
    expect(checkRateLimit(key, 2, 60_000).allowed).toBe(true);
    expect(checkRateLimit(key, 2, 60_000).allowed).toBe(false);
  });
});

describe("Phase 1: SQL Schema & RLS Policy Completeness", () => {
  const sql = fs.readFileSync(
    path.resolve(process.cwd(), "supabase/migrations/0001_initial_schema.sql"),
    "utf8"
  );

  const clientTables = [
    "documents",
    "document_chunks",
    "brand_profiles",
    "conversations",
    "messages",
    "runs",
    "run_events",
    "sources",
    "outputs",
    "output_versions",
    "approvals",
    "search_cache",
  ];

  it("enables RLS on all core and client-owned tables", () => {
    for (const table of [
      "agencies",
      "users",
      "memberships",
      "invites",
      "workspaces",
      "quota_usage",
      ...clientTables,
    ]) {
      expect(sql).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`);
    }
  });

  it("applies has_workspace_access(workspace_id) isolation policy to every client table", () => {
    for (const table of clientTables) {
      expect(sql).toContain(`ON public.${table}`);
      expect(sql).toContain("public.has_workspace_access(workspace_id)");
    }
  });

  it("filters vector search inside SQL by workspace_id and has_workspace_access", () => {
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.match_document_chunks");
    expect(sql).toContain("WHERE dc.workspace_id = p_workspace_id");
    expect(sql).toContain("AND public.has_workspace_access(p_workspace_id)");
  });
});
