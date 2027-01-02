import type { ThreadId } from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** What decides whether a Thread's content is still needed, read without decoding the Thread. */
export interface ConversationThread {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly deleted: boolean;
  readonly erased: boolean;
  /** A side chat goes with the conversation it hangs from, so it never keeps that one alive. */
  readonly sideChat: boolean;
}

interface ThreadRow {
  readonly thread_id: ThreadId;
  readonly title: string;
  readonly parent_id: ThreadId | null;
  readonly deleted: number;
  readonly erased: number;
  readonly side_chat: number;
}

const columns = (sql: SqlClient.SqlClient) => sql`
  thread.thread_id,
  thread.title,
  json_extract(thread.payload_json, '$.lineage.parentThreadId') AS parent_id,
  thread.deleted_at IS NOT NULL AS deleted,
  json_extract(thread.payload_json, '$.erasedAt') IS NOT NULL AS erased,
  json_type(thread.payload_json, '$.sideChat') IS NOT NULL AS side_chat
`;

const toThread = (row: ThreadRow): ConversationThread => ({
  threadId: row.thread_id,
  title: row.title,
  deleted: row.deleted === 1,
  erased: row.erased === 1,
  sideChat: row.side_chat === 1,
});

/** The Threads and every Thread below them that shares their root, such as an Agent's. */
export const readTree = Effect.fn("ConversationTree.readTree")(function* (
  threadIds: ReadonlyArray<ThreadId>,
) {
  if (threadIds.length === 0) return [];
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<ThreadRow>`
    SELECT ${columns(sql)}
    FROM orchestration_v2_projection_threads AS thread
    WHERE json_extract(thread.payload_json, '$.lineage.rootThreadId') IN (
      SELECT json_extract(seed.payload_json, '$.lineage.rootThreadId')
      FROM orchestration_v2_projection_threads AS seed
      WHERE seed.thread_id IN ${sql.in(threadIds)}
    )
  `;
  const byId = new Map(rows.map((row) => [row.thread_id, row]));
  const children = new Map<ThreadId, ThreadRow[]>();
  for (const row of rows) {
    if (row.parent_id === null) continue;
    const siblings = children.get(row.parent_id);
    if (siblings) siblings.push(row);
    else children.set(row.parent_id, [row]);
  }
  const tree = new Map<ThreadId, ThreadRow>();
  const queue = threadIds.flatMap((threadId) => byId.get(threadId) ?? []);
  for (const row of queue) {
    if (tree.has(row.thread_id)) continue;
    tree.set(row.thread_id, row);
    queue.push(...(children.get(row.thread_id) ?? []));
  }
  return [...tree.values()].map(toThread);
});

/**
 * Conversations outside `threadIds` that hang from one of them: a fork, which still shows its
 * history, and a side chat, which keeps its source from the start even when it took no history.
 */
export const readForks = Effect.fn("ConversationTree.readForks")(function* (
  threadIds: ReadonlyArray<ThreadId>,
) {
  if (threadIds.length === 0) return [];
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<ThreadRow>`
    SELECT ${columns(sql)}
    FROM orchestration_v2_projection_threads AS thread
    WHERE (
        (
          json_extract(thread.payload_json, '$.forkedFrom.threadId') IN ${sql.in(threadIds)}
          AND json_extract(thread.payload_json, '$.forkedFrom.type') = 'run'
        )
        OR json_extract(thread.payload_json, '$.sideChat.sourceThreadId') IN ${sql.in(threadIds)}
      )
      AND json_extract(thread.payload_json, '$.erasedAt') IS NULL
      AND thread.thread_id NOT IN ${sql.in(threadIds)}
    ORDER BY thread.created_at, thread.thread_id
  `;
  return rows.map(toThread);
});
