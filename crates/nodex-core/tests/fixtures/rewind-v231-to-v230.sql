PRAGMA legacy_alter_table=ON;
DROP TRIGGER automations_owner_removed;
DROP VIEW activity_facts;
DROP VIEW inbox_member_rows;
DROP VIEW inbox_rows;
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
  notification_policy TEXT CHECK (notification_policy IS NULL OR notification_policy = 'failed_runs_only'),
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
SELECT automation_id,
       owner_member_id,
       scope_project_id,
       condition_text,
       trigger_kind,
       timezone,
       jitter_salt,
       schedule_revision,
       kind,
       status,
       target_session_id,
       name,
       prompt,
       rrule,
       event_filter_json,
       model,
       reasoning_effort,
       service_tier,
       cwds_json,
       execution_environment,
       local_environment_config_path,
       next_run_at,
       last_run_at,
       created_at,
       updated_at,
       automation_revision,
       CASE WHEN notification_policy='when_reported' THEN 'failed_runs_only' END,
       project_id,
       agent_backend_driver,
       agent_backend_instance_id,
       mode,
       runbook_page_id
FROM automations_previous d;
DROP TABLE automations_previous;
ALTER TABLE problems RENAME TO problems_previous;
CREATE TABLE problems (
  id TEXT PRIMARY KEY,
  library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  source_id TEXT REFERENCES sources(id),
  page_id TEXT REFERENCES pages(block_id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('source_failing','delivery_failing','delivery_unresolved','channel_failing','credential_invalid')),
  first_failure_at_ms INTEGER NOT NULL,
  last_failure_at_ms INTEGER NOT NULL,
  consecutive_failures INTEGER NOT NULL CHECK(consecutive_failures>0),
  summary TEXT NOT NULL,
  fix TEXT NOT NULL CHECK(fix IN ('reconnect','retry','open_card')),
  evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
  opened_at_ms INTEGER,
  resolved_at_ms INTEGER
) STRICT;
INSERT INTO problems(id,library_id,source_id,page_id,project_id,scope,kind,first_failure_at_ms,last_failure_at_ms,consecutive_failures,summary,fix,evidence_json,opened_at_ms,resolved_at_ms)
SELECT id,
       library_id,
       source_id,
       page_id,
       project_id,
       scope,
       kind,
       first_failure_at_ms,
       last_failure_at_ms,
       consecutive_failures,
       summary,
       fix,
       evidence_json,
       opened_at_ms,
       resolved_at_ms
FROM problems_previous d;
DROP TABLE problems_previous;
ALTER TABLE automation_decisions RENAME TO automation_decisions_previous;
CREATE TABLE automation_decisions (
  dispatch_id TEXT PRIMARY KEY,
  automation_name TEXT NOT NULL DEFAULT '',
  automation_id TEXT NOT NULL REFERENCES automations(automation_id),
  status TEXT NOT NULL CHECK (status IN ('held','admitted','completed','failed','skipped','withdrawn')),
  page_id TEXT,
  automation_revision INTEGER NOT NULL DEFAULT 1,
  mode TEXT NOT NULL DEFAULT 'ask_first' CHECK(mode IN ('dry_run','ask_first','run')),
  reason TEXT NOT NULL DEFAULT 'Clock condition matched',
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
  failure_message TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
, waiting_in_inbox INTEGER NOT NULL DEFAULT 0
  CHECK (waiting_in_inbox IN (0,1) AND (waiting_in_inbox=0 OR status IN ('held','failed'))), assessment_json TEXT CHECK(assessment_json IS NULL OR json_valid(assessment_json)), actor_json TEXT CHECK(actor_json IS NULL OR json_valid(actor_json)), decision_session_id TEXT REFERENCES nodex_decision_runs(session_id) ON DELETE SET NULL) WITHOUT ROWID, STRICT;
INSERT INTO automation_decisions(dispatch_id,automation_name,automation_id,status,page_id,automation_revision,mode,reason,frozen_action_json,frozen_authority_json,inbox_project_id,first_scheduled_for_ms,last_scheduled_for_ms,missed_count,hold_basis_json,admission_prompt,admission_agent_json,admitted_at_ms,due_at_ms,failure_message,created_at_ms,updated_at_ms,waiting_in_inbox,assessment_json,actor_json,decision_session_id)
SELECT dispatch_id,
       automation_name,
       automation_id,
       status,
       page_id,
       automation_revision,
       mode,
       COALESCE(reason,'Clock condition matched'),
       frozen_action_json,
       frozen_authority_json,
       inbox_project_id,
       first_scheduled_for_ms,
       last_scheduled_for_ms,
       missed_count,
       hold_basis_json,
       admission_prompt,
       admission_agent_json,
       admitted_at_ms,
       due_at_ms,
       json_extract(failure_json,'$.detail'),
       created_at_ms,
       updated_at_ms,
       waiting_in_inbox,
       assessment_json,
       actor_json,
       decision_session_id
FROM automation_decisions_previous d;
DROP TABLE automation_decisions_previous;
ALTER TABLE automation_execution_runs RENAME TO automation_execution_runs_previous;
CREATE TABLE automation_execution_runs (
  agent_selection_json TEXT CHECK(agent_selection_json IS NULL OR json_valid(agent_selection_json)),
  page_id TEXT REFERENCES pages(block_id) ON DELETE SET NULL,
  message_id TEXT,
  notification_policy TEXT CHECK(notification_policy IS NULL OR notification_policy='failed_runs_only'),
  run_id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL,
  session_id TEXT,
  status TEXT NOT NULL,
  read_at INTEGER,
  session_title TEXT,
  source_cwd TEXT,
  inbox_title TEXT,
  inbox_summary TEXT,
  archived_user_message TEXT,
  archived_assistant_message TEXT,
  archived_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  run_revision INTEGER NOT NULL DEFAULT 1 CHECK (run_revision >= 1),
  admission_hash TEXT NOT NULL CHECK (length(admission_hash) = 64 AND admission_hash NOT GLOB '*[^0-9a-f]*'),
  dispatch_id TEXT,
  quiet INTEGER NOT NULL DEFAULT 0 CHECK (quiet IN (0, 1) AND (quiet = 0 OR (read_at IS NOT NULL AND status <> 'IN_PROGRESS'))),
  CHECK (length(run_id) BETWEEN 1 AND 512 AND run_id = trim(run_id)),
  CHECK (session_id IS NULL OR (length(session_id) BETWEEN 1 AND 512 AND session_id = trim(session_id))),
  CHECK (status IN ('IN_PROGRESS', 'PENDING_REVIEW', 'ACCEPTED', 'ARCHIVED'))
) WITHOUT ROWID, STRICT;
INSERT INTO automation_execution_runs(agent_selection_json,page_id,message_id,notification_policy,run_id,automation_id,session_id,status,read_at,session_title,source_cwd,inbox_title,inbox_summary,archived_user_message,archived_assistant_message,archived_reason,created_at,updated_at,run_revision,admission_hash,dispatch_id,quiet)
SELECT agent_selection_json,
       page_id,
       message_id,
       CASE WHEN notification_policy='when_reported' THEN 'failed_runs_only' END,
       run_id,
       automation_id,
       session_id,
       CASE state WHEN 'starting' THEN 'IN_PROGRESS' WHEN 'running' THEN 'IN_PROGRESS' ELSE 'ACCEPTED' END,
       read_at,
       session_title,
       source_cwd,
       NULL,
       NULL,
       NULL,
       NULL,
       NULL,
       created_at,
       updated_at,
       run_revision,
       admission_hash,
       dispatch_id,
       state='quiet'
FROM automation_execution_runs_previous d;
DROP TABLE automation_execution_runs_previous;
CREATE INDEX automation_execution_runs_definition_status_created
  ON automation_execution_runs(automation_id, status, created_at DESC);
CREATE INDEX automation_execution_runs_session_created
  ON automation_execution_runs(session_id, created_at DESC, run_id);
CREATE INDEX automation_execution_runs_unread ON automation_execution_runs(read_at, status, updated_at);
CREATE INDEX idx_automation_decisions_due ON automation_decisions(due_at_ms) WHERE status='admitted';
CREATE UNIQUE INDEX idx_automation_decisions_page ON automation_decisions(page_id);
CREATE UNIQUE INDEX idx_automation_decisions_waiting ON automation_decisions(automation_id) WHERE waiting_in_inbox=1 AND assessment_json IS NULL;
CREATE INDEX idx_automation_execution_runs_dispatch ON automation_execution_runs(dispatch_id,created_at,run_id);
CREATE UNIQUE INDEX idx_automation_execution_runs_message ON automation_execution_runs(message_id) WHERE message_id IS NOT NULL;
CREATE UNIQUE INDEX idx_automations_active_heartbeat
           ON automations(target_session_id)
           WHERE kind = 'heartbeat' AND status = 'ACTIVE' AND target_session_id IS NOT NULL;
CREATE INDEX problems_open ON problems(library_id,opened_at_ms) WHERE resolved_at_ms IS NULL;
CREATE UNIQUE INDEX problems_unresolved ON problems(library_id,kind,scope) WHERE resolved_at_ms IS NULL;
CREATE TRIGGER automation_decisions_capture_actor AFTER INSERT ON automation_decisions
WHEN NEW.actor_json IS NULL
BEGIN
 UPDATE automation_decisions SET actor_json=COALESCE((SELECT actor_json FROM local_commits WHERE finalized=0 ORDER BY commit_seq DESC LIMIT 1),json_object('type','service','kind','automations')) WHERE dispatch_id=NEW.dispatch_id;
 SELECT CASE WHEN (SELECT actor_json FROM automation_decisions WHERE dispatch_id=NEW.dispatch_id) IS NULL THEN RAISE(ABORT,'Activity facts require an admitted mutation actor') END;
END;
CREATE TRIGGER automation_decisions_name_immutable BEFORE UPDATE OF automation_name ON automation_decisions WHEN OLD.automation_name<>'' AND NEW.automation_name IS NOT OLD.automation_name BEGIN SELECT RAISE(ABORT,'Automation decision names are immutable'); END;
CREATE TRIGGER automation_run_identity_guard
BEFORE UPDATE ON automation_execution_runs
WHEN NEW.run_id <> OLD.run_id OR NEW.automation_id <> OLD.automation_id
  OR NEW.admission_hash <> OLD.admission_hash
  OR (OLD.session_id IS NOT NULL AND NEW.session_id IS NOT OLD.session_id)
BEGIN
  SELECT RAISE(ABORT, 'Automation Run admission and Session binding are immutable');
END;
CREATE TRIGGER automations_owner_removed AFTER UPDATE OF lifecycle ON members WHEN NEW.lifecycle='removed'
BEGIN
 UPDATE automations SET status='DELETED',next_run_at=NULL,automation_revision=automation_revision+1,updated_at=MAX(updated_at,CAST(unixepoch('subsec')*1000 AS INTEGER)) WHERE owner_member_id=NEW.id AND status<>'DELETED';
 UPDATE automation_execution_leases SET status='cancelled',settled_at_ms=MAX(claimed_at_ms,CAST(unixepoch('subsec')*1000 AS INTEGER)),reason_code='automation_owner_removed' WHERE status='claimed' AND (automation_id IN(SELECT automation_id FROM automations WHERE owner_member_id=NEW.id) OR dispatch_id IN(SELECT dispatch_id FROM automation_decisions WHERE json_extract(frozen_authority_json,'$.owner_member_id')=NEW.id));
 UPDATE automation_decisions SET status='withdrawn',waiting_in_inbox=0,due_at_ms=NULL,reason='Automation Owner is unavailable',updated_at_ms=MAX(created_at_ms,CAST(unixepoch('subsec')*1000 AS INTEGER)) WHERE (status IN('held','admitted') OR waiting_in_inbox=1) AND (automation_id IN(SELECT automation_id FROM automations WHERE owner_member_id=NEW.id) OR dispatch_id IN(SELECT dispatch_id FROM automation_decisions WHERE json_extract(frozen_authority_json,'$.owner_member_id')=NEW.id));
END;
CREATE TRIGGER turn_intake_automation AFTER UPDATE OF status ON automation_decisions
WHEN NEW.status IS NOT OLD.status AND NEW.page_id IS NOT NULL
BEGIN INSERT OR IGNORE INTO page_turn_dirty VALUES(NEW.page_id); END;
CREATE VIEW activity_facts AS
SELECT 'message:'||d.id AS id,d.library_id,d.page_id,d.project_id,d.at,
 d.actor_json AS actor_json,
 CASE d.disposition WHEN 'chat' THEN 'Sent message to chat' WHEN 'filed' THEN 'Filed message' WHEN 'kept' THEN 'Kept message' WHEN 'done' THEN 'Marked message done' ELSE 'Returned message to Inbox' END AS description,
 p.rationale AS reason,CASE d.disposition WHEN 'chat' THEN COALESCE(p.dispatch_session_id,json_extract(p.action_json,'$.session_id')) END AS session_id,NULL AS url,
 json_object('disposition',d.disposition,'proposal_id',d.proposal_id,'confirmed_by',p.confirmed_by,'decision_session_id',COALESCE(p.decision_session_id,answer.decision_session_id),
   'answered',json(CASE WHEN d.disposition='done' AND answer.page_id IS NOT NULL THEN 'true' ELSE 'false' END),
   'action',json_object('type',json_extract(p.action_json,'$.type'),'session_id',json_extract(p.action_json,'$.session_id'),
     'project_id',json_extract(p.action_json,'$.project_id'),'decision_id',json_extract(p.action_json,'$.decision_id'),
     'steps',json_array_length(p.action_json,'$.steps'))) AS evidence_json,'messages' AS category
FROM intake_dispositions d JOIN inbox_entries entry ON entry.page_id=d.page_id
JOIN blocks block ON block.id=d.page_id AND block.lifecycle='active'
LEFT JOIN inbox_proposals p ON p.proposal_id=d.proposal_id
LEFT JOIN inbox_answers answer ON answer.question_page_id=d.page_id AND answer.created_at=d.at
UNION ALL
SELECT 'turn-decision:'||d.id,d.library_id,d.page_id,d.project_id,d.created_at,d.actor_json,
 '',d.rationale,d.session_id,NULL,json_object('action',d.action,'episode',d.episode,
   'advice_id',d.advice_id,'decision_session_id',d.decision_session_id),'turns'
FROM page_turn_decisions d JOIN blocks block ON block.id=d.page_id AND block.lifecycle='active'
UNION ALL
SELECT 'launch:'||l.launch_id,s.library_id,l.page_id,l.project_id,l.created_at,l.actor_json,
 CASE l.automatic WHEN 1 THEN 'Automatically started work' ELSE 'Started work' END,l.rejection,l.session_id,NULL,json_object('launch_id',l.launch_id,'accepted_at',l.accepted_at,'automatic',json(CASE l.automatic WHEN 1 THEN 'true' ELSE 'false' END)),'decisions'
FROM page_work_launches l JOIN activity_page_scopes s ON s.page_id=l.page_id
UNION ALL
SELECT 'trigger:'||t.id||':'||COALESCE(d.page_id,intake.page_id,''),t.library_id,COALESCE(d.page_id,intake.page_id),COALESCE(s.project_id,entry.scope_project_id),strftime('%Y-%m-%dT%H:%M:%fZ',t.received_at_ms/1000.0,'unixepoch'),json_object('type','service','kind','sources'),
 CASE t.disposition WHEN 'followed' THEN 'Routed GitHub update to followed cards' WHEN 'intake' THEN 'Sent GitHub request to Inbox' ELSE 'Ignored GitHub update' END,
 CASE t.disposition WHEN 'followed' THEN 'Thread is followed; no new assessment' WHEN 'intake' THEN 'Discovery matched an unwatched request' ELSE 'No followed card or enabled discovery matched' END,d.session_id,json_extract(t.event_json,'$.url'),json_object('trigger_id',t.id,'kind',json_extract(t.event_json,'$.kind'),'actor',json_extract(t.event_json,'$.actor_login'),'event',json(t.event_json),'disposition',t.disposition,'delivery_state',d.state),'decisions'
FROM source_triggers t LEFT JOIN thread_deliveries d ON d.trigger_id=t.id
LEFT JOIN activity_page_scopes s ON s.page_id=d.page_id
LEFT JOIN github_intake_triggers intake_link ON intake_link.trigger_id=t.id
LEFT JOIN github_intakes intake ON intake.external_thread_id=intake_link.external_thread_id
LEFT JOIN inbox_entries entry ON entry.page_id=intake.page_id
UNION ALL
SELECT 'milestone:'||m.page_id||':'||m.fact_identity,s.library_id,m.page_id,s.project_id,strftime('%Y-%m-%dT%H:%M:%fZ',t.received_at_ms/1000.0,'unixepoch'),json_object('type','service','kind','sources'),
 CASE m.status_moved WHEN 1 THEN 'Moved card to ' ELSE 'Skipped move to ' END||CASE m.destination WHEN 'doing' THEN 'In Progress' WHEN 'review' THEN 'In Review' WHEN 'done' THEN 'Done' ELSE 'Canceled' END,m.reason,NULL,json_extract(t.event_json,'$.url'),json_object('trigger_id',t.id,'fact',m.fact_identity,'moved',m.status_moved,'destination',m.destination,'stage',m.stage,'event',json(t.event_json)),'decisions'
FROM thread_milestones m JOIN source_triggers t ON t.id=m.trigger_id JOIN activity_page_scopes s ON s.page_id=m.page_id
UNION ALL
SELECT 'delivery:'||d.id,s.library_id,d.page_id,s.project_id,strftime('%Y-%m-%dT%H:%M:%fZ',COALESCE(b.settled_at_ms,t.received_at_ms)/1000.0,'unixepoch'),json_object('type','service','kind','sources'),
 CASE d.state WHEN 'accepted' THEN 'Delivered GitHub update to chat' WHEN 'suppressed' THEN 'Ignored GitHub update on closed work' WHEN 'unresolved' THEN 'GitHub update needs a chat' WHEN 'rejected' THEN 'Chat rejected GitHub update' ELSE 'Queued GitHub update for chat' END,d.reason,d.session_id,json_extract(t.event_json,'$.url'),json_object('delivery_id',d.id,'message_id',d.message_id,'state',d.state,'event',json(t.event_json)),'all'
FROM thread_deliveries d JOIN source_triggers t ON t.id=d.trigger_id JOIN activity_page_scopes s ON s.page_id=d.page_id LEFT JOIN thread_delivery_batches b ON b.message_id=d.message_id
UNION ALL
SELECT 'channel:'||o.id,o.library_id,o.page_id,s.project_id,strftime('%Y-%m-%dT%H:%M:%fZ',o.updated_at_ms/1000.0,'unixepoch'),o.actor_json,
 CASE o.state WHEN 'sent' THEN 'Replied to origin on GitHub' WHEN 'dropped' THEN 'GitHub reply could not be sent' WHEN 'failed' THEN 'GitHub reply needs retry' ELSE 'Queued reply to origin' END,o.terminal_reason,NULL,COALESCE(o.remote_url,json_extract(o.thread_json,'$.url')),json_object('outbox_id',o.id,'state',o.state,'body',o.body,'comment_id',o.remote_comment_id,'thread',json(o.thread_json)),'all'
FROM channel_outbox o JOIN activity_page_scopes s ON s.page_id=o.page_id
UNION ALL
SELECT 'handback:'||h.receipt_id||':'||link.page_id,d.library_id,link.page_id,s.project_id,h.created_at,h.actor_json,'Returned message to Inbox',h.reason,d.session_id,NULL,json_object('receipt_id',h.receipt_id,'delivery_id',h.delivery_id),'decisions'
FROM chat_message_handbacks h JOIN chat_message_deliveries d ON d.delivery_id=h.delivery_id JOIN chat_message_handback_pages link ON link.receipt_id=h.receipt_id JOIN activity_page_scopes s ON s.page_id=link.page_id
UNION ALL
SELECT 'problem-open:'||p.id,p.library_id,p.page_id,p.project_id,strftime('%Y-%m-%dT%H:%M:%fZ',p.opened_at_ms/1000.0,'unixepoch'),json_object('type','service','kind','sources'),p.summary,json_extract(p.evidence_json,'$.reason'),NULL,json_extract(p.evidence_json,'$.url'),json_object('problem_id',p.id,'kind',p.kind,'fix',p.fix,'source_id',p.source_id,'count',p.consecutive_failures,'scope',p.scope),'problems'
FROM problems p WHERE p.opened_at_ms IS NOT NULL
UNION ALL
SELECT 'problem-resolved:'||p.id,p.library_id,p.page_id,p.project_id,strftime('%Y-%m-%dT%H:%M:%fZ',p.resolved_at_ms/1000.0,'unixepoch'),json_object('type','service','kind','sources'),'Resolved: '||p.summary,'Recovered successfully',NULL,json_extract(p.evidence_json,'$.url'),json_object('problem_id',p.id,'kind',p.kind,'source_id',p.source_id,'count',p.consecutive_failures,'scope',p.scope),'problems'
FROM problems p WHERE p.opened_at_ms IS NOT NULL AND p.resolved_at_ms IS NOT NULL
UNION ALL
SELECT phase.kind||':'||decision.dispatch_id,owner.library_id,decision.page_id,automation.scope_project_id,
 strftime('%Y-%m-%dT%H:%M:%fZ',(CASE phase.kind WHEN 'automation' THEN decision.created_at_ms ELSE decision.updated_at_ms END)/1000.0,'unixepoch'),
 decision.actor_json,'Automation decision',
 CASE WHEN phase.kind='automation' AND decision.status IN ('skipped','withdrawn','failed') THEN NULL
   ELSE COALESCE(decision.failure_message,NULLIF(decision.reason,'')) END,NULL,NULL,
 json_object('decision_id',decision.dispatch_id,'automation_id',decision.automation_id,
   'mode',decision.mode,'manual',json(CASE WHEN decision.admitted_at_ms IS NOT NULL AND decision.page_id IS NULL THEN 'true' ELSE 'false' END),'status',CASE WHEN phase.kind='automation' AND decision.admitted_at_ms IS NOT NULL AND decision.page_id IS NULL THEN 'admitted' WHEN phase.kind='automation' THEN CASE decision.mode WHEN 'dry_run' THEN 'completed' WHEN 'ask_first' THEN 'held' ELSE 'admitted' END ELSE decision.status END,'automation_revision',decision.automation_revision,
   'first_due_at_ms',decision.first_scheduled_for_ms,'last_due_at_ms',decision.last_scheduled_for_ms,
   'missed_count',decision.missed_count),'decisions'
FROM automation_decisions decision JOIN automations automation ON automation.automation_id=decision.automation_id
JOIN members owner ON owner.id=automation.owner_member_id
JOIN (SELECT 'automation' AS kind UNION ALL SELECT 'automation-settlement') phase
  ON phase.kind='automation' OR decision.status IN ('skipped','withdrawn','failed')
WHERE decision.assessment_json IS NULL AND (phase.kind='automation-settlement'
 OR (decision.mode='dry_run' AND decision.status='completed')
 OR decision.admitted_at_ms IS NOT NULL
 OR decision.page_id IS NOT NULL
 OR EXISTS(SELECT 1 FROM automation_execution_leases lease
   WHERE lease.dispatch_id=decision.dispatch_id AND lease.automation_id=decision.automation_id AND lease.purpose='run')
 OR EXISTS(SELECT 1 FROM automation_execution_runs run
   WHERE run.dispatch_id=decision.dispatch_id AND run.automation_id=decision.automation_id))
UNION ALL
SELECT 'assessment:'||d.dispatch_id,m.library_id,d.page_id,r.scope_project_id,
 strftime('%Y-%m-%dT%H:%M:%fZ',d.created_at_ms/1000.0,'unixepoch'),
 d.actor_json,'Automation assessment',d.reason,NULL,NULL,
 json_set(d.assessment_json,'$.fact_kind','assessment','$.decision_session_id',d.decision_session_id,'$.automation_id',d.automation_id,'$.decision_id',d.dispatch_id,'$.mode',d.mode,'$.status',d.status),'decisions'
FROM automation_decisions d JOIN automations r ON r.automation_id=d.automation_id JOIN members m ON m.id=r.owner_member_id WHERE d.assessment_json IS NOT NULL;
CREATE VIEW inbox_member_rows AS
SELECT rows.*,member.id AS member_id FROM inbox_rows rows
JOIN members member ON member.library_id=rows.library_id AND member.lifecycle='active'
LEFT JOIN inbox_answers answer ON answer.page_id=rows.page_id
LEFT JOIN page_turn_episodes episode ON episode.page_id=rows.page_id
LEFT JOIN inbox_entries entry ON entry.page_id=rows.page_id
LEFT JOIN block_properties work ON work.block_id=rows.page_id AND work.property_key='work'
WHERE (rows.row_kind='turn' AND member.id=json_extract(episode.signature,'$[0].member_id'))
 OR (rows.row_kind='answer' AND member.id=answer.member_id)
 OR (rows.row_kind='intake' AND CASE WHEN rows.in_inbox THEN
        json_extract(episode.signature,'$[0].kind')='members' OR member.id=json_extract(episode.signature,'$[0].member_id')
      ELSE member.id IN (entry.author_member_id,json_extract(work.value_json,'$.owner'))
        OR NOT EXISTS(SELECT 1 FROM members owner WHERE owner.id=json_extract(work.value_json,'$.owner') AND owner.lifecycle='active') END)
 OR rows.row_kind='problem';
CREATE VIEW inbox_rows AS
SELECT 'intake' AS row_kind, intake.page_id, intake.library_id, intake.project_id,
       CASE WHEN json_extract(episode.signature,'$[1]') IN ('triage','delivery_recovery')
         THEN episode.since ELSE entry.submitted_at END AS sort_at,
       'intake:'||entry.page_id AS row_id,
       json_extract(episode.signature,'$[1]') IS 'triage' OR json_extract(episode.signature,'$[1]') IS 'delivery_recovery' AS actionable,
       json_extract(episode.signature,'$[1]') IS 'triage' OR json_extract(episode.signature,'$[1]') IS 'delivery_recovery' AS in_inbox,
       episode.episode
FROM inbox_intake intake JOIN inbox_entries entry ON entry.page_id=intake.page_id
LEFT JOIN page_turn_episodes episode ON episode.page_id=intake.page_id
UNION ALL
SELECT 'turn', page.block_id, page.library_id, scope.project_id, episode.since,
       'turn:'||page.block_id||':'||episode.episode, 1, 1, episode.episode
FROM page_turn_episodes episode JOIN pages page ON page.block_id=episode.page_id
JOIN blocks block ON block.id=page.block_id AND block.lifecycle='active'
JOIN activity_page_scopes scope ON scope.page_id=page.block_id
LEFT JOIN projects project ON project.id=scope.project_id
WHERE json_extract(episode.signature,'$[0].kind')='member'
  AND (scope.project_id IS NULL OR project.lifecycle='active')
  AND (json_extract(episode.signature,'$[1]') IN ('question','approval','review','blocked','failed','stalled','reply')
       OR (json_extract(episode.signature,'$[1]')='ready_to_start' AND EXISTS(
         SELECT 1 FROM data_source_page_memberships membership JOIN data_source_relation_edges edge ON edge.source_membership_id=membership.id AND edge.property_id='blocked_by'
         WHERE membership.page_block_id=page.block_id AND membership.data_source_id=page.parent_id AND membership.removed_at IS NULL)))
UNION ALL
SELECT 'answer', answer.page_id, answer.library_id, answer.scope_project_id, answer.created_at, 'answer:'||answer.page_id, 0, answer.handled_at IS NULL, NULL
FROM inbox_answers answer JOIN blocks block ON block.id=answer.page_id AND block.lifecycle='active'
LEFT JOIN projects project ON project.id=answer.scope_project_id
WHERE answer.scope_project_id IS NULL OR project.lifecycle='active'
UNION ALL
SELECT 'problem', problem.id, problem.library_id, problem.project_id,
       strftime('%Y-%m-%dT%H:%M:%fZ',problem.opened_at_ms/1000.0,'unixepoch'), 'problem:'||problem.id, 1, 1, NULL
FROM problems problem LEFT JOIN projects project ON project.id=problem.project_id
WHERE problem.opened_at_ms IS NOT NULL AND problem.resolved_at_ms IS NULL
  AND (problem.project_id IS NULL OR project.lifecycle='active');
PRAGMA legacy_alter_table=OFF;
