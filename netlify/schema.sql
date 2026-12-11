CREATE TABLE IF NOT EXISTS sb_items (
  id TEXT PRIMARY KEY,
  board TEXT NOT NULL CHECK (board IN ('moodboard', 'styleboard')),
  url TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'site')),
  gx INTEGER NOT NULL,
  gy INTEGER NOT NULL,
  gw INTEGER NOT NULL,
  gh INTEGER NOT NULL,
  approved INTEGER NOT NULL DEFAULT 0,
  natw REAL,
  nath REAL,
  natr REAL
);
CREATE INDEX IF NOT EXISTS sb_items_board_id ON sb_items(board, id);
CREATE TABLE IF NOT EXISTS sb_item_media_views (
  item_id TEXT PRIMARY KEY REFERENCES sb_items(id) ON DELETE CASCADE,
  zoom INTEGER NOT NULL,
  x REAL NOT NULL,
  y REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS sb_board_revisions (
  board TEXT PRIMARY KEY CHECK (board IN ('moodboard', 'styleboard')),
  revision INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO sb_board_revisions (board, revision) VALUES ('moodboard', 0), ('styleboard', 0);
CREATE TABLE IF NOT EXISTS sb_board_artboards (
  board TEXT PRIMARY KEY CHECK (board IN ('moodboard', 'styleboard')) REFERENCES sb_board_revisions(board),
  width INTEGER NOT NULL CHECK (width BETWEEN 1000 AND 65536),
  height INTEGER NOT NULL CHECK (height BETWEEN 1000 AND 65536),
  CHECK ((board = 'moodboard' AND width * 9 = height * 16)
      OR (board = 'styleboard' AND width = height AND width >= 1920))
);

CREATE TABLE IF NOT EXISTS sb_ai_export_daily (
  visitor TEXT NOT NULL, day TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','done','rate')),
  lease TEXT NOT NULL, until_ms INTEGER NOT NULL,
  PRIMARY KEY(visitor, day)
);
