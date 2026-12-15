-- Phase 1: Core schema, pgvector, invite-only auth helpers, and strict workspace RLS.
-- Run this in Supabase SQL Editor or via `supabase db push`.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "vector";

-- 1. Agencies
CREATE TABLE IF NOT EXISTS public.agencies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  banned_phrases text[] NOT NULL DEFAULT ARRAY[
    'unlock', 'unleash', 'elevate', 'supercharge', 'revolutionize',
    'game-changer', 'seamless', 'cutting-edge', 'robust', 'leverage',
    'delve', 'in today''s fast-paced world', 'look no further',
    'take it to the next level', 'it''s not just'
  ],
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Users (mirrors auth.users)
CREATE TABLE IF NOT EXISTS public.users (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL UNIQUE,
  full_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 3. Memberships
CREATE TABLE IF NOT EXISTS public.memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('admin', 'strategist', 'copywriter')),
  workspace_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (agency_id, user_id)
);

-- Invite-only access table
CREATE TABLE IF NOT EXISTS public.invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'strategist', 'copywriter')),
  workspace_ids uuid[] NOT NULL DEFAULT '{}',
  invited_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (agency_id, email)
);

-- 4. Workspaces (one per client)
CREATE TABLE IF NOT EXISTS public.workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  name text NOT NULL,
  domain text,
  default_country text NOT NULL DEFAULT 'us',
  default_language text NOT NULL DEFAULT 'en',
  banned_phrases_override text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 5. Documents
CREATE TABLE IF NOT EXISTS public.documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  title text NOT NULL,
  file_type text NOT NULL CHECK (file_type IN ('pdf', 'docx', 'txt', 'md', 'pasted', 'winner')),
  storage_path text,
  raw_text text,
  status text NOT NULL DEFAULT 'ready' CHECK (status IN ('processing', 'ready', 'failed')),
  is_past_winner boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 6. Document chunks (pgvector)
CREATE TABLE IF NOT EXISTS public.document_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE,
  chunk_index int NOT NULL,
  content text NOT NULL,
  embedding vector(768),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_document_chunks_workspace_id
  ON public.document_chunks(workspace_id);

-- 7. Brand profiles
CREATE TABLE IF NOT EXISTS public.brand_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL UNIQUE REFERENCES public.workspaces(id) ON DELETE CASCADE,
  voice_traits text[] NOT NULL DEFAULT '{}',
  words_to_use text[] NOT NULL DEFAULT '{}',
  words_to_avoid text[] NOT NULL DEFAULT '{}',
  audience text NOT NULL DEFAULT '',
  pains text[] NOT NULL DEFAULT '{}',
  offers text[] NOT NULL DEFAULT '{}',
  proof_points text[] NOT NULL DEFAULT '{}',
  legal_restrictions text[] NOT NULL DEFAULT '{}',
  confirmed_at timestamptz,
  confirmed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 8. Conversations
CREATE TABLE IF NOT EXISTS public.conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'New session',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 9. Messages
CREATE TABLE IF NOT EXISTS public.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 10. Runs (Postgres-backed job queue)
CREATE TABLE IF NOT EXISTS public.runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  conversation_id uuid REFERENCES public.conversations(id) ON DELETE SET NULL,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('url_audit', 'competitor_gap', 'content_brief', 'on_brand_copy', 'campaign_multiplier', 'brand_extract')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled', 'incomplete')),
  input_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  checkpoint_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  usage_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_runs_status_created ON public.runs(status, created_at);

-- 11. Run events (SSE progress stream)
CREATE TABLE IF NOT EXISTS public.run_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES public.runs(id) ON DELETE CASCADE,
  seq int NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('status', 'tool_start', 'tool_progress', 'tool_result', 'warning', 'error', 'done')),
  message text NOT NULL,
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, seq)
);

-- 12. Sources
CREATE TABLE IF NOT EXISTS public.sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  run_id uuid REFERENCES public.runs(id) ON DELETE SET NULL,
  url text NOT NULL,
  source_type text NOT NULL CHECK (source_type IN ('webpage', 'serp', 'pagespeed', 'document')),
  status text NOT NULL CHECK (status IN ('ok', 'blocked', 'timeout', 'error')),
  title text,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 13. Outputs
CREATE TABLE IF NOT EXISTS public.outputs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  run_id uuid REFERENCES public.runs(id) ON DELETE SET NULL,
  type text NOT NULL,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'changes_requested', 'approved')),
  current_version_id uuid,
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 14. Output versions
CREATE TABLE IF NOT EXISTS public.output_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  output_id uuid NOT NULL REFERENCES public.outputs(id) ON DELETE CASCADE,
  version_number int NOT NULL,
  content_json jsonb NOT NULL,
  validation_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (output_id, version_number)
);

-- 15. Approvals
CREATE TABLE IF NOT EXISTS public.approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  output_id uuid NOT NULL REFERENCES public.outputs(id) ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES public.output_versions(id) ON DELETE CASCADE,
  decision text NOT NULL CHECK (decision IN ('approved', 'changes_requested')),
  notes text,
  decided_by uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 16. Workspace-scoped 24h SERP cache
CREATE TABLE IF NOT EXISTS public.search_cache (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  cache_key text NOT NULL,
  provider text NOT NULL,
  query_json jsonb NOT NULL,
  results_json jsonb NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  UNIQUE (workspace_id, cache_key)
);

-- 17. Quota usage tracking
CREATE TABLE IF NOT EXISTS public.quota_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  provider text NOT NULL,
  metric text NOT NULL,
  period_key text NOT NULL,
  used_amount bigint NOT NULL DEFAULT 0,
  limit_amount bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (agency_id, provider, metric, period_key)
);

-- ============================================================================
-- Security & Isolation Helper Functions
-- ============================================================================

CREATE OR REPLACE FUNCTION public.is_agency_member(target_agency_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.memberships m
    WHERE m.agency_id = target_agency_id
      AND m.user_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.is_agency_admin(target_agency_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.memberships m
    WHERE m.agency_id = target_agency_id
      AND m.user_id = auth.uid()
      AND m.role = 'admin'
  );
$$;

CREATE OR REPLACE FUNCTION public.has_workspace_access(target_workspace_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.workspaces w
    JOIN public.memberships m ON m.agency_id = w.agency_id
    WHERE w.id = target_workspace_id
      AND m.user_id = auth.uid()
      AND (
        m.role = 'admin'
        OR target_workspace_id = ANY(m.workspace_ids)
      )
  );
$$;

-- Vector search strictly filtered by workspace_id inside SQL
CREATE OR REPLACE FUNCTION public.match_document_chunks(
  p_workspace_id uuid,
  p_query_embedding vector(768),
  p_match_count int DEFAULT 6
)
RETURNS TABLE (
  id uuid,
  document_id uuid,
  content text,
  similarity float
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT
    dc.id,
    dc.document_id,
    dc.content,
    1 - (dc.embedding <=> p_query_embedding) AS similarity
  FROM public.document_chunks dc
  WHERE dc.workspace_id = p_workspace_id
    AND public.has_workspace_access(p_workspace_id)
    AND dc.embedding IS NOT NULL
  ORDER BY dc.embedding <=> p_query_embedding
  LIMIT LEAST(GREATEST(p_match_count, 1), 20);
$$;

-- ============================================================================
-- Enable Row-Level Security on ALL tables
-- ============================================================================

ALTER TABLE public.agencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brand_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.run_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.outputs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.output_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.search_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quota_usage ENABLE ROW LEVEL SECURITY;

-- Agencies policies
DROP POLICY IF EXISTS agencies_select ON public.agencies;
CREATE POLICY agencies_select ON public.agencies
  FOR SELECT USING (public.is_agency_member(id));
DROP POLICY IF EXISTS agencies_update ON public.agencies;
CREATE POLICY agencies_update ON public.agencies
  FOR UPDATE USING (public.is_agency_admin(id));

-- Users policies
DROP POLICY IF EXISTS users_select_self ON public.users;
CREATE POLICY users_select_self ON public.users
  FOR SELECT USING (id = auth.uid());
DROP POLICY IF EXISTS users_update_self ON public.users;
CREATE POLICY users_update_self ON public.users
  FOR UPDATE USING (id = auth.uid());

-- Memberships policies
DROP POLICY IF EXISTS memberships_select ON public.memberships;
CREATE POLICY memberships_select ON public.memberships
  FOR SELECT USING (user_id = auth.uid() OR public.is_agency_admin(agency_id));
DROP POLICY IF EXISTS memberships_admin_insert ON public.memberships;
CREATE POLICY memberships_admin_insert ON public.memberships
  FOR INSERT WITH CHECK (public.is_agency_admin(agency_id));
DROP POLICY IF EXISTS memberships_admin_update ON public.memberships;
CREATE POLICY memberships_admin_update ON public.memberships
  FOR UPDATE USING (public.is_agency_admin(agency_id));
DROP POLICY IF EXISTS memberships_admin_delete ON public.memberships;
CREATE POLICY memberships_admin_delete ON public.memberships
  FOR DELETE USING (public.is_agency_admin(agency_id));

-- Invites policies
DROP POLICY IF EXISTS invites_admin_all ON public.invites;
CREATE POLICY invites_admin_all ON public.invites
  FOR ALL USING (public.is_agency_admin(agency_id))
  WITH CHECK (public.is_agency_admin(agency_id));

-- Workspaces policies
DROP POLICY IF EXISTS workspaces_select ON public.workspaces;
CREATE POLICY workspaces_select ON public.workspaces
  FOR SELECT USING (
    public.is_agency_admin(agency_id)
    OR public.has_workspace_access(id)
  );
DROP POLICY IF EXISTS workspaces_admin_insert ON public.workspaces;
CREATE POLICY workspaces_admin_insert ON public.workspaces
  FOR INSERT WITH CHECK (public.is_agency_admin(agency_id));
DROP POLICY IF EXISTS workspaces_admin_update ON public.workspaces;
CREATE POLICY workspaces_admin_update ON public.workspaces
  FOR UPDATE USING (public.is_agency_admin(agency_id));
DROP POLICY IF EXISTS workspaces_admin_delete ON public.workspaces;
CREATE POLICY workspaces_admin_delete ON public.workspaces
  FOR DELETE USING (public.is_agency_admin(agency_id));

-- Quota usage policies
DROP POLICY IF EXISTS quota_select ON public.quota_usage;
CREATE POLICY quota_select ON public.quota_usage
  FOR SELECT USING (public.is_agency_member(agency_id));
DROP POLICY IF EXISTS quota_admin_write ON public.quota_usage;
CREATE POLICY quota_admin_write ON public.quota_usage
  FOR ALL USING (public.is_agency_member(agency_id))
  WITH CHECK (public.is_agency_member(agency_id));

-- Client-owned tables: strict workspace isolation
DROP POLICY IF EXISTS documents_workspace_isolation ON public.documents;
CREATE POLICY documents_workspace_isolation ON public.documents
  FOR ALL USING (public.has_workspace_access(workspace_id))
  WITH CHECK (public.has_workspace_access(workspace_id));

DROP POLICY IF EXISTS document_chunks_workspace_isolation ON public.document_chunks;
CREATE POLICY document_chunks_workspace_isolation ON public.document_chunks
  FOR ALL USING (public.has_workspace_access(workspace_id))
  WITH CHECK (public.has_workspace_access(workspace_id));

DROP POLICY IF EXISTS brand_profiles_workspace_isolation ON public.brand_profiles;
CREATE POLICY brand_profiles_workspace_isolation ON public.brand_profiles
  FOR ALL USING (public.has_workspace_access(workspace_id))
  WITH CHECK (public.has_workspace_access(workspace_id));

DROP POLICY IF EXISTS conversations_workspace_isolation ON public.conversations;
CREATE POLICY conversations_workspace_isolation ON public.conversations
  FOR ALL USING (public.has_workspace_access(workspace_id))
  WITH CHECK (public.has_workspace_access(workspace_id));

DROP POLICY IF EXISTS messages_workspace_isolation ON public.messages;
CREATE POLICY messages_workspace_isolation ON public.messages
  FOR ALL USING (public.has_workspace_access(workspace_id))
  WITH CHECK (public.has_workspace_access(workspace_id));

DROP POLICY IF EXISTS runs_workspace_isolation ON public.runs;
CREATE POLICY runs_workspace_isolation ON public.runs
  FOR ALL USING (public.has_workspace_access(workspace_id))
  WITH CHECK (public.has_workspace_access(workspace_id));

DROP POLICY IF EXISTS run_events_workspace_isolation ON public.run_events;
CREATE POLICY run_events_workspace_isolation ON public.run_events
  FOR ALL USING (public.has_workspace_access(workspace_id))
  WITH CHECK (public.has_workspace_access(workspace_id));

DROP POLICY IF EXISTS sources_workspace_isolation ON public.sources;
CREATE POLICY sources_workspace_isolation ON public.sources
  FOR ALL USING (public.has_workspace_access(workspace_id))
  WITH CHECK (public.has_workspace_access(workspace_id));

DROP POLICY IF EXISTS outputs_workspace_isolation ON public.outputs;
CREATE POLICY outputs_workspace_isolation ON public.outputs
  FOR ALL USING (public.has_workspace_access(workspace_id))
  WITH CHECK (public.has_workspace_access(workspace_id));

DROP POLICY IF EXISTS output_versions_workspace_isolation ON public.output_versions;
CREATE POLICY output_versions_workspace_isolation ON public.output_versions
  FOR ALL USING (public.has_workspace_access(workspace_id))
  WITH CHECK (public.has_workspace_access(workspace_id));

DROP POLICY IF EXISTS approvals_workspace_isolation ON public.approvals;
CREATE POLICY approvals_workspace_isolation ON public.approvals
  FOR ALL USING (public.has_workspace_access(workspace_id))
  WITH CHECK (public.has_workspace_access(workspace_id));

DROP POLICY IF EXISTS search_cache_workspace_isolation ON public.search_cache;
CREATE POLICY search_cache_workspace_isolation ON public.search_cache
  FOR ALL USING (public.has_workspace_access(workspace_id))
  WITH CHECK (public.has_workspace_access(workspace_id));

-- Grant schema and table privileges to Supabase API roles
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated, service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO authenticated, service_role;

-- Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';
