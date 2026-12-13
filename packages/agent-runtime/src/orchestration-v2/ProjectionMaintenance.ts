import * as NodeSqliteClient from "@nodex/runtime-shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import {
  EVENT_LOG_PRUNE_MARK,
  EVENT_LOG_PRUNED_THROUGH,
} from "../persistence/OrchestrationEventStore.ts";
import * as PlanLiterals from "../persistence/PlanLiterals.ts";
import { legacyTranscriptRemains, purgeLegacyThread } from "./legacy/LegacyV1Purge.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

export class ProjectionMaintenanceError extends Schema.TaggedError<ProjectionMaintenanceError>()(
  "ProjectionMaintenanceError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface ProjectionMaintenanceV2Shape {
  /** Deletes events the projections already cover once they are older than the retained history. */
  readonly pruneEventStore: (
    betweenPages?: Effect.Effect<void>,
  ) => Effect.Effect<{ readonly deletedEventCount: number }, ProjectionMaintenanceError>;
  /**
   * Removes the conversation of every deleted chat nothing still shows, in batches that rest on
   * `betweenPages`, and returns the number of rows removed.
   */
  readonly purgeDeletedThreads: (
    betweenPages?: Effect.Effect<void>,
  ) => Effect.Effect<{ readonly purgedRowCount: number }, ProjectionMaintenanceError>;
}

export class ProjectionMaintenanceV2 extends Context.Service<
  ProjectionMaintenanceV2,
  ProjectionMaintenanceV2Shape
>()("nodex/runtime/orchestration-v2/ProjectionMaintenance/ProjectionMaintenanceV2") {}

// Reconnecting clients replay this tail; older cursors reload a snapshot.
const RETAINED_EVENT_HISTORY = Duration.days(1);
// Small pages bound the writer's synchronous deletes.
const PAGE_SIZE = 50;

// Titles default to a chat's first message, so a deleted chat's tombstone cannot keep its own.
export const DELETED_THREAD_TITLE = "Deleted chat";

/**
 * Every table whose rows hold a deleted chat's conversation, with the key a batch deletes by. The
 * thread row stays as the chat's tombstone, with what recovery, storage cleanup and usage still
 * read: run attempts, provider threads, sessions and turns, checkpoints and context transfers.
 */
const DELETED_THREAD_CONTENT = [
  ["orchestration_v2_turn_item_positions", "rowid"],
  ["orchestration_v2_projection_turn_item_text_chunks", "item_id, revision"],
  ["orchestration_v2_projection_turn_items", "rowid"],
  ["orchestration_v2_projection_messages", "rowid"],
  ["orchestration_v2_projection_plans", "rowid"],
  ["orchestration_v2_projection_runtime_requests", "rowid"],
  ["orchestration_v2_projection_context_handoffs", "rowid"],
  ["orchestration_v2_projection_attachment_refs", "owner_id, attachment_id"],
  ["orchestration_v2_projection_subagents", "rowid"],
  ["orchestration_v2_projection_nodes", "rowid"],
  ["orchestration_v2_projection_runs", "rowid"],
  ["mcp_app_model_context", "rowid"],
  ["session_search_native_items", "rowid"],
] as const;

/**
 * Events of a chat's stream that outlive its purge: the thread's own creation and deletion, and an
 * ownerless provider thread's update, from which importing an execution store finds its owner.
 */
const keptByPurgeSql = (event: string) => `(
  ${event}.event_type IN ('thread.created', 'thread.deleted')
  OR (${event}.event_type = 'provider-thread.updated'
    AND json_type(${event}.payload_json, '$.appThreadId') = 'null')
)`;

type MetadataRow = {
  readonly projection_name: string;
  readonly last_sequence: number;
  readonly updated_at: string;
};

export const layer: Layer.Layer<ProjectionMaintenanceV2, never, SqlClient.SqlClient> = Layer.effect(
  ProjectionMaintenanceV2,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const keptByPurge = (event: string) => sql.literal(keptByPurgeSql(event));
    // One chat's agent events, in stream order.
    const streamEvents = sql.literal(`orchestration_events
      INDEXED BY idx_orchestration_events_agent_stream_sequence
      WHERE application_event_version = 2 AND aggregate_kind = 'thread'`);

    const writeMetadata = (name: string, sequence: number, at: DateTime.Utc) => sql`
      INSERT INTO orchestration_v2_projection_metadata (
        projection_name, schema_version, last_sequence, updated_at
      )
      VALUES (
        ${name},
        ${ProjectionStore.ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION},
        ${sequence},
        ${DateTime.formatIso(at)}
      )
      ON CONFLICT(projection_name) DO UPDATE SET
        last_sequence = excluded.last_sequence,
        updated_at = excluded.updated_at
    `;

    const pruneEvents = Effect.fnUntraced(function* (
      throughSequence: number,
      betweenPages: Effect.Effect<void>,
    ) {
      let deleted = 0;
      let cursor = 0;
      while (cursor < throughSequence) {
        // Rows committed after this read only make candidates older, so deleting them stays safe.
        const rows = yield* sql<{ readonly sequence: number; readonly prunable: number }>`
          SELECT
            event.sequence,
            CASE
              WHEN event.application_event_version = 1 THEN 0
              -- The legacy importer treats a thread without thread.created as not yet imported.
              WHEN event.event_type = 'thread.created' THEN 0
              -- An unfinished transcript import decides which messages are left from these.
              WHEN event.event_id LIKE 'migration:v1:%' AND EXISTS (
                SELECT 1 FROM orchestration_v2_legacy_imports AS legacy_import
                WHERE legacy_import.thread_id = event.stream_id
                  AND legacy_import.transcript_imported_at IS NULL
              ) THEN 0
              -- Importing an execution store finds an ownerless provider thread's owner here.
              WHEN event.event_type = 'provider-thread.updated'
                AND json_type(event.payload_json, '$.appThreadId') = 'null' THEN 0
              -- The newest row keeps each stream's high water, stream_version, and snapshot sequence.
              -- Only V2 rows reach here; a project stream holds a handful of events.
              WHEN event.sequence = CASE event.aggregate_kind
                WHEN 'thread' THEN (
                  SELECT MAX(newer.sequence)
                  FROM orchestration_events AS newer
                    INDEXED BY idx_orchestration_events_agent_stream_sequence
                  WHERE newer.application_event_version = 2 AND newer.aggregate_kind = 'thread'
                    AND newer.stream_id = event.stream_id
                )
                ELSE (
                  SELECT MAX(newer.sequence) FROM orchestration_events AS newer
                  WHERE newer.aggregate_kind = event.aggregate_kind
                    AND newer.stream_id = event.stream_id
                )
              END THEN 0
              ELSE 1
            END AS prunable
          FROM orchestration_events AS event
          WHERE event.sequence > ${cursor}
            AND event.sequence <= ${throughSequence}
          ORDER BY event.sequence ASC
          LIMIT ${PlanLiterals.limit(sql, PAGE_SIZE)}
        `.pipe(NodeSqliteClient.readOnly);
        const obsolete = rows.filter((row) => row.prunable === 1).map((row) => row.sequence);
        yield* Effect.yieldNow;
        if (obsolete.length > 0) {
          yield* sql`DELETE FROM orchestration_events WHERE sequence IN ${sql.in(obsolete)}`;
          deleted += obsolete.length;
          yield* Effect.yieldNow;
        }
        // Rest after every page, including the last, so the next loop starts a fresh slice.
        yield* betweenPages;
        if (rows.length < PAGE_SIZE) break;
        cursor = rows.at(-1)?.sequence ?? throughSequence;
      }
      return deleted;
    });

    // A pass prunes through the mark the previous pass left once that mark is a day old, so at
    // least RETAINED_EVENT_HISTORY of events always remains. Until then a pass reads one row.
    const pruneEventStore = Effect.fn("ProjectionMaintenance.pruneEventStore")(
      function* (betweenPages: Effect.Effect<void> = Effect.void) {
        const now = yield* DateTime.now;
        const metadata = yield* sql<MetadataRow>`
          SELECT projection_name, last_sequence, updated_at
          FROM orchestration_v2_projection_metadata
          WHERE projection_name IN (
            'thread-projections', ${EVENT_LOG_PRUNE_MARK}, ${EVENT_LOG_PRUNED_THROUGH}
          )
        `.pipe(NodeSqliteClient.readOnly);
        const read = (name: string) => metadata.find((row) => row.projection_name === name);
        const mark = read(EVENT_LOG_PRUNE_MARK);
        const markIsDue =
          mark !== undefined &&
          DateTime.toEpochMillis(now) - Date.parse(mark.updated_at) >=
            Duration.toMillis(RETAINED_EVENT_HISTORY);
        if (mark !== undefined && !markIsDue) return { deletedEventCount: 0 };

        // Fixed bounds: foreground commits during the pass wait for the next one.
        const bounds = yield* sql<{ readonly sequence: number }>`
          SELECT COALESCE(MAX(sequence), 0) AS sequence FROM orchestration_events
        `.pipe(NodeSqliteClient.readOnly);
        const head = bounds[0]?.sequence ?? 0;
        let deletedEventCount = 0;
        if (mark !== undefined) {
          const projected = read("thread-projections")?.last_sequence ?? 0;
          const prunedThrough = read(EVENT_LOG_PRUNED_THROUGH)?.last_sequence ?? 0;
          const throughSequence = Math.max(Math.min(mark.last_sequence, projected), prunedThrough);
          if (throughSequence > prunedThrough) {
            // Publish the boundary first so resuming clients reload a snapshot, never a partial replay.
            yield* writeMetadata(EVENT_LOG_PRUNED_THROUGH, throughSequence, now);
          }
          deletedEventCount = yield* pruneEvents(throughSequence, betweenPages);
        }
        // An interrupted pass leaves its mark due, so the next process resumes where this one stopped.
        yield* writeMetadata(EVENT_LOG_PRUNE_MARK, head, now);
        return { deletedEventCount };
      },
      Effect.mapError(
        (cause) => new ProjectionMaintenanceError({ operation: "prune event store", cause }),
      ),
    );

    // A run fork shows its source's history without copying it, through any chain of forks, and a
    // pending merge-back still reads its source. Such a deleted chat keeps its content until every
    // live chat that shows it is deleted too.
    const purgeableThreads = sql<{ readonly thread_id: string }>`
      WITH RECURSIVE shown(thread_id) AS (
        SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL
        UNION
        SELECT transfer.source_thread_id
        FROM orchestration_v2_projection_context_transfers AS transfer
        JOIN orchestration_v2_projection_threads AS target
          ON target.thread_id = transfer.target_thread_id
        WHERE transfer.type = 'merge_back' AND transfer.status = 'pending'
          AND target.deleted_at IS NULL
        UNION
        SELECT json_extract(fork.payload_json, '$.forkedFrom.threadId')
        FROM shown
        JOIN orchestration_v2_projection_threads AS fork ON fork.thread_id = shown.thread_id
        WHERE json_extract(fork.payload_json, '$.forkedFrom.type') = 'run'
      )
      SELECT thread.thread_id
      FROM orchestration_v2_projection_threads AS thread
      WHERE thread.deleted_at IS NOT NULL
        AND thread.thread_id NOT IN (SELECT thread_id FROM shown WHERE thread_id IS NOT NULL)
        -- Its deletion's cleanup still reads it; a later pass takes it.
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_effect_outbox AS effect
          WHERE effect.thread_id = thread.thread_id AND effect.status IN ('pending', 'running')
        )
        -- A live parent settles its delegated task from this child's Runs.
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_subagents AS task
          JOIN orchestration_v2_projection_threads AS parent ON parent.thread_id = task.thread_id
          WHERE task.child_thread_id = thread.thread_id
            AND task.status IN ('idle', 'pending', 'running', 'waiting')
            AND parent.deleted_at IS NULL
        )
        -- A live child still reports to the tasks this chat delegated.
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_subagents AS task
          JOIN orchestration_v2_projection_threads AS child ON child.thread_id = task.child_thread_id
          WHERE task.thread_id = thread.thread_id
            AND task.status IN ('pending', 'running', 'waiting')
            AND child.deleted_at IS NULL
        )
        -- Only chats with something left, so a purged chat costs a pass nothing more.
        AND ${sql.or([
          sql`thread.title <> ${DELETED_THREAD_TITLE}`,
          sql`thread.conversation_preview <> ''`,
          sql`EXISTS (
            SELECT 1 FROM ${streamEvents} AND stream_id = thread.thread_id
              AND (NOT ${keptByPurge("orchestration_events")}
                OR (event_type IN ('thread.created', 'thread.deleted')
                  AND json_extract(payload_json, '$.title') IS NOT ${DELETED_THREAD_TITLE}))
          )`,
          sql`EXISTS (SELECT 1 FROM session_search_threads WHERE thread_id = thread.thread_id)`,
          ...DELETED_THREAD_CONTENT.map(
            ([table]) =>
              sql`EXISTS (SELECT 1 FROM ${sql(table)} WHERE thread_id = thread.thread_id)`,
          ),
          legacyTranscriptRemains(sql),
        ])}
    `.pipe(NodeSqliteClient.readOnly);

    const purgeThread = Effect.fnUntraced(function* (
      threadId: string,
      now: string,
      betweenPages: Effect.Effect<void>,
    ) {
      let purged = 0;
      // Each statement commits on its own, so a long chat never holds the writer for long.
      const drain = Effect.fnUntraced(function* (
        batch: Effect.Effect<ReadonlyArray<unknown>, SqlError.SqlError>,
      ) {
        for (;;) {
          const rows = yield* batch;
          purged += rows.length;
          yield* Effect.yieldNow;
          yield* betweenPages;
          if (rows.length < PAGE_SIZE) return;
        }
      });
      const head = sql`(SELECT MAX(sequence) FROM ${streamEvents} AND stream_id = ${threadId})`;
      yield* sql`
        UPDATE orchestration_events SET payload_json = json_set(payload_json, '$.title', ${DELETED_THREAD_TITLE})
        WHERE sequence IN (
          SELECT sequence FROM ${streamEvents} AND stream_id = ${threadId}
            AND event_type IN ('thread.created', 'thread.deleted')
            AND json_extract(payload_json, '$.title') IS NOT ${DELETED_THREAD_TITLE}
        )
      `;
      // The newest event holds the stream's position, so it becomes the chat's tombstone: its
      // latest deletion or creation event as the chat stands now, without its title.
      yield* sql`
        UPDATE orchestration_events AS head
        SET event_type = 'thread.deleted',
          payload_json = json_set(source.payload_json, '$.title', ${DELETED_THREAD_TITLE},
            '$.deletedAt', thread.deleted_at, '$.updatedAt', thread.updated_at),
          metadata_json = source.metadata_json
        FROM (
          SELECT payload_json, metadata_json FROM ${streamEvents} AND stream_id = ${threadId}
            AND event_type IN ('thread.created', 'thread.deleted')
          ORDER BY sequence DESC LIMIT 1
        ) AS source, orchestration_v2_projection_threads AS thread
        WHERE thread.thread_id = ${threadId}
          AND head.sequence = ${head}
          AND NOT ${keptByPurge("head")}
      `;
      yield* drain(sql`
        DELETE FROM orchestration_events WHERE sequence IN (
          SELECT sequence FROM ${streamEvents} AND stream_id = ${threadId}
            AND NOT ${keptByPurge("orchestration_events")} AND sequence < ${head}
          LIMIT ${PlanLiterals.limit(sql, PAGE_SIZE)}
        ) RETURNING 1 AS purged
      `);
      for (const [table, key] of DELETED_THREAD_CONTENT)
        yield* drain(sql`
          DELETE FROM ${sql(table)} WHERE (${sql.literal(key)}) IN (
            SELECT ${sql.literal(key)} FROM ${sql(table)} WHERE thread_id = ${threadId}
            LIMIT ${PlanLiterals.limit(sql, PAGE_SIZE)}
          ) RETURNING 1 AS purged
        `);
      yield* purgeLegacyThread({
        threadId,
        title: DELETED_THREAD_TITLE,
        now,
        batchSize: PAGE_SIZE,
        drain,
      }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
      // The search index drops a deleted chat when it next indexes it.
      yield* sql`
        INSERT INTO session_search_dirty(thread_id, scan)
        SELECT ${threadId}, 0
        WHERE EXISTS (SELECT 1 FROM session_search_threads WHERE thread_id = ${threadId})
        ON CONFLICT(thread_id) DO UPDATE SET
          revision = excluded.revision, scan = 0, message_at = '', action_ordinal = -1, source_id = ''
      `;
      // Last, because the tombstone title is what marks the purge done.
      yield* sql`
        UPDATE orchestration_v2_projection_threads
        SET title = ${DELETED_THREAD_TITLE},
          payload_json = json_set(payload_json, '$.title', ${DELETED_THREAD_TITLE}),
          conversation_preview = '', conversation_preview_at = NULL, conversation_preview_id = NULL
        WHERE thread_id = ${threadId}
      `;
      return purged;
    });

    const purgeDeletedThreads = Effect.fn("ProjectionMaintenance.purgeDeletedThreads")(
      function* (betweenPages: Effect.Effect<void> = Effect.void) {
        const now = DateTime.formatIso(yield* DateTime.now);
        let purgedRowCount = 0;
        for (const { thread_id } of yield* purgeableThreads)
          purgedRowCount += yield* purgeThread(thread_id, now, betweenPages);
        return { purgedRowCount };
      },
      Effect.mapError(
        (cause) => new ProjectionMaintenanceError({ operation: "purge deleted chats", cause }),
      ),
    );

    return ProjectionMaintenanceV2.of({ pruneEventStore, purgeDeletedThreads });
  }),
);
