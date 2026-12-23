-- A wake continues the work that asked for its Wait. Core keeps which Runs asked for each Wait and
-- which Runs of a borrowed chat worked for its Page, so the Page waits, and goes on after the wake,
-- with those Runs alone. A Wait no Run is known for holds every Page its chat works on.
CREATE TABLE chat_wait_runs (
  wait_id TEXT NOT NULL REFERENCES chat_waits(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 512),
  PRIMARY KEY (wait_id, run_id)
) WITHOUT ROWID, STRICT;
CREATE TABLE page_chat_runs (
  page_id TEXT NOT NULL REFERENCES pages(block_id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES project_sessions(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 512),
  PRIMARY KEY (page_id, session_id, run_id)
) WITHOUT ROWID, STRICT;
CREATE INDEX page_chat_runs_session ON page_chat_runs(session_id);
INSERT INTO page_chat_runs(page_id, session_id, run_id)
SELECT page_id, session_id, COALESCE(json_extract(observed_json, '$.runId'), borrowed_scope_id)
FROM page_active_chat_execution
WHERE borrowed_scope_kind = 'run' OR (borrowed_scope_kind = 'delivery' AND json_extract(observed_json, '$.runId') IS NOT NULL);
CREATE TRIGGER turn_chat_wait_runs_insert AFTER INSERT ON chat_wait_runs
BEGIN
  INSERT INTO page_turn_dirty SELECT active.page_id FROM chat_waits chat_wait
    JOIN page_active_chats active ON active.session_id = chat_wait.session_id
    WHERE chat_wait.id = NEW.wait_id ON CONFLICT DO NOTHING;
END;
