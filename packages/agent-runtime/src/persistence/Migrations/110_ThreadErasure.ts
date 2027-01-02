import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Erasing a deleted Thread removes its files and native history itself, and an outbox row nothing
 * can decode would stop the lane. One index holds the deleted Threads whose content is still here,
 * the other finds the side chats that go with a conversation.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    DELETE FROM orchestration_v2_effect_outbox
    WHERE effect_type IN ('attachment.cleanup', 'side-chat.discard-native')
  `;
  yield* sql`
    CREATE INDEX idx_orchestration_v2_projection_threads_unerased
    ON orchestration_v2_projection_threads(created_at)
    WHERE deleted_at IS NOT NULL AND json_extract(payload_json, '$.erasedAt') IS NULL
  `;
  yield* sql`
    CREATE INDEX idx_orchestration_v2_projection_threads_side_chat_source
    ON orchestration_v2_projection_threads(json_extract(payload_json, '$.sideChat.sourceThreadId'))
  `;
});
