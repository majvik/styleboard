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

-- Existing deployments: operator-run, after hosted-workspace and hosted-catalog.
-- The review expiry is the workspace's unique generation (also used by Stop sharing).
-- No link keys, file references or board snapshots are stored here.
CREATE TABLE IF NOT EXISTS sb_hosted_comments_v1 (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  generation INTEGER,
  board TEXT NOT NULL CHECK(board IN ('moodboard','styleboard')),
  role TEXT NOT NULL CHECK(role IN ('owner','guest')),
  author TEXT NOT NULL CHECK(length(author) BETWEEN 1 AND 48),
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
  created_at INTEGER NOT NULL,
  CHECK(generation IS NOT NULL OR role='owner')
);
CREATE INDEX IF NOT EXISTS sb_hosted_comments_workspace_v1 ON sb_hosted_comments_v1(workspace_id);
CREATE INDEX IF NOT EXISTS sb_hosted_comments_review_v1 ON sb_hosted_comments_v1(workspace_id,generation);
CREATE INDEX IF NOT EXISTS sb_hosted_comments_rate_v1 ON sb_hosted_comments_v1(workspace_id,role,created_at);
CREATE TRIGGER IF NOT EXISTS sb_hosted_delete_comments_v1 AFTER DELETE ON sb_hosted_workspaces_v1
BEGIN
  DELETE FROM sb_hosted_comments_v1 WHERE workspace_id=OLD.id;
END;

-- Apply after hosted-workspace, hosted-catalog and hosted-comments.
-- Legacy board discussions are retained and never assigned a pin implicitly.
CREATE TABLE IF NOT EXISTS sb_hosted_card_comments_v1 (
  id TEXT PRIMARY KEY NOT NULL,
  thread_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  generation INTEGER,
  card_id TEXT NOT NULL,
  card_version TEXT NOT NULL,
  x REAL NOT NULL CHECK(x BETWEEN 0 AND 1),
  y REAL NOT NULL CHECK(y BETWEEN 0 AND 1),
  role TEXT NOT NULL CHECK(role IN ('owner','guest')),
  author TEXT NOT NULL CHECK(length(author) BETWEEN 1 AND 48),
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
  created_at INTEGER NOT NULL,
  CHECK(generation IS NOT NULL OR role='owner')
);
CREATE INDEX IF NOT EXISTS sb_hosted_card_comment_pin_v1
  ON sb_hosted_card_comments_v1(workspace_id,card_id,card_version,generation)
  WHERE id=thread_id;
CREATE INDEX IF NOT EXISTS sb_hosted_card_comment_thread_v1
  ON sb_hosted_card_comments_v1(thread_id);
CREATE INDEX IF NOT EXISTS sb_hosted_card_comment_rate_v1
  ON sb_hosted_card_comments_v1(workspace_id,role,created_at);
CREATE TRIGGER IF NOT EXISTS sb_hosted_purge_card_comments_v1
  AFTER DELETE ON sb_hosted_workspaces_v1
BEGIN
  DELETE FROM sb_hosted_card_comments_v1 WHERE workspace_id=OLD.id;
END;

-- Apply after hosted-card-comments.sql. No comment text or proof keys are stored here.
CREATE TABLE IF NOT EXISTS sb_hosted_card_comment_removals_v1 (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  hold_pin INTEGER NOT NULL CHECK(hold_pin IN (0,1)),
  thread_removed INTEGER NOT NULL CHECK(thread_removed IN (0,1)),
  role TEXT NOT NULL CHECK(role IN ('owner','guest')),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sb_hosted_card_comment_removal_rate_v1
  ON sb_hosted_card_comment_removals_v1(workspace_id,role,created_at) WHERE hold_pin=0;
-- The same guarded write that accepts a deletion scrubs a root needed by
-- surviving replies, or removes the row and any orphaned pin immediately.
CREATE TRIGGER IF NOT EXISTS sb_hosted_remove_card_comment_v1
  AFTER INSERT ON sb_hosted_card_comment_removals_v1
BEGIN
  UPDATE sb_hosted_card_comments_v1 SET author='−',body='−' WHERE id=NEW.id AND NEW.hold_pin=1;
  DELETE FROM sb_hosted_card_comments_v1 WHERE id=NEW.id AND NEW.hold_pin=0;
  DELETE FROM sb_hosted_card_comments_v1 WHERE id=NEW.thread_id AND NEW.thread_removed=1;
  UPDATE sb_hosted_card_comment_removals_v1 SET hold_pin=0 WHERE id=NEW.thread_id AND NEW.thread_removed=1;
END;
-- Keep non-content removal rows in the posting quota until the last window
-- closes. Repeated post/delete cannot reset it. Still-live anchors are exempt.
CREATE TRIGGER IF NOT EXISTS sb_hosted_trim_card_comment_removals_v1
  AFTER INSERT ON sb_hosted_card_comments_v1
BEGIN
  DELETE FROM sb_hosted_card_comment_removals_v1 WHERE workspace_id=NEW.workspace_id AND hold_pin=0
    AND created_at <= NEW.created_at-86400000;
END;
CREATE TRIGGER IF NOT EXISTS sb_hosted_purge_card_comment_removals_v1
  AFTER DELETE ON sb_hosted_workspaces_v1
BEGIN
  DELETE FROM sb_hosted_card_comment_removals_v1 WHERE workspace_id=OLD.id;
END;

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
