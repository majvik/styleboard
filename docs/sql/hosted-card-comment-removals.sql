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
