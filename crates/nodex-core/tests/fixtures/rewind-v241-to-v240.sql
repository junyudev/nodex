DROP TRIGGER chat_waits_end_on_closed_work_update;
DROP TRIGGER chat_waits_end_on_closed_work_insert;
DROP TRIGGER chat_waits_end_on_report;
DROP TRIGGER chat_waits_end_on_archive;
DROP TRIGGER chat_wait_work_ending;
DROP VIEW chat_wait_work_endings;
DROP VIEW chat_wait_pages;
-- Ending a chat's work cancels each Wait that has not begun waking it. Inserting a chat here
-- is the one way every such ending applies.
CREATE VIEW chat_wait_work_endings AS SELECT NULL AS session_id, NULL AS reason WHERE 0;
CREATE TRIGGER chat_wait_work_ending INSTEAD OF INSERT ON chat_wait_work_endings
BEGIN
  UPDATE chat_waits SET state = 'canceled',
    ended_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER), end_reason = NEW.reason,
    wake_message_id = NULL, wake_body = NULL, wake_body_hash = NULL, wake_state = NULL,
    revision = revision + 1
  WHERE session_id = NEW.session_id AND (state = 'waiting' OR wake_state = 'pending');
END;
CREATE TRIGGER chat_waits_end_on_archive AFTER UPDATE OF archived ON project_sessions
WHEN NEW.archived = 1 AND OLD.archived = 0
BEGIN
  INSERT INTO chat_wait_work_endings VALUES (NEW.id, 'The chat was archived');
END;
CREATE TRIGGER chat_waits_end_on_report AFTER UPDATE OF report_revision ON project_session_pages
WHEN NEW.report_revision > OLD.report_revision
  AND NEW.report_outcome IN ('blocked','failed','dropped')
  AND EXISTS (SELECT 1 FROM page_active_chats active
    WHERE active.page_id = NEW.page_id AND active.session_id = NEW.session_id)
BEGIN
  INSERT INTO chat_wait_work_endings VALUES (NEW.session_id, 'The chat reported its work ' || NEW.report_outcome);
END;
CREATE TRIGGER chat_waits_end_on_closed_work_insert AFTER INSERT ON data_source_property_values
WHEN NEW.property_id = 'status' AND json_extract(NEW.value_json, '$') IN ('done','canceled')
BEGIN
  INSERT INTO chat_wait_work_endings
  SELECT active.session_id, CASE json_extract(NEW.value_json, '$')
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
  SELECT active.session_id, CASE json_extract(NEW.value_json, '$')
      WHEN 'done' THEN 'The work is done' ELSE 'The work was canceled' END
  FROM data_source_page_memberships membership
  JOIN page_active_chats active ON active.page_id = membership.page_block_id
  WHERE membership.id = NEW.membership_id AND membership.removed_at IS NULL;
END;
