-- Operator-run schema only. No app endpoint applies this migration automatically.
CREATE TABLE IF NOT EXISTS sb_hosted_workspaces_v1 (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0),
  snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sb_hosted_login_rate_v1 (
  key TEXT PRIMARY KEY,
  bucket INTEGER NOT NULL,
  attempts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sb_hosted_review_links_v1 (
  id INTEGER PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  read_hash TEXT UNIQUE,
  revoke_hash TEXT UNIQUE,
  scope TEXT NOT NULL,
  include_private INTEGER NOT NULL CHECK(include_private IN (0,1)),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);
