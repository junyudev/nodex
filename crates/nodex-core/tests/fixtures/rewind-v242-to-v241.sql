PRAGMA legacy_alter_table = ON;
DROP TABLE calendar_events;
DROP TABLE calendar_subscriptions;
DROP TABLE page_occurrences;
DROP TABLE page_schedules;
DROP TABLE core_reminder_leases;
DROP TABLE reminder_snoozes;
DROP TABLE reminder_receipts;
CREATE TABLE "recurrence_exceptions" (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  library_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  occurrence_start TEXT NOT NULL,
  exception_type TEXT NOT NULL,
  override_start TEXT,
  override_end TEXT,
  override_reminders_json TEXT,
  created TEXT NOT NULL,
  FOREIGN KEY (page_id, library_id)
    REFERENCES blocks(id, library_id) ON UPDATE CASCADE ON DELETE CASCADE,
  CHECK (exception_type IN ('skip', 'override_time'))
) STRICT;
CREATE TABLE "reminder_receipts" (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE RESTRICT,
  page_id TEXT NOT NULL,
  occurrence_start TEXT NOT NULL,
  reminder_offset_minutes INTEGER NOT NULL,
  delivered_at TEXT NOT NULL,
  FOREIGN KEY (page_id, library_id)
    REFERENCES blocks(id, library_id) ON UPDATE CASCADE ON DELETE CASCADE
) STRICT;
CREATE TABLE "reminder_snoozes" (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE RESTRICT,
  page_id TEXT NOT NULL,
  occurrence_start TEXT NOT NULL,
  due_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  consumed_at TEXT,
  FOREIGN KEY (page_id, library_id)
    REFERENCES blocks(id, library_id) ON UPDATE CASCADE ON DELETE CASCADE
) STRICT;
CREATE TABLE "scheduled_page_index" (
  page_block_id TEXT PRIMARY KEY,
  library_id TEXT NOT NULL,
  lifecycle TEXT NOT NULL,
  scheduled_start TEXT,
  scheduled_end TEXT,
  is_all_day INTEGER NOT NULL DEFAULT 0 CHECK (is_all_day IN (0, 1)),
  recurrence_json TEXT NOT NULL DEFAULT 'null',
  reminders_json TEXT NOT NULL DEFAULT '[]',
  schedule_timezone TEXT,
  source_metadata_revision INTEGER NOT NULL CHECK (source_metadata_revision >= 1),
  updated_at TEXT NOT NULL,
  FOREIGN KEY (page_block_id, library_id)
    REFERENCES blocks(id, library_id) ON UPDATE CASCADE ON DELETE CASCADE,
  CHECK (lifecycle IN ('active', 'archived', 'deleted')),
  CHECK (scheduled_end IS NULL OR scheduled_start IS NULL OR scheduled_end > scheduled_start),
  CHECK (is_all_day = 0 OR (scheduled_start IS NOT NULL AND scheduled_end IS NOT NULL)),
  CHECK (json_valid(recurrence_json) AND json_type(recurrence_json) IN ('null', 'object')),
  CHECK (json_valid(reminders_json) AND json_type(reminders_json) = 'array')
) WITHOUT ROWID, STRICT;
CREATE TABLE "core_reminder_leases" (
  lease_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  receipt_project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE RESTRICT,
  page_id TEXT NOT NULL,
  occurrence_start_ms INTEGER NOT NULL CHECK (occurrence_start_ms >= 0),
  reminder_offset_minutes INTEGER NOT NULL,
  due_at_ms INTEGER NOT NULL CHECK (due_at_ms >= 0),
  title TEXT NOT NULL,
  snooze_id INTEGER REFERENCES reminder_snoozes(id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL CHECK (attempt BETWEEN 1 AND 4294967295),
  status TEXT NOT NULL CHECK (status IN ('claimed', 'completed', 'failed', 'cancelled')),
  claimed_at_ms INTEGER NOT NULL CHECK (claimed_at_ms >= 0),
  expires_at_ms INTEGER NOT NULL CHECK (expires_at_ms > claimed_at_ms),
  settled_at_ms INTEGER,
  retry_at_ms INTEGER,
  reason_code TEXT,
  UNIQUE (receipt_project_id, page_id, occurrence_start_ms, reminder_offset_minutes, attempt),
  FOREIGN KEY (page_id, library_id)
    REFERENCES blocks(id, library_id) ON UPDATE CASCADE ON DELETE CASCADE,
  CHECK (length(lease_id) BETWEEN 1 AND 512),
  CHECK (length(title) <= 16384),
  CHECK (settled_at_ms IS NULL OR settled_at_ms >= claimed_at_ms),
  CHECK (retry_at_ms IS NULL OR retry_at_ms >= 0),
  CHECK (reason_code IS NULL OR length(reason_code) BETWEEN 1 AND 128),
  CHECK (
    (status = 'claimed' AND settled_at_ms IS NULL)
    OR (status <> 'claimed' AND settled_at_ms IS NOT NULL)
  )
) WITHOUT ROWID, STRICT;
CREATE INDEX idx_recurrence_exceptions_lookup
  ON recurrence_exceptions(library_id, page_id, occurrence_start);
CREATE UNIQUE INDEX idx_recurrence_exceptions_unique
  ON recurrence_exceptions(library_id, page_id, occurrence_start);
CREATE INDEX idx_reminder_receipts_lookup
  ON reminder_receipts(project_id, delivered_at DESC);
CREATE UNIQUE INDEX idx_reminder_receipts_unique
  ON reminder_receipts(project_id, page_id, occurrence_start, reminder_offset_minutes);
CREATE INDEX idx_reminder_snoozes_lookup
  ON reminder_snoozes(project_id, due_at, consumed_at);
CREATE INDEX idx_scheduled_page_index_due
  ON scheduled_page_index(library_id, scheduled_start, page_block_id)
  WHERE lifecycle = 'active' AND scheduled_start IS NOT NULL;
CREATE UNIQUE INDEX idx_core_reminder_leases_active_coordinate
  ON core_reminder_leases(
    receipt_project_id, page_id, occurrence_start_ms, reminder_offset_minutes
  ) WHERE status = 'claimed';
CREATE INDEX idx_core_reminder_leases_inbox
  ON core_reminder_leases(status, expires_at_ms, due_at_ms, lease_id);
CREATE TRIGGER recurrence_exceptions_require_page_insert BEFORE INSERT ON recurrence_exceptions
WHEN NOT EXISTS (
  SELECT 1 FROM blocks block
  WHERE block.id = NEW.page_id AND block.library_id = NEW.library_id AND block.type = 'page'
) BEGIN
  SELECT RAISE(ABORT, 'Recurrence exception owner must be a Page in the Library');
END;
CREATE TRIGGER recurrence_exceptions_require_page_update
BEFORE UPDATE OF page_id, library_id ON recurrence_exceptions
WHEN NOT EXISTS (
  SELECT 1 FROM blocks block
  WHERE block.id = NEW.page_id AND block.library_id = NEW.library_id AND block.type = 'page'
) BEGIN
  SELECT RAISE(ABORT, 'Recurrence exception owner must be a Page in the Library');
END;
CREATE TRIGGER reminder_receipts_validate_insert BEFORE INSERT ON reminder_receipts
WHEN NOT EXISTS (
  SELECT 1 FROM projects project
  JOIN blocks page ON page.id = NEW.page_id AND page.library_id = project.library_id
  WHERE project.id = NEW.project_id AND project.library_id = NEW.library_id
    AND page.type = 'page'
) BEGIN
  SELECT RAISE(ABORT, 'Reminder receipt Project and Page must share a Library');
END;
CREATE TRIGGER reminder_receipts_validate_update
BEFORE UPDATE OF project_id, library_id, page_id ON reminder_receipts
WHEN NOT EXISTS (
  SELECT 1 FROM projects project
  JOIN blocks page ON page.id = NEW.page_id AND page.library_id = project.library_id
  WHERE project.id = NEW.project_id AND project.library_id = NEW.library_id
    AND page.type = 'page'
) BEGIN
  SELECT RAISE(ABORT, 'Reminder receipt Project and Page must share a Library');
END;
CREATE TRIGGER reminder_snoozes_validate_insert BEFORE INSERT ON reminder_snoozes
WHEN NOT EXISTS (
  SELECT 1 FROM projects project
  JOIN blocks page ON page.id = NEW.page_id AND page.library_id = project.library_id
  WHERE project.id = NEW.project_id AND project.library_id = NEW.library_id
    AND page.type = 'page'
) BEGIN
  SELECT RAISE(ABORT, 'Reminder snooze Project and Page must share a Library');
END;
CREATE TRIGGER reminder_snoozes_validate_update
BEFORE UPDATE OF project_id, library_id, page_id ON reminder_snoozes
WHEN NOT EXISTS (
  SELECT 1 FROM projects project
  JOIN blocks page ON page.id = NEW.page_id AND page.library_id = project.library_id
  WHERE project.id = NEW.project_id AND project.library_id = NEW.library_id
    AND page.type = 'page'
) BEGIN
  SELECT RAISE(ABORT, 'Reminder snooze Project and Page must share a Library');
END;
CREATE TRIGGER scheduled_page_index_require_page_insert BEFORE INSERT ON scheduled_page_index
WHEN NOT EXISTS (
  SELECT 1 FROM blocks block
  JOIN pages page ON page.block_id = block.id AND page.library_id = block.library_id
  JOIN block_documents ownership
    ON ownership.block_id = page.block_id
   AND ownership.document_id = page.document_id
   AND ownership.library_id = page.library_id
  WHERE block.id = NEW.page_block_id AND block.library_id = NEW.library_id
    AND block.type = 'page'
    AND block.lifecycle = NEW.lifecycle
    AND block.metadata_revision = NEW.source_metadata_revision
) BEGIN
  SELECT RAISE(ABORT, 'Scheduled Page index owner must be a Page in the Library');
END;
CREATE TRIGGER scheduled_page_index_require_page_update
BEFORE UPDATE OF page_block_id, library_id, lifecycle, source_metadata_revision
ON scheduled_page_index
WHEN NOT EXISTS (
  SELECT 1 FROM blocks block
  JOIN pages page ON page.block_id = block.id AND page.library_id = block.library_id
  JOIN block_documents ownership
    ON ownership.block_id = page.block_id
   AND ownership.document_id = page.document_id
   AND ownership.library_id = page.library_id
  WHERE block.id = NEW.page_block_id AND block.library_id = NEW.library_id
    AND block.type = 'page'
    AND block.lifecycle = NEW.lifecycle
    AND block.metadata_revision = NEW.source_metadata_revision
) BEGIN
  SELECT RAISE(ABORT, 'Scheduled Page index owner must be a Page in the Library');
END;
CREATE TABLE database_views_v241 (
  id TEXT PRIMARY KEY,
  database_block_id TEXT NOT NULL,
  data_source_id TEXT NOT NULL,
  name TEXT NOT NULL,
  layout TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  rank_key TEXT NOT NULL,
  lifecycle TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (database_block_id)
    REFERENCES database_containers(block_id) ON DELETE CASCADE,
  FOREIGN KEY (data_source_id, database_block_id)
    REFERENCES data_sources(id, home_database_block_id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  CHECK (layout IN ('board', 'list')),
  CHECK (lifecycle IN ('active', 'deleted')),
  CHECK (json_valid(config_json) AND json_type(config_json) = 'object')
) WITHOUT ROWID, STRICT;
INSERT INTO database_views_v241 SELECT * FROM database_views;
DROP TABLE database_views;
ALTER TABLE database_views_v241 RENAME TO database_views;
CREATE INDEX idx_database_views_database_order
  ON database_views(database_block_id, lifecycle, rank_key, id);
CREATE INDEX idx_database_views_source
  ON database_views(data_source_id, lifecycle, id);
CREATE TRIGGER database_views_preserve_container_default_update
BEFORE UPDATE OF database_block_id, lifecycle ON database_views
WHEN EXISTS (
  SELECT 1 FROM database_containers container
  WHERE container.default_view_id = OLD.id
    AND (NEW.database_block_id <> container.block_id OR NEW.lifecycle <> 'active')
)
BEGIN
  SELECT RAISE(ABORT, 'A Database default View must remain active and owned');
END;
CREATE TRIGGER database_views_preserve_container_default_delete
BEFORE DELETE ON database_views
WHEN EXISTS (
  SELECT 1 FROM database_containers container
  WHERE container.default_view_id = OLD.id
)
BEGIN
  SELECT RAISE(ABORT, 'A Database default View cannot be deleted');
END;
CREATE TRIGGER database_view_order_new_view
AFTER INSERT ON database_views
BEGIN
  INSERT INTO database_view_order_state(view_id, active_generation, pending_generation, import_enabled, phase)
  SELECT NEW.id, CASE WHEN has_members THEN NULL ELSE 1 END,
    CASE WHEN has_members THEN 1 ELSE NULL END, 0,
    CASE WHEN has_members THEN 'implicit' ELSE 'ready' END
  FROM (SELECT EXISTS(SELECT 1 FROM data_source_page_memberships
    WHERE data_source_id = NEW.data_source_id AND removed_at IS NULL) AS has_members);
END;

-- Dates and times were two Property types.
CREATE TABLE data_source_properties_v241 (
  data_source_id TEXT NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  value_type TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  rank_key TEXT NOT NULL,
  lifecycle TEXT NOT NULL DEFAULT 'active',
  schema_revision INTEGER NOT NULL DEFAULT 1 CHECK (schema_revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (data_source_id, id),
  CHECK (length(id) BETWEEN 1 AND 128),
  CHECK (length(name) BETWEEN 1 AND 256),
  CHECK (value_type IN (
    'text', 'number', 'checkbox', 'select', 'multi_select',
    'date', 'datetime', 'relation'
  )),
  CHECK (lifecycle IN ('active', 'deleted')),
  CHECK (json_valid(config_json) AND json_type(config_json) = 'object')
) WITHOUT ROWID;
INSERT INTO data_source_properties_v241(data_source_id, id, name, value_type, config_json, rank_key, lifecycle, schema_revision,
  created_at, updated_at)
SELECT data_source_id, id, name, value_type, config_json, rank_key, lifecycle, schema_revision,
  created_at, updated_at
FROM data_source_properties;
DROP TABLE data_source_properties;
ALTER TABLE data_source_properties_v241 RENAME TO data_source_properties;
CREATE INDEX idx_data_source_properties_order
  ON data_source_properties(data_source_id, lifecycle, rank_key, id);
CREATE TRIGGER data_source_relation_property_type_is_stable
BEFORE UPDATE OF value_type ON data_source_properties
WHEN NEW.value_type <> 'relation'
  AND EXISTS (
    SELECT 1 FROM data_source_relation_properties relation
    WHERE relation.data_source_id = OLD.data_source_id
      AND relation.property_id = OLD.id
  )
BEGIN
  SELECT RAISE(ABORT, 'Relation Property type is immutable');
END;
CREATE TRIGGER data_source_task_parent_property_is_standard
        BEFORE UPDATE OF data_source_id, id, value_type, config_json, lifecycle
        ON data_source_properties
        WHEN OLD.id = 'task_parent'
          AND (
            NEW.data_source_id <> OLD.data_source_id
            OR NEW.id <> OLD.id
            OR NEW.value_type <> 'relation'
            OR NEW.config_json <> '{}'
            OR NEW.lifecycle <> 'active'
          )
        BEGIN
          SELECT RAISE(ABORT, 'Task Parent is a required standard Relation Property');
        END;
CREATE TRIGGER data_source_task_parent_property_validate_insert
        BEFORE INSERT ON data_source_properties
        WHEN NEW.id = 'task_parent'
          AND (
            NEW.value_type <> 'relation'
            OR NEW.config_json <> '{}'
            OR NEW.lifecycle <> 'active'
          )
        BEGIN
          SELECT RAISE(ABORT, 'Task Parent is a required standard Relation Property');
        END;
CREATE TRIGGER data_source_task_parent_property_prevent_delete
        BEFORE DELETE ON data_source_properties
        WHEN OLD.id = 'task_parent'
          AND EXISTS (
            SELECT 1 FROM data_sources source
            WHERE source.id = OLD.data_source_id AND source.lifecycle = 'active'
          )
        BEGIN
          SELECT RAISE(ABORT, 'Task Parent is a required standard Relation Property');
        END;
CREATE TRIGGER turn_data_source_properties_insert AFTER INSERT ON data_source_properties
WHEN NEW.id IN ('status','blocked_by')
BEGIN
  INSERT INTO page_turn_dirty SELECT membership.page_block_id FROM data_source_page_memberships membership  WHERE membership.data_source_id=NEW.data_source_id ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER turn_data_source_properties_update AFTER UPDATE ON data_source_properties
WHEN NEW.id IN ('status','blocked_by')
BEGIN
  INSERT INTO page_turn_dirty SELECT membership.page_block_id FROM data_source_page_memberships membership  WHERE membership.data_source_id=NEW.data_source_id ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER turn_data_source_properties_delete AFTER DELETE ON data_source_properties
WHEN OLD.id IN ('status','blocked_by')
BEGIN
  INSERT INTO page_turn_dirty SELECT membership.page_block_id FROM data_source_page_memberships membership  WHERE membership.data_source_id=OLD.data_source_id ON CONFLICT DO NOTHING;
END;
CREATE TABLE data_source_property_values_v241 (
  data_source_id TEXT NOT NULL,
  membership_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  value_type TEXT NOT NULL,
  value_json TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (data_source_id, membership_id, property_id),
  FOREIGN KEY (membership_id, data_source_id)
    REFERENCES data_source_page_memberships(id, data_source_id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  FOREIGN KEY (data_source_id, property_id)
    REFERENCES data_source_properties(data_source_id, id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  CHECK (value_type IN (
    'text', 'number', 'checkbox', 'select', 'multi_select',
    'date', 'datetime', 'relation'
  )),
  CHECK (json_valid(value_json)),
  CHECK (value_type <> 'relation' OR json_type(value_json) = 'null')
) WITHOUT ROWID;
INSERT INTO data_source_property_values_v241(data_source_id, membership_id, property_id, value_type, value_json, revision, updated_at)
SELECT data_source_id, membership_id, property_id, value_type, value_json, revision, updated_at
FROM data_source_property_values;
DROP TABLE data_source_property_values;
ALTER TABLE data_source_property_values_v241 RENAME TO data_source_property_values;
CREATE INDEX idx_data_source_property_values_property
  ON data_source_property_values(data_source_id, property_id, membership_id);
CREATE TRIGGER data_source_property_values_require_matching_type_insert
BEFORE INSERT ON data_source_property_values
WHEN NOT EXISTS (
  SELECT 1 FROM data_source_properties property
  WHERE property.data_source_id = NEW.data_source_id
    AND property.id = NEW.property_id
    AND property.value_type = NEW.value_type
    AND property.lifecycle = 'active'
)
BEGIN
  SELECT RAISE(ABORT, 'Data Source Property value must match an active Property type');
END;
CREATE TRIGGER data_source_property_values_require_matching_type_update
BEFORE UPDATE OF data_source_id, property_id, value_type
ON data_source_property_values
WHEN NOT EXISTS (
  SELECT 1 FROM data_source_properties property
  WHERE property.data_source_id = NEW.data_source_id
    AND property.id = NEW.property_id
    AND property.value_type = NEW.value_type
    AND property.lifecycle = 'active'
)
BEGIN
  SELECT RAISE(ABORT, 'Data Source Property value must match an active Property type');
END;
CREATE TRIGGER turn_data_source_property_values_insert AFTER INSERT ON data_source_property_values
WHEN NEW.property_id='status'
BEGIN
  INSERT INTO page_turn_dirty SELECT membership.page_block_id FROM data_source_page_memberships membership  WHERE membership.id=NEW.membership_id ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER turn_data_source_property_values_update AFTER UPDATE ON data_source_property_values
WHEN NEW.property_id='status'
BEGIN
  INSERT INTO page_turn_dirty SELECT membership.page_block_id FROM data_source_page_memberships membership  WHERE membership.id=NEW.membership_id ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER turn_data_source_property_values_delete AFTER DELETE ON data_source_property_values
WHEN OLD.property_id='status'
BEGIN
  INSERT INTO page_turn_dirty SELECT membership.page_block_id FROM data_source_page_memberships membership  WHERE membership.id=OLD.membership_id ON CONFLICT DO NOTHING;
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
PRAGMA legacy_alter_table = OFF;
