import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { encodeTextChunk } from "../../orchestration-v2/turnItemStorage.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE orchestration_v2_projection_turn_items ADD COLUMN text_length INTEGER`;
  yield* sql`ALTER TABLE orchestration_v2_projection_turn_items ADD COLUMN text_revision INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE orchestration_v2_projection_turn_items ADD COLUMN text_json_bytes INTEGER NOT NULL DEFAULT 0`;
  yield* sql`
    CREATE TABLE orchestration_v2_projection_turn_item_text_chunks (
      thread_id TEXT NOT NULL,
      item_id TEXT NOT NULL REFERENCES orchestration_v2_projection_turn_items(turn_item_id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      text_json TEXT NOT NULL,
      PRIMARY KEY (thread_id, item_id, revision)
    ) WITHOUT ROWID
  `;
  yield* sql`CREATE INDEX orchestration_v2_text_chunks_item_idx
    ON orchestration_v2_projection_turn_item_text_chunks(item_id)`;

  yield* sql`
    CREATE TRIGGER orchestration_v2_seal_turn_item_text
    AFTER UPDATE OF text_length ON orchestration_v2_projection_turn_items
    WHEN old.text_length IS NOT NULL AND new.text_length IS NULL
    BEGIN
      DELETE FROM orchestration_v2_projection_turn_item_text_chunks
      WHERE thread_id = old.thread_id AND item_id = old.turn_item_id;
    END
  `;

  const active = yield* sql<{ thread_id: string; turn_item_id: string; payload_json: string }>`
    SELECT thread_id, turn_item_id, payload_json
    FROM orchestration_v2_projection_turn_items
    WHERE type IN ('assistant_message', 'reasoning')
      AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.streaming') END = 1
  `;
  for (const row of active) {
    const { text } = JSON.parse(row.payload_json) as { text: unknown };
    if (typeof text !== "string") continue;
    const chunk = encodeTextChunk(text);
    if (text.length > 0)
      yield* sql`INSERT INTO orchestration_v2_projection_turn_item_text_chunks
        VALUES (${row.thread_id}, ${row.turn_item_id}, 0, ${chunk})`;
    yield* sql`UPDATE orchestration_v2_projection_turn_items
      SET text_length = ${text.length}, text_json_bytes = ${Buffer.byteLength(chunk)},
        payload_json = json_set(payload_json, '$.text', '')
      WHERE turn_item_id = ${row.turn_item_id}`;
  }
});
