-- What Agents notice while they do other work waits in Follow-ups, away from the Inbox. The place
-- follows from the verified source; only a Member's own move into the Inbox is stored.
-- A batch is a Member's arrangement of follow-ups that one change can finish together.
CREATE TABLE inbox_batches (
  batch_id TEXT PRIMARY KEY CHECK (length(batch_id) BETWEEN 1 AND 512),
  library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  origin TEXT NOT NULL CHECK (origin IN ('agent', 'user')),
  action_json TEXT CHECK (action_json IS NULL OR (json_valid(action_json) AND length(action_json) <= 65536)),
  rationale TEXT CHECK (rationale IS NULL OR length(rationale) BETWEEN 1 AND 4000),
  produced_by TEXT CHECK (produced_by IS NULL OR length(produced_by) BETWEEN 1 AND 256),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) WITHOUT ROWID, STRICT;
ALTER TABLE inbox_entries ADD COLUMN moved_to_inbox INTEGER NOT NULL DEFAULT 0 CHECK (moved_to_inbox IN (0,1));
ALTER TABLE inbox_entries ADD COLUMN batch_id TEXT REFERENCES inbox_batches(batch_id) ON DELETE SET NULL;
ALTER TABLE inbox_proposals ADD COLUMN batch_id TEXT REFERENCES inbox_batches(batch_id) ON DELETE SET NULL;
CREATE INDEX idx_inbox_entries_batch ON inbox_entries(batch_id) WHERE batch_id IS NOT NULL;
CREATE INDEX idx_inbox_proposals_batch ON inbox_proposals(batch_id) WHERE batch_id IS NOT NULL;
CREATE INDEX idx_inbox_batches_member ON inbox_batches(library_id, member_id);
CREATE TABLE inbox_suggestion_requests_next (
  request_id TEXT PRIMARY KEY,
  library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  scope_project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL DEFAULT 1 CHECK (generation >= 1),
  mode TEXT NOT NULL CHECK (mode IN ('auto','grouped','refine','tidy','batch')),
  state TEXT NOT NULL CHECK (state IN ('pending','settled','failed','superseded')),
  basis_json TEXT NOT NULL CHECK (json_valid(basis_json)),
  proposal_id TEXT,
  expected_revision INTEGER,
  correction TEXT CHECK (correction IS NULL OR length(CAST(correction AS BLOB)) <= 16384),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, inputs_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(inputs_json) AND json_type(inputs_json) = 'array'),
  instruction TEXT CHECK (instruction IS NULL OR length(instruction) <= 2000),
  member_id TEXT REFERENCES members(id),
  failure TEXT
) WITHOUT ROWID, STRICT;
INSERT INTO inbox_suggestion_requests_next SELECT request_id, library_id, scope_project_id, generation, mode, state, basis_json, proposal_id, expected_revision, correction, created_at, updated_at, inputs_json, instruction, tidy_member_id, failure FROM inbox_suggestion_requests;
DROP TABLE inbox_suggestion_requests;
ALTER TABLE inbox_suggestion_requests_next RENAME TO inbox_suggestion_requests;
CREATE INDEX idx_inbox_requests_pending ON inbox_suggestion_requests(library_id,state,created_at);
DROP VIEW inbox_member_rows;
DROP VIEW inbox_rows;
DROP VIEW inbox_intake;
CREATE VIEW inbox_intake AS
SELECT entry.page_id, entry.library_id, CASE WHEN page.parent_kind='data_source' THEN scope.project_id ELSE note.origin_project_id END AS project_id,
       json_extract(status.value_json,'$') AS stage,
       COALESCE(json_extract(status.value_json,'$')='triage' AND active.page_id IS NULL
         AND NOT(proposal.state IS 'dispatching' AND proposal.failure_kind IS NOT 'unknown')
         AND NOT EXISTS(SELECT 1 FROM automation_decisions decision
           WHERE decision.page_id=entry.page_id AND decision.status='admitted'),0) AS triage,
       COALESCE(proposal.state='failed' OR (proposal.state='dispatching' AND proposal.failure_kind='unknown'),0)
         AND COALESCE(json_extract(status.value_json,'$') NOT IN ('done','canceled'),1) AS recovery,
       json_extract(status.value_json,'$') IS 'triage' AND active.page_id IS NULL
         AND proposal.state IS NOT 'dispatching' AND proposal.state IS NOT 'failed' AND entry.moved_to_inbox=0
         AND (entry.source_kind='command_line' OR (entry.source_kind='agent' AND NOT EXISTS(
           SELECT 1 FROM automation_execution_runs run WHERE run.session_id=entry.source_session_id AND run.message_id IS NULL)))
         AND NOT EXISTS(SELECT 1 FROM chat_message_handback_pages returned WHERE returned.page_id=entry.page_id) AS follow_up
FROM inbox_entries entry JOIN blocks block ON block.id=entry.page_id AND block.lifecycle='active'
JOIN pages page ON page.block_id=entry.page_id
JOIN activity_page_scopes scope ON scope.page_id=entry.page_id
LEFT JOIN inbox_note_saves note ON note.page_id=entry.page_id
LEFT JOIN data_source_page_memberships membership ON page.parent_kind='data_source'
  AND membership.data_source_id=page.parent_id AND membership.page_block_id=page.block_id AND membership.removed_at IS NULL
LEFT JOIN data_source_properties status_property ON status_property.data_source_id=membership.data_source_id
  AND status_property.id='status' AND status_property.lifecycle='active'
LEFT JOIN data_source_property_values status ON status.data_source_id=membership.data_source_id
  AND status.membership_id=membership.id AND status.property_id=status_property.id
LEFT JOIN page_active_chats active ON active.page_id=entry.page_id
LEFT JOIN inbox_proposals proposal ON proposal.proposal_id=entry.current_proposal_id
LEFT JOIN projects project ON project.id=CASE WHEN page.parent_kind='data_source' THEN scope.project_id ELSE note.origin_project_id END
WHERE project.id IS NULL OR project.lifecycle='active';
CREATE VIEW inbox_rows AS
SELECT 'intake' AS row_kind, intake.page_id, intake.library_id, intake.project_id,
       CASE WHEN json_extract(episode.signature,'$[1]') IN ('triage','delivery_recovery')
         THEN episode.since ELSE entry.submitted_at END AS sort_at,
       'intake:'||entry.page_id AS row_id,
       json_extract(episode.signature,'$[1]') IS 'triage' OR json_extract(episode.signature,'$[1]') IS 'delivery_recovery' AS actionable,
       json_extract(episode.signature,'$[1]') IS 'triage' OR json_extract(episode.signature,'$[1]') IS 'delivery_recovery' AS in_inbox,
       episode.episode,
       CASE WHEN intake.follow_up THEN 'follow_ups' ELSE 'inbox' END AS place,
       CASE WHEN intake.follow_up AND entry.batch_id IS NOT NULL THEN 'batch:'||entry.batch_id ELSE 'intake:'||entry.page_id END AS row_group
FROM inbox_intake intake JOIN inbox_entries entry ON entry.page_id=intake.page_id
LEFT JOIN page_turn_episodes episode ON episode.page_id=intake.page_id
UNION ALL
SELECT 'turn', page.block_id, page.library_id, scope.project_id, episode.since,
       'turn:'||page.block_id||':'||episode.episode, 1, 1, episode.episode, 'inbox',
       COALESCE('chat:'||active.session_id,'turn:'||page.block_id)
FROM page_turn_episodes episode JOIN pages page ON page.block_id=episode.page_id
LEFT JOIN page_active_chats active ON active.page_id=page.block_id
JOIN blocks block ON block.id=page.block_id AND block.lifecycle='active'
JOIN activity_page_scopes scope ON scope.page_id=page.block_id
LEFT JOIN projects project ON project.id=scope.project_id
WHERE json_extract(episode.signature,'$[0].kind')='member'
  AND (scope.project_id IS NULL OR project.lifecycle='active')
  AND NOT (json_extract(episode.signature,'$[1]')='failed' AND (
    EXISTS(SELECT 1 FROM automation_execution_runs run WHERE run.page_id=page.block_id AND run.state='failed')
    OR EXISTS(SELECT 1 FROM automation_decisions d WHERE d.page_id=page.block_id AND d.status='failed')))
  AND (json_extract(episode.signature,'$[1]') IN ('question','approval','review','blocked','failed','stalled','reply')
       OR (json_extract(episode.signature,'$[1]')='ready_to_start' AND EXISTS(
         SELECT 1 FROM data_source_page_memberships membership JOIN data_source_relation_edges edge ON edge.source_membership_id=membership.id AND edge.property_id='blocked_by'
         WHERE membership.page_block_id=page.block_id AND membership.data_source_id=page.parent_id AND membership.removed_at IS NULL)))
UNION ALL
SELECT 'answer', answer.page_id, answer.library_id, answer.scope_project_id, answer.created_at, 'answer:'||answer.page_id, 0, answer.handled_at IS NULL, NULL, 'inbox', 'answer:'||answer.page_id
FROM inbox_answers answer JOIN blocks block ON block.id=answer.page_id AND block.lifecycle='active'
LEFT JOIN projects project ON project.id=answer.scope_project_id
WHERE answer.scope_project_id IS NULL OR project.lifecycle='active'
UNION ALL
SELECT 'problem', problem.id, problem.library_id, problem.project_id,
       strftime('%Y-%m-%dT%H:%M:%fZ',problem.opened_at_ms/1000.0,'unixepoch'), 'problem:'||problem.id, 1, 1, NULL, 'inbox', 'problem:'||problem.id
FROM problems problem LEFT JOIN projects project ON project.id=problem.project_id
WHERE problem.opened_at_ms IS NOT NULL AND problem.resolved_at_ms IS NULL
  AND (problem.project_id IS NULL OR project.lifecycle='active');
CREATE VIEW inbox_member_rows AS
SELECT rows.*,member.id AS member_id FROM inbox_rows rows
JOIN members member ON member.library_id=rows.library_id AND member.lifecycle='active'
LEFT JOIN inbox_answers answer ON answer.page_id=rows.page_id
LEFT JOIN page_turn_episodes episode ON episode.page_id=rows.page_id
LEFT JOIN inbox_entries entry ON entry.page_id=rows.page_id
LEFT JOIN block_properties work ON work.block_id=rows.page_id AND work.property_key='work'
WHERE (rows.row_kind='turn' AND member.id=json_extract(episode.signature,'$[0].member_id')
   AND NOT (json_extract(episode.signature,'$[1]') IN ('reply','failed') AND EXISTS(
     SELECT 1 FROM page_active_chats active JOIN member_session_settled settled
       ON settled.session_id=active.session_id AND settled.member_id=member.id
     WHERE active.page_id=rows.page_id)))
 OR (rows.row_kind='answer' AND member.id=answer.member_id)
 OR (rows.row_kind='intake' AND CASE WHEN rows.in_inbox THEN
        json_extract(episode.signature,'$[0].kind')='members' OR member.id=json_extract(episode.signature,'$[0].member_id')
      ELSE member.id IN (entry.author_member_id,json_extract(work.value_json,'$.owner'))
        OR NOT EXISTS(SELECT 1 FROM members owner WHERE owner.id=json_extract(work.value_json,'$.owner') AND owner.lifecycle='active') END)
 OR (rows.row_kind='problem' AND NOT EXISTS(
   SELECT 1 FROM problems p JOIN automations a ON a.automation_id=p.scope
   WHERE p.id=rows.page_id AND p.kind='automation_failing' AND a.owner_member_id<>member.id));
-- An important follow-up was already chosen for the Inbox. The rest wait for their first grouping.
UPDATE inbox_entries SET moved_to_inbox=1 WHERE important=1 AND source_kind IN ('agent','command_line');
UPDATE inbox_entries SET suggestion_state='waiting',suggestion_error=NULL,suggestion_request_id=NULL
 WHERE suggestion_state NOT IN ('waiting','pending') AND page_id IN (SELECT page_id FROM inbox_intake WHERE follow_up);
