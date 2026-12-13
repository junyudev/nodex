import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Maintenance purges a deleted chat's rows from these tables in small batches by thread.
  yield* sql`CREATE INDEX IF NOT EXISTS orchestration_v2_attachment_refs_thread_idx
    ON orchestration_v2_projection_attachment_refs(thread_id)`;
  yield* sql`CREATE INDEX IF NOT EXISTS projection_thread_messages_thread_idx
    ON projection_thread_messages(thread_id)`;
});
