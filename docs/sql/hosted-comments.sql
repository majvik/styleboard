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
