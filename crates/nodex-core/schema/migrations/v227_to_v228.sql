DROP VIEW inbox_intake;
CREATE VIEW inbox_intake AS
SELECT entry.page_id, entry.library_id, CASE WHEN page.parent_kind='data_source' THEN scope.project_id ELSE note.origin_project_id END AS project_id,
       json_extract(status.value_json,'$') AS stage,
       COALESCE(json_extract(status.value_json,'$')='triage' AND active.page_id IS NULL
         AND NOT(proposal.state IS 'dispatching' AND proposal.failure_kind IS NOT 'unknown')
         AND NOT EXISTS(SELECT 1 FROM automation_decisions decision
           WHERE decision.page_id=entry.page_id AND decision.status='admitted'),0) AS triage,
       COALESCE(proposal.state='failed' OR (proposal.state='dispatching' AND proposal.failure_kind='unknown'),0)
         AND COALESCE(json_extract(status.value_json,'$') NOT IN ('done','canceled'),1) AS recovery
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
