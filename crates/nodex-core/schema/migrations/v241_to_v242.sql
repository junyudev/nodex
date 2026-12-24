-- A Page's schedule becomes one thing Core owns: rules, records and reminders in their own
-- tables, no longer two Data Source Properties, four Page Properties and a derived index.
-- Rust reads the old plan before this script and writes the new one after it.
DROP TABLE core_reminder_leases;
DROP TABLE reminder_snoozes;
DROP TABLE reminder_receipts;
DROP TABLE recurrence_exceptions;
DROP TABLE scheduled_page_index;
CREATE TABLE page_schedules (
  page_id TEXT PRIMARY KEY,
  library_id TEXT NOT NULL,
  zone TEXT,
  reminders_json TEXT NOT NULL,
  rules_json TEXT NOT NULL,
  first_day TEXT NOT NULL,
  last_day TEXT,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (page_id, library_id)
    REFERENCES blocks(id, library_id) ON UPDATE CASCADE ON DELETE CASCADE,
  CHECK (length(first_day) = 10),
  CHECK (last_day IS NULL OR (length(last_day) = 10 AND last_day >= first_day)),
  CHECK (json_valid(reminders_json) AND json_type(reminders_json) = 'array'),
  CHECK (json_valid(rules_json) AND json_type(rules_json) = 'array')
) WITHOUT ROWID, STRICT;
CREATE TABLE page_occurrences (
  page_id TEXT NOT NULL REFERENCES page_schedules(page_id) ON DELETE CASCADE,
  key TEXT NOT NULL CHECK (length(key) BETWEEN 1 AND 128),
  start_local TEXT,
  length INTEGER CHECK (length >= 1),
  state TEXT CHECK (state IN ('done', 'skipped', 'proposed')),
  settled_at TEXT,
  proposal_json TEXT CHECK (json_valid(proposal_json)),
  PRIMARY KEY (page_id, key),
  CHECK ((start_local IS NULL) = (length IS NULL)),
  CHECK ((start_local IS NULL) = (state IS 'skipped')),
  CHECK ((settled_at IS NULL) = (state IS NOT 'done')),
  CHECK ((proposal_json IS NULL) = (state IS NOT 'proposed'))
) WITHOUT ROWID, STRICT;
CREATE TABLE calendar_subscriptions (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  library_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  url TEXT NOT NULL CHECK (length(url) BETWEEN 1 AND 2048),
  name TEXT CHECK (length(trim(name)) BETWEEN 1 AND 256),
  feed_name TEXT,
  etag TEXT,
  refreshed_at TEXT,
  problem TEXT CHECK (problem IN ('unreachable', 'refused', 'not_a_calendar', 'too_large')),
  created_at TEXT NOT NULL,
  UNIQUE (member_id, library_id, url),
  FOREIGN KEY (member_id, library_id)
    REFERENCES members(id, library_id) ON DELETE CASCADE
) WITHOUT ROWID, STRICT;
CREATE TABLE calendar_events (
  subscription_id TEXT NOT NULL REFERENCES calendar_subscriptions(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  first_day TEXT NOT NULL CHECK (length(first_day) = 10),
  last_day TEXT CHECK (length(last_day) = 10),
  event_json TEXT NOT NULL CHECK (json_valid(event_json)),
  PRIMARY KEY (subscription_id, id)
) WITHOUT ROWID, STRICT;
CREATE TABLE reminder_receipts (
  page_id TEXT NOT NULL,
  library_id TEXT NOT NULL,
  occurrence_key TEXT NOT NULL,
  delivered_at_ms INTEGER NOT NULL CHECK (delivered_at_ms >= 0),
  PRIMARY KEY (page_id, occurrence_key),
  FOREIGN KEY (page_id, library_id)
    REFERENCES blocks(id, library_id) ON UPDATE CASCADE ON DELETE CASCADE
) WITHOUT ROWID, STRICT;
CREATE TABLE reminder_snoozes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  library_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  occurrence_key TEXT NOT NULL,
  due_at_ms INTEGER NOT NULL CHECK (due_at_ms >= 0),
  created_at_ms INTEGER NOT NULL CHECK (created_at_ms >= 0),
  consumed_at_ms INTEGER,
  FOREIGN KEY (page_id, library_id)
    REFERENCES blocks(id, library_id) ON UPDATE CASCADE ON DELETE CASCADE
) STRICT;
CREATE TABLE core_reminder_leases (
  lease_id TEXT PRIMARY KEY,
  library_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  occurrence_key TEXT NOT NULL,
  start_local TEXT NOT NULL,
  length INTEGER NOT NULL CHECK (length >= 1),
  due_at_ms INTEGER NOT NULL CHECK (due_at_ms >= 0),
  title TEXT NOT NULL,
  attempt INTEGER NOT NULL CHECK (attempt BETWEEN 1 AND 4294967295),
  status TEXT NOT NULL CHECK (status IN ('claimed', 'completed', 'failed', 'cancelled')),
  claimed_at_ms INTEGER NOT NULL CHECK (claimed_at_ms >= 0),
  expires_at_ms INTEGER NOT NULL CHECK (expires_at_ms > claimed_at_ms),
  settled_at_ms INTEGER,
  retry_at_ms INTEGER,
  reason_code TEXT,
  UNIQUE (page_id, occurrence_key, attempt),
  FOREIGN KEY (page_id, library_id)
    REFERENCES blocks(id, library_id) ON UPDATE CASCADE ON DELETE CASCADE,
  CHECK (length(lease_id) BETWEEN 1 AND 512),
  CHECK (length(title) <= 16384),
  CHECK (settled_at_ms IS NULL OR settled_at_ms >= claimed_at_ms),
  CHECK (reason_code IS NULL OR length(reason_code) BETWEEN 1 AND 128),
  CHECK (
    (status = 'claimed' AND settled_at_ms IS NULL)
    OR (status <> 'claimed' AND settled_at_ms IS NOT NULL)
  )
) WITHOUT ROWID, STRICT;
CREATE INDEX idx_page_schedules_days
  ON page_schedules(library_id, first_day, last_day);
CREATE INDEX idx_reminder_snoozes_pending
  ON reminder_snoozes(library_id, due_at_ms) WHERE consumed_at_ms IS NULL;
CREATE UNIQUE INDEX idx_core_reminder_leases_claimed
  ON core_reminder_leases(page_id, occurrence_key) WHERE status = 'claimed';
CREATE INDEX idx_core_reminder_leases_expiry
  ON core_reminder_leases(status, expires_at_ms, lease_id);

-- The layout of a View can be a calendar.
CREATE TABLE database_views_v242 (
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
  CHECK (layout IN ('board', 'list', 'calendar')),
  CHECK (lifecycle IN ('active', 'deleted')),
  CHECK (json_valid(config_json) AND json_type(config_json) = 'object')
) WITHOUT ROWID, STRICT;
INSERT INTO database_views_v242 SELECT * FROM database_views;
DROP TABLE database_views;
ALTER TABLE database_views_v242 RENAME TO database_views;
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

UPDATE data_sources SET schema_revision = schema_revision + 1
WHERE id IN (SELECT data_source_id FROM data_source_properties
  WHERE id IN ('scheduled_start', 'scheduled_end') AND lifecycle = 'active');
DELETE FROM data_source_page_layout_entries
WHERE property_id IN ('scheduled_start', 'scheduled_end');
DELETE FROM data_source_property_values
WHERE property_id IN ('scheduled_start', 'scheduled_end');
DELETE FROM data_source_properties WHERE id IN ('scheduled_start', 'scheduled_end');
DELETE FROM block_properties WHERE property_key IN (
  'schedule.isAllDay', 'schedule.timezone', 'recurrence.config', 'reminders.config'
);
UPDATE page_read_model SET
  database_values_json = json_remove(database_values_json, '$.scheduled_start', '$.scheduled_end'),
  intrinsic_properties_json = json_remove(intrinsic_properties_json,
    '$."schedule.isAllDay"', '$."schedule.timezone"', '$."recurrence.config"',
    '$."reminders.config"'),
  property_revisions_json = json_remove(property_revisions_json,
    '$.database.scheduled_start', '$.database.scheduled_end',
    '$.intrinsic."schedule.isAllDay"', '$.intrinsic."schedule.timezone"',
    '$.intrinsic."recurrence.config"', '$.intrinsic."reminders.config"'),
  projection_version = projection_version + 1;

-- A date can be a day, a time or an instant, alone or as a range, so one Property type holds them.
CREATE TABLE data_source_properties_v242 (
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
    'text', 'number', 'checkbox', 'select', 'multi_select', 'date', 'relation'
  )),
  CHECK (lifecycle IN ('active', 'deleted')),
  CHECK (json_valid(config_json) AND json_type(config_json) = 'object')
) WITHOUT ROWID;
INSERT INTO data_source_properties_v242(data_source_id, id, name, value_type, config_json, rank_key, lifecycle, schema_revision,
  created_at, updated_at)
SELECT data_source_id, id, name, iif(value_type = 'datetime', 'date', value_type), config_json, rank_key, lifecycle, schema_revision,
  created_at, updated_at
FROM data_source_properties;
DROP TABLE data_source_properties;
ALTER TABLE data_source_properties_v242 RENAME TO data_source_properties;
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
CREATE TABLE data_source_property_values_v242 (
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
    'text', 'number', 'checkbox', 'select', 'multi_select', 'date', 'relation'
  )),
  CHECK (json_valid(value_json)),
  CHECK (value_type <> 'relation' OR json_type(value_json) = 'null')
) WITHOUT ROWID;
INSERT INTO data_source_property_values_v242(data_source_id, membership_id, property_id, value_type, value_json, revision, updated_at)
SELECT data_source_id, membership_id, property_id, iif(value_type = 'datetime', 'date', value_type), value_json, revision, updated_at
FROM data_source_property_values;
DROP TABLE data_source_property_values;
ALTER TABLE data_source_property_values_v242 RENAME TO data_source_property_values;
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
