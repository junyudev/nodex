DROP TRIGGER workspace_sidebar_thread_link_pending;
DROP TRIGGER workspace_sidebar_thread_relink_pending;
DROP TRIGGER workspace_sidebar_thread_host_pending;
DROP TRIGGER workspace_sidebar_session_membership_pending;
DELETE FROM workspace_sidebar_section_host_links WHERE section_id = 'sidebar:pinned';
DROP TRIGGER workspace_sidebar_session_pin_insert_pending;
DROP TRIGGER workspace_sidebar_session_pin_update_pending;
DROP TRIGGER workspace_sidebar_session_pin_delete_pending;
DROP TRIGGER workspace_sidebar_project_pin_insert_pending;
DROP TRIGGER workspace_sidebar_project_pin_delete_pending;
DROP TRIGGER workspace_sidebar_section_item_insert_pending;
DROP TRIGGER workspace_sidebar_section_item_update_pending;
DROP TRIGGER workspace_sidebar_section_item_delete_pending;
DROP TRIGGER workspace_sidebar_section_definition_pending;
ALTER TABLE workspace_sidebar_section_host_links DROP COLUMN local_revision;
CREATE TRIGGER workspace_sidebar_section_item_insert_pending
AFTER INSERT ON workspace_sidebar_section_items
BEGIN
  UPDATE workspace_sidebar_section_host_links
  SET sync_state = 'pending', last_error = NULL
  WHERE library_id = NEW.library_id AND section_id = NEW.section_id;
END;
CREATE TRIGGER workspace_sidebar_section_item_update_pending
AFTER UPDATE OF library_id, section_id, rank_key ON workspace_sidebar_section_items
BEGIN
  UPDATE workspace_sidebar_section_host_links
  SET sync_state = 'pending', last_error = NULL
  WHERE (library_id = OLD.library_id AND section_id = OLD.section_id)
     OR (library_id = NEW.library_id AND section_id = NEW.section_id);
END;
CREATE TRIGGER workspace_sidebar_section_item_delete_pending
AFTER DELETE ON workspace_sidebar_section_items
BEGIN
  UPDATE workspace_sidebar_section_host_links
  SET sync_state = 'pending', last_error = NULL
  WHERE library_id = OLD.library_id AND section_id = OLD.section_id;
END;
CREATE TRIGGER workspace_sidebar_section_definition_pending
AFTER UPDATE OF name, lifecycle ON workspace_sidebar_sections
WHEN NEW.kind = 'custom'
BEGIN
  UPDATE workspace_sidebar_section_host_links
  SET sync_state = CASE WHEN NEW.lifecycle = 'deleted' THEN 'delete_pending' ELSE 'pending' END,
      last_error = NULL
  WHERE library_id = NEW.library_id AND section_id = NEW.section_id;
END;
