-- Settling a reply or failed Turn's chat from the Inbox is that Turn's decision: Activity records
-- it, and the advice it confirms, beside replies, answers and accepts.
PRAGMA legacy_alter_table=ON;
DROP INDEX idx_turn_decisions_activity;
DROP INDEX idx_turn_decisions_advice;
ALTER TABLE page_turn_decisions RENAME TO page_turn_decisions_v233;
CREATE TABLE page_turn_decisions (
  id TEXT PRIMARY KEY,
  library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  project_id TEXT,
  page_id TEXT NOT NULL REFERENCES pages(block_id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id),
  episode TEXT,
  action TEXT NOT NULL CHECK(action IN ('reply','answer','accept','settle')),
  session_id TEXT,
  actor_json TEXT NOT NULL CHECK(json_valid(actor_json)),
  advice_id TEXT,
  rationale TEXT,
  decision_session_id TEXT,
  created_at TEXT NOT NULL
) WITHOUT ROWID, STRICT;
INSERT INTO page_turn_decisions(id,library_id,project_id,page_id,member_id,episode,action,session_id,
  actor_json,advice_id,rationale,decision_session_id,created_at)
SELECT id,library_id,project_id,page_id,member_id,episode,action,session_id,actor_json,advice_id,
  rationale,decision_session_id,created_at FROM page_turn_decisions_v233;
DROP TABLE page_turn_decisions_v233;
CREATE INDEX idx_turn_decisions_activity ON page_turn_decisions(library_id,created_at,id);
CREATE INDEX idx_turn_decisions_advice ON page_turn_decisions(advice_id) WHERE advice_id IS NOT NULL;
PRAGMA legacy_alter_table=OFF;
-- A Wait is one condition Nodex watches for a chat. It ends in exactly one wake, unless the
-- Agent, a person or the end of the chat's work cancels it. Core composes the wake; the Host
-- observes the condition and delivers the wake.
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
CREATE INDEX chat_waits_session ON chat_waits(session_id, created_at_ms, id);
CREATE INDEX chat_waits_live ON chat_waits(library_id, id)
  WHERE state = 'waiting' OR wake_state IN ('pending','delivering');
CREATE UNIQUE INDEX chat_waits_live_condition ON chat_waits(session_id, condition_key)
  WHERE state = 'waiting';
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
-- Script triggers: an Automation may start when a command it runs reports new records.
PRAGMA legacy_alter_table=ON;
ALTER TABLE automations RENAME TO automations_previous;
CREATE TABLE automations (
  automation_id TEXT PRIMARY KEY,
  owner_member_id TEXT NOT NULL REFERENCES members(id),
  scope_project_id TEXT REFERENCES projects(id),
  condition_text TEXT NOT NULL,
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('clock','event','script')),
  timezone TEXT,
  jitter_salt TEXT,
  schedule_revision INTEGER NOT NULL DEFAULT 1 CHECK (schedule_revision >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('cron','heartbeat')),
  status TEXT NOT NULL CHECK (status IN ('ACTIVE','PAUSED','DELETED')),
  target_session_id TEXT,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL DEFAULT '',
  rrule TEXT,
  event_filter_json TEXT CHECK (event_filter_json IS NULL OR json_valid(event_filter_json)),
  model TEXT CHECK (model IS NULL OR length(trim(model)) BETWEEN 1 AND 512),
  reasoning_effort TEXT CHECK (reasoning_effort IS NULL OR length(trim(reasoning_effort)) BETWEEN 1 AND 64),
  service_tier TEXT CHECK (service_tier IS NULL OR length(trim(service_tier)) BETWEEN 1 AND 64),
  cwds_json TEXT NOT NULL DEFAULT '[]',
  execution_environment TEXT NOT NULL DEFAULT 'worktree' CHECK (execution_environment IN ('local','worktree')),
  local_environment_config_path TEXT,
  next_run_at INTEGER,
  last_run_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  automation_revision INTEGER NOT NULL DEFAULT 1 CHECK (automation_revision >= 1),
  notification_policy TEXT NOT NULL DEFAULT 'when_reported' CHECK(notification_policy IN ('when_reported','every_run')),
  project_id TEXT CHECK (project_id IS NULL OR (project_id = trim(project_id) AND length(project_id) BETWEEN 1 AND 512)),
  agent_backend_driver TEXT NOT NULL DEFAULT 'codex' CHECK (agent_backend_driver = trim(agent_backend_driver) AND length(agent_backend_driver) BETWEEN 1 AND 64),
  agent_backend_instance_id TEXT NOT NULL DEFAULT 'codex' CHECK (agent_backend_instance_id = trim(agent_backend_instance_id) AND length(agent_backend_instance_id) BETWEEN 1 AND 64),
  mode TEXT NOT NULL DEFAULT 'run' CHECK (mode IN ('dry_run','ask_first','run')),
  runbook_page_id TEXT,
  script_command TEXT CHECK (script_command IS NULL OR length(trim(script_command)) BETWEEN 1 AND 8192),
  script_interval_ms INTEGER CHECK (script_interval_ms IS NULL OR script_interval_ms BETWEEN 30000 AND 86400000),
  script_working_directory TEXT CHECK (script_working_directory IS NULL OR length(script_working_directory) BETWEEN 1 AND 16384),
  CHECK (
    (trigger_kind = 'clock' AND rrule IS NOT NULL AND timezone IS NOT NULL
      AND jitter_salt IS NOT NULL AND event_filter_json IS NULL AND script_command IS NULL)
    OR
    (trigger_kind = 'event' AND kind = 'cron' AND event_filter_json IS NOT NULL
      AND rrule IS NULL AND timezone IS NULL AND jitter_salt IS NULL AND next_run_at IS NULL
      AND script_command IS NULL)
    OR
    (trigger_kind = 'script' AND script_command IS NOT NULL AND script_interval_ms IS NOT NULL
      AND script_working_directory IS NOT NULL AND rrule IS NULL AND timezone IS NULL
      AND jitter_salt IS NULL AND event_filter_json IS NULL)
  ),
  CHECK ((script_command IS NULL) = (script_interval_ms IS NULL)
    AND (script_command IS NULL) = (script_working_directory IS NULL))
) WITHOUT ROWID;
INSERT INTO automations(automation_id,owner_member_id,scope_project_id,condition_text,trigger_kind,timezone,jitter_salt,schedule_revision,kind,status,target_session_id,name,prompt,rrule,event_filter_json,model,reasoning_effort,service_tier,cwds_json,execution_environment,local_environment_config_path,next_run_at,last_run_at,created_at,updated_at,automation_revision,notification_policy,project_id,agent_backend_driver,agent_backend_instance_id,mode,runbook_page_id)
SELECT automation_id,owner_member_id,scope_project_id,condition_text,trigger_kind,timezone,jitter_salt,schedule_revision,kind,status,target_session_id,name,prompt,rrule,event_filter_json,model,reasoning_effort,service_tier,cwds_json,execution_environment,local_environment_config_path,next_run_at,last_run_at,created_at,updated_at,automation_revision,notification_policy,project_id,agent_backend_driver,agent_backend_instance_id,mode,runbook_page_id
FROM automations_previous;
DROP TABLE automations_previous;
ALTER TABLE automation_decisions RENAME TO automation_decisions_previous;
CREATE TABLE automation_decisions (
  dispatch_id TEXT PRIMARY KEY,
  automation_name TEXT NOT NULL DEFAULT '',
  automation_id TEXT NOT NULL REFERENCES automations(automation_id),
  status TEXT NOT NULL CHECK (status IN ('held','admitted','completed','failed','skipped','withdrawn')),
  page_id TEXT,
  automation_revision INTEGER NOT NULL DEFAULT 1,
  mode TEXT NOT NULL DEFAULT 'ask_first' CHECK(mode IN ('dry_run','ask_first','run')),
  trigger TEXT NOT NULL DEFAULT 'schedule' CHECK(trigger IN ('manual','schedule','inbox','event','script')),
  reason TEXT,
  frozen_action_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(frozen_action_json)),
  frozen_authority_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(frozen_authority_json)),
  inbox_project_id TEXT,
  first_scheduled_for_ms INTEGER NOT NULL CHECK (first_scheduled_for_ms >= 0),
  last_scheduled_for_ms INTEGER NOT NULL CHECK (last_scheduled_for_ms >= first_scheduled_for_ms),
  missed_count INTEGER NOT NULL DEFAULT 0 CHECK (missed_count BETWEEN 0 AND 4294967295),
  hold_basis_json TEXT NOT NULL CHECK (json_valid(hold_basis_json)),
  admission_prompt TEXT,
  admission_agent_json TEXT CHECK (admission_agent_json IS NULL OR json_valid(admission_agent_json)),
  admitted_at_ms INTEGER,
  due_at_ms INTEGER,
  failure_json TEXT CHECK(failure_json IS NULL OR json_valid(failure_json)),
  archived_at_ms INTEGER,
  settled_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  waiting_in_inbox INTEGER NOT NULL DEFAULT 0
    CHECK (waiting_in_inbox IN (0,1) AND (waiting_in_inbox=0 OR status IN ('held','failed'))),
  assessment_json TEXT CHECK(assessment_json IS NULL OR json_valid(assessment_json)),
  actor_json TEXT CHECK(actor_json IS NULL OR json_valid(actor_json)),
  decision_session_id TEXT REFERENCES nodex_decision_runs(session_id) ON DELETE SET NULL
) WITHOUT ROWID, STRICT;
INSERT INTO automation_decisions(dispatch_id,automation_name,automation_id,status,page_id,automation_revision,mode,trigger,reason,frozen_action_json,frozen_authority_json,inbox_project_id,first_scheduled_for_ms,last_scheduled_for_ms,missed_count,hold_basis_json,admission_prompt,admission_agent_json,admitted_at_ms,due_at_ms,failure_json,archived_at_ms,settled_at_ms,created_at_ms,updated_at_ms,waiting_in_inbox,assessment_json,actor_json,decision_session_id)
SELECT dispatch_id,automation_name,automation_id,status,page_id,automation_revision,mode,trigger,reason,frozen_action_json,frozen_authority_json,inbox_project_id,first_scheduled_for_ms,last_scheduled_for_ms,missed_count,hold_basis_json,admission_prompt,admission_agent_json,admitted_at_ms,due_at_ms,failure_json,archived_at_ms,settled_at_ms,created_at_ms,updated_at_ms,waiting_in_inbox,assessment_json,actor_json,decision_session_id
FROM automation_decisions_previous;
DROP TABLE automation_decisions_previous;
CREATE UNIQUE INDEX idx_automations_active_heartbeat
           ON automations(target_session_id)
           WHERE kind = 'heartbeat' AND status = 'ACTIVE' AND target_session_id IS NOT NULL;
CREATE TRIGGER automation_problem_resolve_on_edit AFTER UPDATE OF automation_revision ON automations WHEN NEW.automation_revision<>OLD.automation_revision
BEGIN
 UPDATE problems SET resolved_at_ms=NEW.updated_at,evidence_json=json_set(evidence_json,'$.resolution',CASE NEW.status WHEN 'DELETED' THEN 'Automation deleted' WHEN 'PAUSED' THEN 'Automation paused' ELSE 'Automation updated' END)
 WHERE kind='automation_failing' AND scope=NEW.automation_id AND resolved_at_ms IS NULL;
END;
CREATE INDEX automation_decisions_history ON automation_decisions(automation_id,CASE WHEN trigger IN ('inbox','manual') THEN COALESCE(admitted_at_ms,created_at_ms) ELSE first_scheduled_for_ms END DESC,dispatch_id);
CREATE TRIGGER automation_decision_settled AFTER UPDATE OF status ON automation_decisions WHEN NEW.status<>OLD.status
BEGIN
 UPDATE automation_decisions SET settled_at_ms=CASE WHEN NEW.status IN ('completed','failed','withdrawn','skipped') THEN NEW.updated_at_ms END WHERE dispatch_id=NEW.dispatch_id;
END;
CREATE UNIQUE INDEX idx_automation_decisions_waiting ON automation_decisions(automation_id) WHERE waiting_in_inbox=1 AND assessment_json IS NULL;
CREATE UNIQUE INDEX idx_automation_decisions_page ON automation_decisions(page_id);
CREATE INDEX idx_automation_decisions_due ON automation_decisions(due_at_ms) WHERE status='admitted';
CREATE TRIGGER automation_decisions_name_immutable BEFORE UPDATE OF automation_name ON automation_decisions WHEN OLD.automation_name<>'' AND NEW.automation_name IS NOT OLD.automation_name BEGIN SELECT RAISE(ABORT,'Automation decision names are immutable'); END;
CREATE TRIGGER turn_intake_automation AFTER UPDATE OF status ON automation_decisions
WHEN NEW.status IS NOT OLD.status AND NEW.page_id IS NOT NULL
BEGIN INSERT OR IGNORE INTO page_turn_dirty VALUES(NEW.page_id); END;
CREATE TRIGGER automation_decisions_capture_actor AFTER INSERT ON automation_decisions
WHEN NEW.actor_json IS NULL
BEGIN
 UPDATE automation_decisions SET actor_json=COALESCE((SELECT actor_json FROM local_commits WHERE finalized=0 ORDER BY commit_seq DESC LIMIT 1),json_object('type','service','kind','automations')) WHERE dispatch_id=NEW.dispatch_id;
 SELECT CASE WHEN (SELECT actor_json FROM automation_decisions WHERE dispatch_id=NEW.dispatch_id) IS NULL THEN RAISE(ABORT,'Activity facts require an admitted mutation actor') END;
END;
CREATE TABLE automation_script_triggers (
 id TEXT PRIMARY KEY,
 automation_id TEXT NOT NULL REFERENCES automations(automation_id),
 trigger_revision INTEGER NOT NULL CHECK(trigger_revision>=1),
 record_id TEXT NOT NULL CHECK(length(record_id) BETWEEN 1 AND 256),
 title TEXT CHECK(title IS NULL OR length(title) BETWEEN 1 AND 500),
 url TEXT CHECK(url IS NULL OR length(url) BETWEEN 1 AND 2048),
 body TEXT CHECK(body IS NULL OR length(body) BETWEEN 1 AND 8192),
 received_at_ms INTEGER NOT NULL CHECK(received_at_ms>=0),
 semantic_key TEXT NOT NULL UNIQUE
) WITHOUT ROWID, STRICT;
CREATE TABLE automation_decision_script_triggers (
 dispatch_id TEXT NOT NULL REFERENCES automation_decisions(dispatch_id),
 trigger_id TEXT NOT NULL REFERENCES automation_script_triggers(id),
 PRIMARY KEY(dispatch_id,trigger_id)
) WITHOUT ROWID, STRICT;
CREATE TRIGGER automation_script_triggers_immutable BEFORE UPDATE ON automation_script_triggers
BEGIN SELECT RAISE(ABORT,'Script Triggers are immutable'); END;
PRAGMA legacy_alter_table=OFF;
