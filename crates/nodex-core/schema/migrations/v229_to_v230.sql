CREATE TABLE inbox_suggestion_requests_next (
  request_id TEXT PRIMARY KEY,
  library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  scope_project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL DEFAULT 1 CHECK (generation >= 1),
  mode TEXT NOT NULL CHECK (mode IN ('auto','grouped','refine','tidy')),
  state TEXT NOT NULL CHECK (state IN ('pending','settled','failed','superseded')),
  basis_json TEXT NOT NULL CHECK (json_valid(basis_json)),
  proposal_id TEXT,
  expected_revision INTEGER,
  correction TEXT CHECK (correction IS NULL OR length(CAST(correction AS BLOB)) <= 16384),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, inputs_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(inputs_json) AND json_type(inputs_json) = 'array'),
  instruction TEXT CHECK (instruction IS NULL OR length(instruction) <= 2000),
  tidy_member_id TEXT REFERENCES members(id),
  failure TEXT
) WITHOUT ROWID, STRICT;
INSERT INTO inbox_suggestion_requests_next(request_id, library_id, scope_project_id, generation, mode, state, basis_json, proposal_id, expected_revision, correction, created_at, updated_at, inputs_json) SELECT request_id, library_id, scope_project_id, generation, mode, state, basis_json, proposal_id, expected_revision, correction, created_at, updated_at, inputs_json FROM inbox_suggestion_requests;
DROP TABLE inbox_suggestion_requests;
ALTER TABLE inbox_suggestion_requests_next RENAME TO inbox_suggestion_requests;
CREATE INDEX idx_inbox_requests_pending ON inbox_suggestion_requests(library_id,state,created_at);
CREATE TABLE inbox_suggestion_request_turns (
  request_id TEXT NOT NULL REFERENCES inbox_suggestion_requests(request_id) ON DELETE CASCADE,
  page_id TEXT NOT NULL,
  episode TEXT NOT NULL,
  position INTEGER NOT NULL,
  input_json TEXT NOT NULL CHECK(json_valid(input_json) AND json_type(input_json)='object'),
  PRIMARY KEY(request_id,page_id)
) WITHOUT ROWID, STRICT;
CREATE INDEX idx_inbox_request_turns_episode ON inbox_suggestion_request_turns(page_id,episode,request_id);
CREATE TABLE member_inbox_preferences_next (
 member_id TEXT PRIMARY KEY REFERENCES members(id),
 auto_handle TEXT NOT NULL CHECK(json_valid(auto_handle) AND json_type(auto_handle)='array')
) WITHOUT ROWID, STRICT;
INSERT INTO member_inbox_preferences_next SELECT member_id, CASE start_my_requests WHEN 1 THEN '["start_my_requests"]' ELSE '[]' END FROM member_inbox_preferences;
DROP TABLE member_inbox_preferences;
ALTER TABLE member_inbox_preferences_next RENAME TO member_inbox_preferences;
ALTER TABLE inbox_proposals ADD COLUMN auto_confirm_member_id TEXT REFERENCES members(id);
UPDATE inbox_proposals SET auto_confirm_member_id=(
  SELECT entry.author_member_id FROM inbox_proposal_pages link
  JOIN inbox_entries entry USING(page_id) WHERE link.proposal_id=inbox_proposals.proposal_id
  GROUP BY link.proposal_id HAVING count(DISTINCT entry.author_member_id)=1 AND count(entry.author_member_id)=count(*)
) WHERE auto_confirm_pending=1 OR confirmed_by='nodex';
CREATE TABLE inbox_turn_advice (
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL REFERENCES pages(block_id) ON DELETE CASCADE,
  episode TEXT NOT NULL,
  advice_id TEXT NOT NULL UNIQUE,
  request_id TEXT NOT NULL REFERENCES inbox_suggestion_requests(request_id) ON DELETE CASCADE,
  action_json TEXT CHECK(action_json IS NULL OR json_valid(action_json)),
  summary TEXT NOT NULL,
  rationale TEXT,
  produced_by TEXT,
  decision_session_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY(member_id,page_id,episode)
) WITHOUT ROWID, STRICT;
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
CREATE INDEX idx_turn_decisions_activity ON page_turn_decisions(library_id,created_at,id);
CREATE INDEX idx_turn_decisions_advice ON page_turn_decisions(advice_id) WHERE advice_id IS NOT NULL;
DROP VIEW activity_facts;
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
DROP TRIGGER intake_disposition_confirmed;
CREATE TRIGGER intake_disposition_confirmed AFTER UPDATE OF confirmed_at ON inbox_proposals
WHEN NEW.confirmed_at IS NOT NULL AND NEW.confirmed_at IS NOT OLD.confirmed_at
 AND json_extract(NEW.action_json,'$.type') IN ('move_to_project','keep','save_to_notes','mark_done','plan','new_chat','send_to_chat','fork_chat','execute_decision')
BEGIN
  INSERT INTO intake_dispositions(library_id,page_id,project_id,disposition,proposal_id,at)
  SELECT entry.library_id,entry.page_id,COALESCE(note.origin_project_id,scope.project_id),
    CASE json_extract(NEW.action_json,'$.type') WHEN 'move_to_project' THEN 'filed' WHEN 'keep' THEN 'kept' WHEN 'save_to_notes' THEN 'kept' WHEN 'mark_done' THEN 'done' WHEN 'plan' THEN 'done' ELSE 'chat' END,
    NEW.proposal_id,NEW.confirmed_at
  FROM inbox_proposal_pages link JOIN inbox_entries entry ON entry.page_id=link.page_id
  JOIN activity_page_scopes scope ON scope.page_id=entry.page_id
  LEFT JOIN inbox_note_saves note ON note.page_id=entry.page_id
  WHERE link.proposal_id=NEW.proposal_id;
END;
