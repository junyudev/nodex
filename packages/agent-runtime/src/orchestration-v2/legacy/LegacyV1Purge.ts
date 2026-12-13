import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

/** Whether a deleted chat, as `thread`, still has a legacy transcript to purge. */
export const legacyTranscriptRemains = (sql: SqlClient.SqlClient) =>
  sql`EXISTS (SELECT 1 FROM projection_thread_messages WHERE thread_id = thread.thread_id)`;

/**
 * Removes a deleted chat's legacy transcript, the source its import reads, in the batches
 * `drain` runs, then retitles its legacy row and marks its import done so nothing refills it.
 */
export const purgeLegacyThread = Effect.fnUntraced(function* (input: {
  readonly threadId: string;
  readonly title: string;
  readonly now: string;
  readonly batchSize: number;
  readonly drain: (
    batch: Effect.Effect<ReadonlyArray<unknown>, SqlError.SqlError>,
  ) => Effect.Effect<void, SqlError.SqlError>;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* input.drain(sql`
    DELETE FROM projection_thread_messages WHERE rowid IN (
      SELECT rowid FROM projection_thread_messages WHERE thread_id = ${input.threadId}
      LIMIT ${sql.literal(String(input.batchSize))}
    ) RETURNING 1 AS purged
  `);
  // Its legacy events then go with the rest of the log.
  yield* sql`
    UPDATE orchestration_v2_legacy_imports SET transcript_imported_at = ${input.now}
    WHERE thread_id = ${input.threadId} AND transcript_imported_at IS NULL
  `;
  yield* sql`UPDATE projection_threads SET title = ${input.title} WHERE thread_id = ${input.threadId}`;
});
