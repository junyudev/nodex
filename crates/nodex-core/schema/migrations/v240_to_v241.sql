-- A Wait ends with the work it is for. Ending one Page's work no longer cancels what the chat waits
-- for on behalf of another.
DROP TRIGGER chat_waits_end_on_closed_work_update;
DROP TRIGGER chat_waits_end_on_closed_work_insert;
DROP TRIGGER chat_waits_end_on_report;
DROP TRIGGER chat_waits_end_on_archive;
DROP TRIGGER chat_wait_work_ending;
DROP VIEW chat_wait_work_endings;
-- The Pages each Wait is for, among those its chat works on. A chat started for its Page waits for
-- that Page alone. A borrowed chat also has other work, so its Page waits only with the Runs that
-- worked for it, unless the Wait names no Run.
CREATE VIEW chat_wait_pages AS
SELECT chat_wait.id AS wait_id, work.page_id
FROM chat_waits chat_wait
JOIN page_active_chats work ON work.session_id = chat_wait.session_id
WHERE work.borrowed_scope_id IS NULL
  OR NOT EXISTS (SELECT 1 FROM chat_wait_runs asked WHERE asked.wait_id = chat_wait.id)
  OR EXISTS (SELECT 1 FROM chat_wait_runs asked JOIN page_chat_runs worked ON worked.run_id = asked.run_id
    WHERE asked.wait_id = chat_wait.id AND worked.page_id = work.page_id AND worked.session_id = work.session_id);
-- Ending work cancels each Wait that was for it and has not begun waking its chat. Inserting the
-- chat and the Page whose work ended, or no Page when the whole chat ended, is the one way every
-- such ending applies. A Wait another open Page still needs goes on.
CREATE VIEW chat_wait_work_endings AS SELECT NULL AS session_id, NULL AS page_id, NULL AS reason WHERE 0;
CREATE TRIGGER chat_wait_work_ending INSTEAD OF INSERT ON chat_wait_work_endings
BEGIN
  UPDATE chat_waits SET state = 'canceled',
    ended_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER), end_reason = NEW.reason,
    wake_message_id = NULL, wake_body = NULL, wake_body_hash = NULL, wake_state = NULL,
    revision = revision + 1
  WHERE session_id = NEW.session_id AND (state = 'waiting' OR wake_state = 'pending')
    AND (NEW.page_id IS NULL OR (
      EXISTS (SELECT 1 FROM chat_wait_pages ended
        WHERE ended.wait_id = chat_waits.id AND ended.page_id = NEW.page_id)
      AND NOT EXISTS (SELECT 1 FROM chat_wait_pages other
        WHERE other.wait_id = chat_waits.id AND other.page_id <> NEW.page_id
          AND NOT EXISTS (SELECT 1 FROM data_source_page_memberships membership
            JOIN data_source_property_values status ON status.membership_id = membership.id
              AND status.property_id = 'status'
            WHERE membership.page_block_id = other.page_id AND membership.removed_at IS NULL
              AND json_extract(status.value_json, '$') IN ('done','canceled')))));
END;
CREATE TRIGGER chat_waits_end_on_archive AFTER UPDATE OF archived ON project_sessions
WHEN NEW.archived = 1 AND OLD.archived = 0
BEGIN
  INSERT INTO chat_wait_work_endings VALUES (NEW.id, NULL, 'The chat was archived');
END;
CREATE TRIGGER chat_waits_end_on_report AFTER UPDATE OF report_revision ON project_session_pages
WHEN NEW.report_revision > OLD.report_revision
  AND NEW.report_outcome IN ('blocked','failed','dropped')
  AND EXISTS (SELECT 1 FROM page_active_chats active
    WHERE active.page_id = NEW.page_id AND active.session_id = NEW.session_id)
BEGIN
  INSERT INTO chat_wait_work_endings
  VALUES (NEW.session_id, NEW.page_id, 'The chat reported its work ' || NEW.report_outcome);
END;
CREATE TRIGGER chat_waits_end_on_closed_work_insert AFTER INSERT ON data_source_property_values
WHEN NEW.property_id = 'status' AND json_extract(NEW.value_json, '$') IN ('done','canceled')
BEGIN
  INSERT INTO chat_wait_work_endings
  SELECT active.session_id, active.page_id, CASE json_extract(NEW.value_json, '$')
      WHEN 'done' THEN 'The work is done' ELSE 'The work was canceled' END
  FROM data_source_page_memberships membership
  JOIN page_active_chats active ON active.page_id = membership.page_block_id
  WHERE membership.id = NEW.membership_id AND membership.removed_at IS NULL;
END;
CREATE TRIGGER chat_waits_end_on_closed_work_update AFTER UPDATE OF value_json ON data_source_property_values
WHEN NEW.property_id = 'status' AND json_extract(NEW.value_json, '$') IN ('done','canceled')
  AND NEW.value_json IS NOT OLD.value_json
BEGIN
  INSERT INTO chat_wait_work_endings
  SELECT active.session_id, active.page_id, CASE json_extract(NEW.value_json, '$')
      WHEN 'done' THEN 'The work is done' ELSE 'The work was canceled' END
  FROM data_source_page_memberships membership
  JOIN page_active_chats active ON active.page_id = membership.page_block_id
  WHERE membership.id = NEW.membership_id AND membership.removed_at IS NULL;
END;
