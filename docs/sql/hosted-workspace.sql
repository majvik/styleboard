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

-- Closed alpha: explicit operator migration after the original hosted-workspace schema.
-- Re-running must not recreate removed folders or promote child workspaces to roots.
-- Never attach an existing unrelated D1 row by guessing a client-supplied ID.
CREATE TABLE IF NOT EXISTS sb_hosted_folders_v1 (
  anchor_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
  PRIMARY KEY(anchor_id,id)
);
CREATE TABLE IF NOT EXISTS sb_hosted_members_v1 (
  workspace_id TEXT PRIMARY KEY NOT NULL,
  anchor_id TEXT NOT NULL,
  folder_id TEXT,
  name TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
  archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
  CHECK (workspace_id <> anchor_id OR archived=0)
);
CREATE INDEX IF NOT EXISTS sb_hosted_members_anchor_v1 ON sb_hosted_members_v1(anchor_id,folder_id);
CREATE INDEX IF NOT EXISTS sb_hosted_review_by_workspace_v1
  ON sb_hosted_review_links_v1(workspace_id,revoked_at,expires_at);

-- Every previously assigned row retains its own independent instance. No
-- implicit membership in another deployment even when the D1 database is shared.
INSERT OR IGNORE INTO sb_hosted_folders_v1(anchor_id,id,name)
  SELECT id,'f-shared','Styleboard' FROM sb_hosted_workspaces_v1 w
  WHERE NOT EXISTS (SELECT 1 FROM sb_hosted_members_v1 m WHERE m.workspace_id=w.id);
INSERT OR IGNORE INTO sb_hosted_members_v1(workspace_id,anchor_id,folder_id,name)
  SELECT id,id,'f-shared','Shared workspace' FROM sb_hosted_workspaces_v1;

-- An operator-provisioned row gets the same defaults after this migration.
-- A child's membership already exists when its blank snapshot is inserted.
CREATE TRIGGER IF NOT EXISTS sb_hosted_register_anchor_v1 AFTER INSERT ON sb_hosted_workspaces_v1
WHEN NOT EXISTS (SELECT 1 FROM sb_hosted_members_v1 WHERE workspace_id=NEW.id)
BEGIN
  INSERT INTO sb_hosted_folders_v1(anchor_id,id,name) VALUES (NEW.id,'f-shared','Styleboard');
  INSERT INTO sb_hosted_members_v1(workspace_id,anchor_id,folder_id,name)
    VALUES (NEW.id,NEW.id,'f-shared','Shared workspace');
END;
CREATE TRIGGER IF NOT EXISTS sb_hosted_create_child_v1 AFTER INSERT ON sb_hosted_members_v1
WHEN NEW.workspace_id <> NEW.anchor_id
BEGIN
  INSERT INTO sb_hosted_workspaces_v1(id,revision,snapshot,updated_at)
  VALUES (NEW.workspace_id,0,'{"moodboard":{"width":3840,"height":2160,"items":[]},"styleboard":{"width":3840,"height":3840,"items":[]}}',0);
END;

-- Each project action is a single guarded statement; dependent changes are
-- part of that same D1 write, not a series of client-issued requests.
CREATE TRIGGER IF NOT EXISTS sb_hosted_remove_folder_v1 AFTER DELETE ON sb_hosted_folders_v1
BEGIN
  UPDATE sb_hosted_members_v1 SET folder_id=NULL WHERE anchor_id=OLD.anchor_id AND folder_id=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS sb_hosted_archive_v1 AFTER UPDATE OF archived ON sb_hosted_members_v1
WHEN NEW.archived=1 AND OLD.archived=0
BEGIN
  UPDATE sb_hosted_review_links_v1 SET read_hash=NULL,revoke_hash=NULL,scope='[]',
      revoked_at=CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)
    WHERE workspace_id=NEW.workspace_id AND revoked_at IS NULL;
END;
-- Deletion applies only to child rows. No deletion of R2 bytes occurs in SQL;
-- abandoned uploads need the deployment's separate retention policy.
CREATE TRIGGER IF NOT EXISTS sb_hosted_delete_child_v1 AFTER DELETE ON sb_hosted_members_v1
WHEN OLD.workspace_id <> OLD.anchor_id
BEGIN
  DELETE FROM sb_hosted_review_links_v1 WHERE workspace_id=OLD.workspace_id;
  DELETE FROM sb_hosted_workspaces_v1 WHERE id=OLD.workspace_id;
END;
