import { cookies } from "next/headers";
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "./server";

export const ACTIVE_WORKSPACE_COOKIE = "copilot_active_workspace_id";

export class AuthError extends Error {
  readonly status = 401;
  constructor(message = "Authentication required") {
    super(message);
    this.name = "AuthError";
  }
}

export class WorkspaceAccessError extends Error {
  readonly status = 403;
  constructor(message = "Workspace access denied") {
    super(message);
    this.name = "WorkspaceAccessError";
  }
}

export interface WorkspaceRow {
  id: string;
  agency_id: string;
  name: string;
  domain: string | null;
  default_country: string;
  default_language: string;
  banned_phrases_override: string[];
}

export interface MembershipRow {
  id: string;
  agency_id: string;
  user_id: string;
  role: "admin" | "strategist" | "copywriter";
  workspace_ids: string[];
}

export interface AgencyRow {
  id: string;
  name: string;
  banned_phrases: string[];
}

export interface AuthenticatedContext {
  supabase: SupabaseClient;
  user: User;
  membership: MembershipRow;
  agency: AgencyRow;
  workspaces: WorkspaceRow[];
  activeWorkspace: WorkspaceRow | null;
}

/**
 * Resolves the authenticated user, agency membership, and accessible workspaces
 * strictly through the user's RLS-enforced Supabase session.
 * Never trusts client-supplied or model-supplied workspace IDs without checking membership.
 */
export async function getAuthenticatedContext(
  requestedWorkspaceId?: string | null
): Promise<AuthenticatedContext> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    throw new AuthError("You must be signed in.");
  }

  const { data: memberships, error: memError } = await supabase
    .from("memberships")
    .select("id, agency_id, user_id, role, workspace_ids")
    .eq("user_id", user.id)
    .limit(1);

  if (memError || !memberships || memberships.length === 0) {
    throw new WorkspaceAccessError(
      "No active agency membership found. Sign-up is invite-only."
    );
  }

  const membership = memberships[0] as MembershipRow;

  const { data: agency, error: agencyError } = await supabase
    .from("agencies")
    .select("id, name, banned_phrases")
    .eq("id", membership.agency_id)
    .single();

  if (agencyError || !agency) {
    throw new WorkspaceAccessError("Agency record not accessible.");
  }

  const { data: workspaces, error: wsError } = await supabase
    .from("workspaces")
    .select(
      "id, agency_id, name, domain, default_country, default_language, banned_phrases_override"
    )
    .order("name", { ascending: true });

  if (wsError) {
    throw new WorkspaceAccessError("Unable to load workspaces.");
  }

  const accessibleWorkspaces = (workspaces ?? []) as WorkspaceRow[];
  const cookieStore = await cookies();
  const candidateId =
    requestedWorkspaceId ?? cookieStore.get(ACTIVE_WORKSPACE_COOKIE)?.value ?? null;

  let activeWorkspace: WorkspaceRow | null = null;
  if (candidateId) {
    activeWorkspace =
      accessibleWorkspaces.find((w) => w.id === candidateId) ?? null;
    if (!activeWorkspace && requestedWorkspaceId) {
      throw new WorkspaceAccessError(
        "Requested workspace is outside your access boundary."
      );
    }
  }

  if (!activeWorkspace && accessibleWorkspaces.length > 0) {
    activeWorkspace = accessibleWorkspaces[0];
  }

  // Create a request-independent RLS-scoped client using the user's JWT
  // so background jobs (runs/SSE) never fail on out-of-scope cookies().
  let scopedClient = supabase;
  if (typeof supabase.auth.getSession === "function") {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (session?.access_token && url && anonKey) {
      scopedClient = createClient(new URL(url).origin, anonKey, {
        auth: { autoRefreshToken: false, persistSession: false },
        global: {
          headers: { Authorization: `Bearer ${session.access_token}` },
        },
      });
    }
  }

  return {
    supabase: scopedClient,
    user,
    membership,
    agency: agency as AgencyRow,
    workspaces: accessibleWorkspaces,
    activeWorkspace,
  };
}
