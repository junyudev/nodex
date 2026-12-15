PRAGMA legacy_alter_table=ON;
DROP INDEX idx_turn_decisions_activity;
DROP INDEX idx_turn_decisions_advice;
ALTER TABLE page_turn_decisions RENAME TO page_turn_decisions_v234;
CREATE TABLE page_turn_decisions (
  id TEXT PRIMARY KEY,
  library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  project_id TEXT,
  page_id TEXT NOT NULL REFERENCES pages(block_id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id),
  episode TEXT,
  action TEXT NOT NULL CHECK(action IN ('reply','answer','accept')),
  session_id TEXT,
  actor_json TEXT NOT NULL CHECK(json_valid(actor_json)),
  advice_id TEXT,
  rationale TEXT,
  decision_session_id TEXT,
  created_at TEXT NOT NULL
) WITHOUT ROWID, STRICT;
INSERT INTO page_turn_decisions SELECT * FROM page_turn_decisions_v234 WHERE action<>'settle';
DROP TABLE page_turn_decisions_v234;
CREATE INDEX idx_turn_decisions_activity ON page_turn_decisions(library_id,created_at,id);
CREATE INDEX idx_turn_decisions_advice ON page_turn_decisions(advice_id) WHERE advice_id IS NOT NULL;
PRAGMA legacy_alter_table=OFF;
DROP TRIGGER IF EXISTS turn_chat_waits_delete;
DROP TRIGGER IF EXISTS turn_chat_waits_update;
DROP TRIGGER IF EXISTS turn_chat_waits_insert;
DROP TRIGGER IF EXISTS chat_waits_end_on_closed_work_update;
DROP TRIGGER IF EXISTS chat_waits_end_on_closed_work_insert;
DROP TRIGGER IF EXISTS chat_waits_end_on_report;
DROP TRIGGER IF EXISTS chat_waits_end_on_archive;
DROP TRIGGER IF EXISTS chat_wait_work_ending;
DROP VIEW IF EXISTS chat_wait_work_endings;
DROP TABLE IF EXISTS chat_waits;
PRAGMA legacy_alter_table=ON;
DROP TABLE automation_decision_script_triggers;
DROP TABLE automation_script_triggers;
ALTER TABLE automations RENAME TO automations_previous;
CREATE TABLE automations (
  automation_id TEXT PRIMARY KEY,
  owner_member_id TEXT NOT NULL REFERENCES members(id),
  scope_project_id TEXT REFERENCES projects(id),
  condition_text TEXT NOT NULL,
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('clock','event')),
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
  CHECK (
    (trigger_kind = 'clock' AND rrule IS NOT NULL AND timezone IS NOT NULL
      AND jitter_salt IS NOT NULL AND event_filter_json IS NULL)
    OR
    (trigger_kind = 'event' AND kind = 'cron' AND event_filter_json IS NOT NULL
      AND rrule IS NULL AND timezone IS NULL AND jitter_salt IS NULL AND next_run_at IS NULL)
  )
) WITHOUT ROWID;
INSERT INTO automations(automation_id,owner_member_id,scope_project_id,condition_text,trigger_kind,timezone,jitter_salt,schedule_revision,kind,status,target_session_id,name,prompt,rrule,event_filter_json,model,reasoning_effort,service_tier,cwds_json,execution_environment,local_environment_config_path,next_run_at,last_run_at,created_at,updated_at,automation_revision,notification_policy,project_id,agent_backend_driver,agent_backend_instance_id,mode,runbook_page_id)
SELECT automation_id,owner_member_id,scope_project_id,condition_text,trigger_kind,timezone,jitter_salt,schedule_revision,kind,status,target_session_id,name,prompt,rrule,event_filter_json,model,reasoning_effort,service_tier,cwds_json,execution_environment,local_environment_config_path,next_run_at,last_run_at,created_at,updated_at,automation_revision,notification_policy,project_id,agent_backend_driver,agent_backend_instance_id,mode,runbook_page_id
FROM automations_previous WHERE trigger_kind<>'script';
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
  trigger TEXT NOT NULL DEFAULT 'schedule' CHECK(trigger IN ('manual','schedule','inbox','event')),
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
  updated_at_ms INTEGER NOT NULL
, waiting_in_inbox INTEGER NOT NULL DEFAULT 0
  CHECK (waiting_in_inbox IN (0,1) AND (waiting_in_inbox=0 OR status IN ('held','failed'))), assessment_json TEXT CHECK(assessment_json IS NULL OR json_valid(assessment_json)), actor_json TEXT CHECK(actor_json IS NULL OR json_valid(actor_json)), decision_session_id TEXT REFERENCES nodex_decision_runs(session_id) ON DELETE SET NULL) WITHOUT ROWID, STRICT;
INSERT INTO automation_decisions(dispatch_id,automation_name,automation_id,status,page_id,automation_revision,mode,trigger,reason,frozen_action_json,frozen_authority_json,inbox_project_id,first_scheduled_for_ms,last_scheduled_for_ms,missed_count,hold_basis_json,admission_prompt,admission_agent_json,admitted_at_ms,due_at_ms,failure_json,archived_at_ms,settled_at_ms,created_at_ms,updated_at_ms,waiting_in_inbox,assessment_json,actor_json,decision_session_id)
SELECT dispatch_id,automation_name,automation_id,status,page_id,automation_revision,mode,trigger,reason,frozen_action_json,frozen_authority_json,inbox_project_id,first_scheduled_for_ms,last_scheduled_for_ms,missed_count,hold_basis_json,admission_prompt,admission_agent_json,admitted_at_ms,due_at_ms,failure_json,archived_at_ms,settled_at_ms,created_at_ms,updated_at_ms,waiting_in_inbox,assessment_json,actor_json,decision_session_id
FROM automation_decisions_previous WHERE trigger<>'script' AND automation_id IN (SELECT automation_id FROM automations);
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
PRAGMA legacy_alter_table=OFF;
