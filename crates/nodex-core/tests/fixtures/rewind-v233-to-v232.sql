DROP TRIGGER inbox_turn_chat_reopened;
DROP TRIGGER inbox_turn_chat_settled;
DROP VIEW inbox_member_rows;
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
 OR (rows.row_kind='problem' AND NOT EXISTS(
   SELECT 1 FROM problems p JOIN automations a ON a.automation_id=p.scope
   WHERE p.id=rows.page_id AND p.kind='automation_failing' AND a.owner_member_id<>member.id));
