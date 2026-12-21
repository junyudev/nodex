PRAGMA legacy_alter_table=ON;
ALTER TABLE chat_waits RENAME TO chat_waits_v237;
CREATE TABLE chat_waits (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 512),
  library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES project_sessions(id) ON DELETE CASCADE,
  condition_kind TEXT NOT NULL CHECK (condition_kind IN ('checks','review','merge','time','script')),
  condition_key TEXT NOT NULL,
  condition_json TEXT NOT NULL CHECK (json_valid(condition_json)),
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  created_at_ms INTEGER NOT NULL,
  deadline_at_ms INTEGER NOT NULL CHECK (deadline_at_ms > created_at_ms),
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting','met','overdue','broken','canceled')),
  observation_json TEXT CHECK (observation_json IS NULL OR json_valid(observation_json)),
  settled_key TEXT,
  settled_since_ms INTEGER,
  failures INTEGER NOT NULL DEFAULT 0 CHECK (failures >= 0),
  first_failed_at_ms INTEGER,
  last_error TEXT,
  ended_at_ms INTEGER,
  end_reason TEXT,
  report TEXT,
  wake_message_id TEXT UNIQUE,
  wake_body TEXT,
  wake_body_hash TEXT CHECK (wake_body_hash IS NULL OR length(wake_body_hash) = 64),
  wake_state TEXT CHECK (wake_state IN ('pending','delivering','accepted','failed')),
  wake_attempts INTEGER NOT NULL DEFAULT 0 CHECK (wake_attempts >= 0),
  wake_receipt TEXT,
  wake_error TEXT,
  wake_settled_at_ms INTEGER,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  CHECK ((state = 'waiting') = (ended_at_ms IS NULL)),
  CHECK ((settled_key IS NULL) = (settled_since_ms IS NULL)),
  CHECK ((wake_state IS NULL) = (wake_message_id IS NULL)
    AND (wake_state IS NULL) = (wake_body IS NULL)
    AND (wake_state IS NULL) = (wake_body_hash IS NULL)),
  CHECK (wake_state IS NULL OR state IN ('met','overdue','broken','canceled')),
  CHECK (state <> 'canceled' OR wake_state IS NULL OR wake_state = 'failed')
) WITHOUT ROWID, STRICT;
INSERT INTO chat_waits SELECT * FROM chat_waits_v237;
DROP TABLE chat_waits_v237;
CREATE INDEX chat_waits_session ON chat_waits(session_id, created_at_ms, id);
CREATE INDEX chat_waits_live ON chat_waits(library_id, id)
  WHERE state = 'waiting' OR wake_state IN ('pending','delivering');
CREATE UNIQUE INDEX chat_waits_live_condition ON chat_waits(session_id, condition_key)
  WHERE state = 'waiting';
CREATE TRIGGER turn_chat_waits_insert AFTER INSERT ON chat_waits
BEGIN
  INSERT INTO page_turn_dirty SELECT page_id FROM page_active_chats WHERE session_id = NEW.session_id ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER turn_chat_waits_update AFTER UPDATE ON chat_waits
WHEN NEW.state IS NOT OLD.state OR NEW.wake_state IS NOT OLD.wake_state
BEGIN
  INSERT INTO page_turn_dirty SELECT page_id FROM page_active_chats WHERE session_id = NEW.session_id ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER turn_chat_waits_delete AFTER DELETE ON chat_waits
BEGIN
  INSERT INTO page_turn_dirty SELECT page_id FROM page_active_chats WHERE session_id = OLD.session_id ON CONFLICT DO NOTHING;
END;
PRAGMA legacy_alter_table=OFF;
