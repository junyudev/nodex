-- Counts the local changes to a lane, so a host copy is settled only when it holds the last one.
ALTER TABLE workspace_sidebar_section_host_links
  ADD COLUMN local_revision INTEGER NOT NULL DEFAULT 0 CHECK (local_revision >= 0);
DROP TRIGGER workspace_sidebar_section_item_insert_pending;
DROP TRIGGER workspace_sidebar_section_item_update_pending;
DROP TRIGGER workspace_sidebar_section_item_delete_pending;
DROP TRIGGER workspace_sidebar_section_definition_pending;
CREATE TRIGGER workspace_sidebar_section_item_insert_pending
AFTER INSERT ON workspace_sidebar_section_items
BEGIN
  UPDATE workspace_sidebar_section_host_links
  SET sync_state = 'pending', last_error = NULL, local_revision = local_revision + 1
  WHERE library_id = NEW.library_id AND section_id = NEW.section_id;
END;
CREATE TRIGGER workspace_sidebar_section_item_update_pending
AFTER UPDATE OF library_id, section_id, rank_key ON workspace_sidebar_section_items
BEGIN
  UPDATE workspace_sidebar_section_host_links
  SET sync_state = 'pending', last_error = NULL, local_revision = local_revision + 1
  WHERE (library_id = OLD.library_id AND section_id = OLD.section_id)
     OR (library_id = NEW.library_id AND section_id = NEW.section_id);
END;
CREATE TRIGGER workspace_sidebar_section_item_delete_pending
AFTER DELETE ON workspace_sidebar_section_items
BEGIN
  UPDATE workspace_sidebar_section_host_links
  SET sync_state = 'pending', last_error = NULL, local_revision = local_revision + 1
  WHERE library_id = OLD.library_id AND section_id = OLD.section_id;
END;
CREATE TRIGGER workspace_sidebar_section_definition_pending
AFTER UPDATE OF name, lifecycle ON workspace_sidebar_sections
WHEN NEW.kind = 'custom'
BEGIN
  UPDATE workspace_sidebar_section_host_links
  SET sync_state = CASE WHEN NEW.lifecycle = 'deleted' THEN 'delete_pending' ELSE 'pending' END,
      last_error = NULL, local_revision = local_revision + 1
  WHERE library_id = NEW.library_id AND section_id = NEW.section_id;
END;
-- A local pin change waits for each host exactly as a change to a custom Section does.
CREATE TRIGGER workspace_sidebar_session_pin_insert_pending
AFTER INSERT ON member_session_pins
WHEN NEW.member_id = (SELECT member_id FROM local_profile_members LIMIT 1)
BEGIN
  UPDATE workspace_sidebar_section_host_links
  SET sync_state = 'pending', last_error = NULL, local_revision = local_revision + 1
  WHERE section_id = 'sidebar:pinned';
END;
CREATE TRIGGER workspace_sidebar_session_pin_update_pending
AFTER UPDATE OF pinned_order ON member_session_pins
WHEN NEW.pinned_order <> OLD.pinned_order
  AND NEW.member_id = (SELECT member_id FROM local_profile_members LIMIT 1)
BEGIN
  UPDATE workspace_sidebar_section_host_links
  SET sync_state = 'pending', last_error = NULL, local_revision = local_revision + 1
  WHERE section_id = 'sidebar:pinned';
END;
CREATE TRIGGER workspace_sidebar_session_pin_delete_pending
AFTER DELETE ON member_session_pins
WHEN OLD.member_id = (SELECT member_id FROM local_profile_members LIMIT 1)
BEGIN
  UPDATE workspace_sidebar_section_host_links
  SET sync_state = 'pending', last_error = NULL, local_revision = local_revision + 1
  WHERE section_id = 'sidebar:pinned';
END;
CREATE TRIGGER workspace_sidebar_project_pin_insert_pending
AFTER INSERT ON pinned_project_order
BEGIN
  UPDATE workspace_sidebar_section_host_links
  SET sync_state = 'pending', last_error = NULL, local_revision = local_revision + 1
  WHERE section_id = 'sidebar:pinned';
END;
CREATE TRIGGER workspace_sidebar_project_pin_delete_pending
AFTER DELETE ON pinned_project_order
BEGIN
  UPDATE workspace_sidebar_section_host_links
  SET sync_state = 'pending', last_error = NULL, local_revision = local_revision + 1
  WHERE section_id = 'sidebar:pinned';
END;
-- A lane also changes when a chat it shows gets its Thread, or when a chat enters or leaves it with
-- its Project. A host has not been told of such a chat, so its absence there is not news.
CREATE TRIGGER workspace_sidebar_thread_link_pending
AFTER INSERT ON project_session_threads
BEGIN
  UPDATE workspace_sidebar_section_host_links
  SET sync_state = 'pending', last_error = NULL, local_revision = local_revision + 1
  WHERE section_id IN (
    SELECT section_id FROM workspace_sidebar_section_items
    WHERE session_id = NEW.session_id OR project_id IN (SELECT project_id FROM project_sessions WHERE id = NEW.session_id)
    UNION ALL
    SELECT 'sidebar:pinned'
    WHERE EXISTS (SELECT 1 FROM pinned_project_order WHERE project_id IN (SELECT project_id FROM project_sessions WHERE id = NEW.session_id))
      OR EXISTS (
        SELECT 1 FROM member_session_pins
        WHERE session_id = NEW.session_id
          AND member_id = (SELECT member_id FROM local_profile_members LIMIT 1)
      )
  );
END;
CREATE TRIGGER workspace_sidebar_thread_relink_pending
AFTER UPDATE OF session_id, thread_id ON project_session_threads
BEGIN
  UPDATE workspace_sidebar_section_host_links
  SET sync_state = 'pending', last_error = NULL, local_revision = local_revision + 1
  WHERE section_id IN (
    SELECT section_id FROM workspace_sidebar_section_items
    WHERE session_id = NEW.session_id OR project_id IN (SELECT project_id FROM project_sessions WHERE id = NEW.session_id)
    UNION ALL
    SELECT 'sidebar:pinned'
    WHERE EXISTS (SELECT 1 FROM pinned_project_order WHERE project_id IN (SELECT project_id FROM project_sessions WHERE id = NEW.session_id))
      OR EXISTS (
        SELECT 1 FROM member_session_pins
        WHERE session_id = NEW.session_id
          AND member_id = (SELECT member_id FROM local_profile_members LIMIT 1)
      )
  );
END;
CREATE TRIGGER workspace_sidebar_thread_host_pending
AFTER UPDATE OF execution_host_id ON codex_threads
WHEN NEW.execution_host_id <> OLD.execution_host_id
BEGIN
  UPDATE workspace_sidebar_section_host_links
  SET sync_state = 'pending', last_error = NULL, local_revision = local_revision + 1
  WHERE section_id IN (
    SELECT section_id FROM workspace_sidebar_section_items
    WHERE session_id = (SELECT session_id FROM project_session_threads WHERE thread_id = NEW.thread_id) OR project_id IN (SELECT project_id FROM project_sessions WHERE id = (SELECT session_id FROM project_session_threads WHERE thread_id = NEW.thread_id))
    UNION ALL
    SELECT 'sidebar:pinned'
    WHERE EXISTS (SELECT 1 FROM pinned_project_order WHERE project_id IN (SELECT project_id FROM project_sessions WHERE id = (SELECT session_id FROM project_session_threads WHERE thread_id = NEW.thread_id)))
      OR EXISTS (
        SELECT 1 FROM member_session_pins
        WHERE session_id = (SELECT session_id FROM project_session_threads WHERE thread_id = NEW.thread_id)
          AND member_id = (SELECT member_id FROM local_profile_members LIMIT 1)
      )
  );
END;
CREATE TRIGGER workspace_sidebar_session_membership_pending
AFTER UPDATE OF project_id, archived ON project_sessions
WHEN (NEW.project_id IS NOT OLD.project_id OR NEW.archived < OLD.archived)
  AND EXISTS (SELECT 1 FROM project_session_threads WHERE session_id = NEW.id)
BEGIN
  UPDATE workspace_sidebar_section_host_links
  SET sync_state = 'pending', last_error = NULL, local_revision = local_revision + 1
  WHERE section_id IN (
    SELECT section_id FROM workspace_sidebar_section_items
    WHERE session_id = NEW.id OR project_id IN (OLD.project_id, NEW.project_id)
    UNION ALL
    SELECT 'sidebar:pinned'
    WHERE EXISTS (SELECT 1 FROM pinned_project_order WHERE project_id IN (OLD.project_id, NEW.project_id))
      OR EXISTS (
        SELECT 1 FROM member_session_pins
        WHERE session_id = NEW.id
          AND member_id = (SELECT member_id FROM local_profile_members LIMIT 1)
      )
  );
END;
