-- Aether v0.2 PostgreSQL schema (FAZ 03 target design).
-- Not yet executed against a live PostgreSQL server on this host.
-- All identities stay text so legacy values such as the local pseudo-user id
-- migrate without loss; timestamps are timestamptz converted from epoch ms.

BEGIN;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  username text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'developer')),
  active boolean NOT NULL DEFAULT true,
  mfa_enabled boolean NOT NULL DEFAULT false,
  mfa_secret_encrypted text,
  mfa_last_step bigint NOT NULL DEFAULT 0,
  ai_monthly_token_limit bigint,
  ai_monthly_cost_limit numeric(14, 4),
  last_login_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_idx ON users (lower(username));

CREATE TABLE IF NOT EXISTS web_sessions (
  id text PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz,
  last_seen_at timestamptz,
  expires_at timestamptz,
  ip text,
  user_agent text,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS web_sessions_user_idx ON web_sessions (user_id);
CREATE INDEX IF NOT EXISTS web_sessions_expires_idx ON web_sessions (expires_at);

CREATE TABLE IF NOT EXISTS projects (
  id text PRIMARY KEY,
  name text NOT NULL,
  repo_url text,
  owner text,
  repo text,
  default_branch text,
  base_sha text,
  base_dir text,
  created_by text,
  created_at timestamptz,
  updated_at timestamptz,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE UNIQUE INDEX IF NOT EXISTS projects_owner_repo_idx ON projects (lower(owner), lower(repo));

CREATE TABLE IF NOT EXISTS permissions (
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  paths text[] NOT NULL DEFAULT '{}'::text[],
  deny_paths text[] NOT NULL DEFAULT '{}'::text[],
  created_at timestamptz,
  updated_at timestamptz,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (project_id, user_id)
);

CREATE TABLE IF NOT EXISTS user_workspaces (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dir text NOT NULL,
  base_sha text,
  baseline_file text,
  created_at timestamptz,
  updated_at timestamptz,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (project_id, user_id)
);

CREATE TABLE IF NOT EXISTS change_requests (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  username text,
  message text,
  status text NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'pushed')),
  base_sha text,
  diff_hash text,
  files jsonb NOT NULL DEFAULT '[]'::jsonb,
  additions integer NOT NULL DEFAULT 0,
  deletions integer NOT NULL DEFAULT 0,
  comment text,
  review_comment text,
  reviewed_by text,
  reviewed_at timestamptz,
  pushed jsonb,
  push_error text,
  pr_state text,
  pr_merged boolean NOT NULL DEFAULT false,
  pr_number integer,
  pr_updated_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS change_requests_project_idx ON change_requests (project_id);
CREATE INDEX IF NOT EXISTS change_requests_user_idx ON change_requests (user_id);
CREATE INDEX IF NOT EXISTS change_requests_status_idx ON change_requests (status);

CREATE TABLE IF NOT EXISTS tasks (
  id text PRIMARY KEY,
  title text NOT NULL,
  description text,
  project_id text,
  assignee_id text,
  created_by text,
  status text NOT NULL CHECK (status IN ('backlog', 'todo', 'in_progress', 'review', 'done', 'cancelled')),
  priority text NOT NULL CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  due_date text,
  labels text[] NOT NULL DEFAULT '{}'::text[],
  ai_token_budget bigint,
  created_at timestamptz,
  updated_at timestamptz,
  completed_at timestamptz,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS tasks_project_idx ON tasks (project_id);
CREATE INDEX IF NOT EXISTS tasks_assignee_idx ON tasks (assignee_id);

CREATE TABLE IF NOT EXISTS notifications (
  id text PRIMARY KEY,
  user_id text,
  type text NOT NULL,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  level text NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'success', 'warning', 'error')),
  link text,
  read boolean NOT NULL DEFAULT false,
  created_at timestamptz,
  meta jsonb,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS notifications_user_created_idx ON notifications (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_log (
  id text PRIMARY KEY,
  at timestamptz NOT NULL,
  actor_id text,
  actor_username text,
  action text NOT NULL,
  project_id text,
  target_id text,
  detail jsonb,
  ip text,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS audit_log_at_idx ON audit_log (at DESC);
CREATE INDEX IF NOT EXISTS audit_log_action_idx ON audit_log (action);
CREATE INDEX IF NOT EXISTS audit_log_project_idx ON audit_log (project_id);

CREATE TABLE IF NOT EXISTS security_events (
  id text PRIMARY KEY,
  at timestamptz NOT NULL,
  type text NOT NULL,
  severity text NOT NULL DEFAULT 'info',
  user_id text,
  username text,
  ip text,
  user_agent text,
  detail jsonb,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS security_events_at_idx ON security_events (at DESC);
CREATE INDEX IF NOT EXISTS security_events_type_idx ON security_events (type);

CREATE TABLE IF NOT EXISTS usage_records (
  id text PRIMARY KEY,
  at timestamptz NOT NULL,
  user_id text,
  session_id text,
  model text,
  input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  cached_read_tokens bigint NOT NULL DEFAULT 0,
  cached_write_tokens bigint NOT NULL DEFAULT 0,
  elapsed_ms bigint NOT NULL DEFAULT 0,
  cost_usd numeric(14, 6),
  ref text,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS usage_records_user_at_idx ON usage_records (user_id, at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS usage_records_ref_idx ON usage_records (ref) WHERE ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS session_meta (
  id text PRIMARY KEY,
  title text,
  cwd text,
  owner_id text,
  project_id text,
  jcode_home text,
  context_size bigint,
  created_at timestamptz,
  updated_at timestamptz,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS session_meta_owner_idx ON session_meta (owner_id);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id text PRIMARY KEY,
  event text,
  delivered_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS webhook_deliveries_at_idx ON webhook_deliveries (delivered_at);

CREATE TABLE IF NOT EXISTS user_settings (
  user_id text PRIMARY KEY,
  data jsonb NOT NULL,
  updated_at timestamptz
);

CREATE TABLE IF NOT EXISTS system_settings (
  id integer PRIMARY KEY CHECK (id = 1),
  announcement text NOT NULL DEFAULT '',
  default_theme text NOT NULL DEFAULT 'aether-dark',
  updated_at timestamptz
);

CREATE TABLE IF NOT EXISTS recent_workspaces (
  path text PRIMARY KEY,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_opened_at timestamptz
);

INSERT INTO schema_migrations (version)
VALUES ('0001_aether_v0_2_json_export')
ON CONFLICT (version) DO NOTHING;

COMMIT;
