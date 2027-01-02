import type * as SqlClient from "effect/sql/SqlClient";
import type { Fragment } from "effect/sql/Statement";

type Sql = SqlClient.SqlClient;

/** Runtime-eligible roots. Core can further scope them to admitted Sessions. */
export const searchableThread = (sql: Sql, alias: string) => {
  const field = (name: string) => sql.literal(`${alias}.${name}`);
  return sql`${field("deleted_at")} IS NULL AND json_extract(${field("payload_json")},'$.sideChat') IS NULL
    AND COALESCE(json_extract(${field("payload_json")},'$.lineage.relationshipToParent'),'') <> 'subagent'`;
};

/**
 * The rowid of the newest message item that carries a message. The identity index stores the
 * message ID as an expression without affinity, so the unary `+` drops the compared column's TEXT
 * affinity. A TEXT comparison lets SQLite seek only by chat, scanning its message items per message.
 */
export const messageItemRow = (sql: Sql, threadId: Fragment, messageId: Fragment) =>
  sql`(SELECT candidate.rowid FROM orchestration_v2_projection_turn_items candidate INDEXED BY orchestration_v2_message_item_identity_idx
    WHERE candidate.thread_id=${threadId} AND candidate.type IN ('user_message','assistant_message')
      AND CASE WHEN json_valid(candidate.payload_json) THEN json_extract(candidate.payload_json,'$.messageId') END=+${messageId}
    ORDER BY candidate.ordinal DESC,candidate.turn_item_id LIMIT 1)`;

export const searchableRun = (sql: Sql) => sql`run.status IS NOT 'rolled_back'`;
export const searchableMessageItem = (sql: Sql) =>
  sql`NOT (item.type='user_message' AND run.status IS 'cancelled'
    AND json_extract(item.payload_json,'$.inputIntent') IS 'queued_turn')`;

/** People search a message by the words its sender wrote, also when a Mod rewrote them for its Agent. */
export const messageSearchText = (sql: Sql, alias: string) => {
  const payload = sql.literal(`${alias}.payload_json`);
  return sql`COALESCE(json_extract(${payload},'$.mods.written'),json_extract(${payload},'$.text'))`;
};

/** Search commands up to 4,096 Unicode characters. Output and diffs are outside the corpus. */
export const actionSearchText = (sql: Sql, alias: string) => {
  const payload = sql.literal(`${alias}.payload_json`);
  return sql`CASE WHEN json_valid(${payload}) THEN CASE ${sql.literal(`${alias}.type`)}
    WHEN 'command_execution' THEN CASE WHEN json_type(${payload},'$.input')='text'
      THEN substr(json_extract(${payload},'$.input'),1,4096) END
    WHEN 'file_change' THEN COALESCE(
      (SELECT group_concat(paths.path,char(10)) FROM (
        SELECT json_extract(value,'$.path') AS path FROM json_each(${payload},'$.changes') WHERE type='object'
        UNION ALL
        SELECT json_extract(value,'$.oldPath') AS path FROM json_each(${payload},'$.changes') WHERE type='object'
      ) paths),json_extract(${payload},'$.fileName'))
    END END`;
};

export const actionSearchSource = (sql: Sql) => sql`(
  SELECT rowid AS row_id,thread_id,turn_item_id,run_id,type,updated_at,
    ${actionSearchText(sql, "item")} AS text
  FROM orchestration_v2_projection_turn_items item
  WHERE type IN ('command_execution','file_change') AND status='completed'
)`;

/** Most folded items stay inline as text. Large items may use the Store's zstd codec. */
export const readSearchSegments = (sql: Sql, alias: string) => {
  const segments = sql.literal(`${alias}.segments`);
  return sql`CASE typeof(${segments}) WHEN 'blob' THEN zstd_text(${segments}) ELSE ${segments} END`;
};
