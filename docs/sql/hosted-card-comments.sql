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
