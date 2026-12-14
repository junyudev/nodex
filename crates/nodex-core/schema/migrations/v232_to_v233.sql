-- A Member who settles a Page's Active chat has answered its finished or failed Run: the Turn
-- leaves their Inbox until the chat asks for them again.
DROP VIEW inbox_member_rows;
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
CREATE TRIGGER inbox_turn_chat_settled AFTER INSERT ON member_session_settled
WHEN EXISTS(SELECT 1 FROM page_active_chats WHERE session_id=NEW.session_id)
BEGIN INSERT OR REPLACE INTO session_attention_dirty(session_id,inbox_changed) VALUES(NEW.session_id,1); END;
CREATE TRIGGER inbox_turn_chat_reopened AFTER DELETE ON member_session_settled
WHEN EXISTS(SELECT 1 FROM page_active_chats WHERE session_id=OLD.session_id)
 AND EXISTS(SELECT 1 FROM project_sessions WHERE id=OLD.session_id)
BEGIN INSERT OR REPLACE INTO session_attention_dirty(session_id,inbox_changed) VALUES(OLD.session_id,1); END;
