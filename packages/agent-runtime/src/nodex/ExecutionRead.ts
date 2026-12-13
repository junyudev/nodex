import { createHash } from "node:crypto";
import { ThreadId, type RunId, type OrchestrationV2Run } from "@nodex/runtime-contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { readOnly } from "@nodex/runtime-shared/nodeSqliteClient";
import { EffectOutboxV2 } from "../orchestration-v2/EffectOutbox.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import type {
  AgentThreadActivityAction,
  AgentThreadExecution,
  AgentThreadLatestActivity,
} from "./Interface.ts";
import { readSessionAttention } from "../orchestration-v2/SessionAttention.ts";
import * as PlanLiterals from "../persistence/PlanLiterals.ts";

export class ExecutionReadError extends Schema.TaggedError<ExecutionReadError>()(
  "ExecutionReadError",
  {
    reason: Schema.Literals(["thread_unavailable", "run_unavailable", "history_unavailable"]),
    cause: Schema.Defect(),
  },
) {}

export const terminal = (status: string | null) =>
  status === null ||
  ["completed", "interrupted", "failed", "cancelled", "rolled_back"].includes(status);

/** Indexed point reads return one selected Run, its continuation tip and compact progress metadata. */
export const readExecution = Effect.fn("Runtime.readExecution")(function* (input: {
  readonly threadId: ThreadId;
  readonly runId?: string | null | undefined;
  readonly messageId?: string | undefined;
}) {
  const sql = yield* SqlClient.SqlClient;
  const read = sql.withTransaction(
    Effect.gen(function* () {
      const thread = yield* sql<{
        thread_id: string;
      }>`SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE thread_id = ${input.threadId} AND deleted_at IS NULL LIMIT 1`;
      if (!thread[0])
        return yield* new ExecutionReadError({ reason: "thread_unavailable", cause: null });
      if (input.messageId !== undefined && input.runId !== undefined)
        return yield* new ExecutionReadError({
          reason: "run_unavailable",
          cause: "Choose either Run or message identity",
        });
      const selected =
        input.runId === null
          ? []
          : yield* sql<{ run_id: string }>`
      SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id = ${input.threadId}
        AND ${
          input.messageId !== undefined
            ? sql`run_id = (SELECT run_id FROM orchestration_v2_projection_messages
          WHERE thread_id = ${input.threadId} AND message_id = ${input.messageId} AND role = 'user')`
            : input.runId === undefined
              ? sql`1 = 1`
              : sql`run_id = ${input.runId}`
        }
      ORDER BY ordinal DESC LIMIT 1`;
      const selectedRunId = selected[0]?.run_id ?? null;
      if ((input.runId || input.messageId) && selectedRunId === null)
        return yield* new ExecutionReadError({ reason: "run_unavailable", cause: input.runId });
      if (selectedRunId === null)
        return {
          selectedRunId: null,
          runId: null,
          status: null,
          continuationPending: false,
          activeFlags: [],
          revision: "empty",
        } satisfies AgentThreadExecution;
      // Ordinals strictly increase through a continuation chain. This also prevents malformed
      // cyclic data from recursing, without loading unrelated Runs or imposing a history cap.
      const rows = yield* sql<{
        run_id: string;
        status: OrchestrationV2Run["status"];
        payload: string;
      }>`
      WITH RECURSIVE chain(run_id, ordinal, status, payload_json) AS (
        SELECT run_id, ordinal, status, payload_json FROM orchestration_v2_projection_runs
        WHERE thread_id = ${input.threadId} AND run_id = ${selectedRunId}
        UNION ALL
        SELECT next.run_id, next.ordinal, next.status, next.payload_json
        FROM chain JOIN orchestration_v2_projection_runs next
          ON next.thread_id = ${input.threadId}
          AND json_extract(next.payload_json, '$.restartContinuationOfRunId') = chain.run_id
          AND next.ordinal > chain.ordinal
        WHERE next.run_id = (SELECT child.run_id FROM orchestration_v2_projection_runs child
          WHERE child.thread_id = ${input.threadId}
            AND json_extract(child.payload_json, '$.restartContinuationOfRunId') = chain.run_id
            AND child.ordinal > chain.ordinal ORDER BY child.ordinal DESC LIMIT 1)
      ) SELECT run_id, status, json_object('requestedAt',json_extract(payload_json,'$.requestedAt'),
          'completedAt',json_extract(payload_json,'$.completedAt')) AS payload
        FROM chain ORDER BY ordinal DESC LIMIT 1`;
      const run = rows[0]!;
      const waiting = yield* sql<{ waiting: number }>`SELECT EXISTS (
        SELECT 1 FROM orchestration_v2_run_activations
        WHERE run_id = ${run.run_id} AND state = 'waiting'
      ) AS waiting`;
      const status = !terminal(run.status) && waiting[0]?.waiting === 1 ? "queued" : run.status;
      const pending = terminal(run.status)
        ? yield* sql<{ status: string }>`
      SELECT status FROM orchestration_v2_effect_outbox
      WHERE effect_id = ${`effect:restart-continuation:${run.run_id}`} AND status IN ('pending','running') LIMIT 1`
        : [];
      const attention = (yield* readSessionAttention([input.threadId], run.run_id)).get(
        input.threadId,
      );
      const progress = yield* sql<{ updated_at: string | null; item_count: number }>`
        SELECT MAX(updated_at) AS updated_at, COUNT(*) AS item_count
        FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ${input.threadId} AND run_id = ${run.run_id}`;
      const items = yield* sql<{
        turn_item_id: string;
        type: string;
        status: string;
        updated_at: string;
      }>`
      SELECT turn_item_id,type,status,updated_at FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${input.threadId} AND run_id = ${run.run_id}
      ORDER BY ordinal DESC LIMIT 1`;
      const activeFlags = attention?.activeFlags ?? [];
      return {
        selectedRunId,
        runId: run.run_id,
        status,
        continuationPending: pending.length > 0,
        activeFlags,
        revision: createHash("sha256")
          .update(JSON.stringify({ run, status, pending, attention, items, progress }))
          .digest("base64url"),
      } satisfies AgentThreadExecution;
    }),
  );
  return yield* readOnly(read).pipe(
    Effect.mapError((cause) =>
      cause instanceof ExecutionReadError
        ? cause
        : new ExecutionReadError({ reason: "history_unavailable", cause }),
    ),
  );
});

/** Replay begins before the read; effect settlement covers declined continuations with no domain event. */
export const waitExecution = Effect.fn("Runtime.waitExecution")(function* (input: {
  readonly threadId: ThreadId;
  readonly runId: string | null;
  readonly afterRevision: string;
  readonly timeoutMs: number;
}) {
  const orchestrator = yield* OrchestratorV2;
  const outbox = yield* EffectOutboxV2;
  const deadline = (yield* Clock.currentTimeMillis) + input.timeoutMs;
  for (;;) {
    const afterSequence = yield* orchestrator.getThreadEventSequence(input.threadId);
    const current = yield* readExecution(input);
    if (current.revision !== input.afterRevision) return current;
    const remaining = deadline - (yield* Clock.currentTimeMillis);
    if (remaining <= 0) return current;
    const events = orchestrator.streamStoredEventsFrom({
      threadId: input.threadId,
      afterSequence,
      capturedCursor: true,
    });
    const settlement =
      current.continuationPending && current.runId
        ? outbox.awaitSettled(`effect:restart-continuation:${current.runId}`)
        : Effect.never;
    const wake = Effect.raceFirst(Stream.runHead(events).pipe(Effect.asVoid), settlement);
    const result = yield* wake.pipe(Effect.timeoutOption(remaining));
    // Always re-read at the deadline, including a completion that raced the clock.
    if (Option.isNone(result)) return yield* readExecution(input);
  }
});

export const readExecutionItemIds = Effect.fn("Runtime.readExecutionItemIds")(function* (
  threadId: ThreadId,
  runId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* readOnly(
    sql.withTransaction(
      Effect.gen(function* () {
        const reply = yield* sql<{
          turn_item_id: string;
        }>`SELECT turn_item_id FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId} AND run_id = ${runId} AND type = 'assistant_message' ORDER BY ordinal DESC LIMIT 1`;
        const activity = yield* sql<{
          turn_item_id: string;
          type: string;
          status: string;
          updated_at: string;
        }>`
      SELECT turn_item_id,type,status,updated_at FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId} AND run_id = ${runId} AND type NOT IN ('user_message','assistant_message','reasoning')
      ORDER BY ordinal DESC LIMIT 1`;
        return { replyId: reply[0]?.turn_item_id ?? null, activity: activity[0] ?? null };
      }),
    ),
  );
});

const LINE_LENGTH = 140;
const REPLY_WINDOW = 512;

type ActivityRow = Pick<AgentThreadLatestActivity, "kind" | "status" | "updatedAt"> & {
  readonly itemId: string;
  readonly textLength: number | null;
  readonly subject: string | null;
  readonly readPath: string | null;
};

/**
 * What an activity row says, as an action and the bounded subject it acted on. Readers phrase it
 * in their own language; a thread's words never cross this boundary beyond the excerpt.
 */
export function activitySummary({
  kind,
  subject,
  readPath,
  truncated = false,
}: Pick<ActivityRow, "kind" | "subject" | "readPath"> & { truncated?: boolean }): Pick<
  AgentThreadLatestActivity,
  "action" | "detail"
> | null {
  const reading = kind === "command_execution" && readPath;
  const detail = (reading || subject)?.trim().replace(/\s+/gu, " ");
  if (!detail) return null;
  const action: AgentThreadActivityAction =
    kind === "assistant_message"
      ? "reply"
      : reading
        ? "read"
        : kind === "command_execution"
          ? "run"
          : kind === "file_change"
            ? "edit"
            : kind === "dynamic_tool"
              ? "call"
              : "search";
  const chars = Array.from(detail);
  if (action === "reply" && (truncated || chars.length > LINE_LENGTH))
    return { action, detail: "…" + chars.slice(1 - LINE_LENGTH).join("") };
  return {
    action,
    detail: chars.length > LINE_LENGTH ? chars.slice(0, LINE_LENGTH - 1).join("") + "…" : detail,
  };
}

/** One thread's own work, without inherited history, command output, tool arguments or diffs. */
export const readLatestActivity = Effect.fn("Runtime.readLatestActivity")(function* (
  threadId: ThreadId,
) {
  const sql = yield* SqlClient.SqlClient;
  const latest = Effect.fnUntraced(function* (replyOnly: boolean) {
    const [row] = yield* sql<ActivityRow>`
    SELECT item.type AS kind, item.status, item.updated_at AS updatedAt,
      item.turn_item_id AS itemId, item.text_length AS textLength,
      CASE WHEN item.type = 'command_execution'
        AND json_array_length(item.payload_json, '$.commandActions') = 1
        AND json_extract(item.payload_json, '$.commandActions[0].type') = 'read'
        THEN substr(json_extract(item.payload_json, '$.commandActions[0].path'), 1, 256) END AS readPath,
      substr(CASE item.type
        WHEN 'command_execution' THEN json_extract(item.payload_json, '$.input')
        WHEN 'file_change' THEN COALESCE(json_extract(item.payload_json, '$.changes[0].path'),
          json_extract(item.payload_json, '$.fileName'))
        WHEN 'dynamic_tool' THEN COALESCE(
          json_extract(item.payload_json, '$.mcpToolCall.server') || '.' || json_extract(item.payload_json, '$.mcpToolCall.tool'),
          json_extract(item.payload_json, '$.toolName'))
        WHEN 'file_search' THEN COALESCE(json_extract(item.payload_json, '$.pattern'), json_extract(item.payload_json, '$.directory'))
        WHEN 'web_search' THEN COALESCE(json_extract(item.payload_json, '$.action.query'),
          json_extract(item.payload_json, '$.action.queries[0]'), json_extract(item.payload_json, '$.patterns[0]'))
        WHEN 'assistant_message' THEN CASE WHEN item.text_length IS NULL
          THEN substr(json_extract(item.payload_json, '$.text'), ${-REPLY_WINDOW}) END
      END, 1, 512) AS subject
    FROM orchestration_v2_projection_turn_items item
    LEFT JOIN orchestration_v2_projection_runs run ON run.run_id = item.run_id AND run.thread_id = item.thread_id
    WHERE item.thread_id = ${threadId} AND run.status IS NOT 'rolled_back'
      AND ${replyOnly ? sql`item.type = 'assistant_message'` : sql`item.type NOT IN ('user_message','reasoning')`}
    ORDER BY item.ordinal DESC, item.turn_item_id DESC LIMIT 1`;
    if (!row) return null;
    if (row.kind !== "assistant_message" || !row.textLength)
      return { row, summary: activitySummary(row) };

    // Read backward on the chunk primary key. Keep short chunks escaped until JS can
    // join split surrogate pairs, and bound even a large initial streaming snapshot.
    const chunks = yield* sql<{ quoted: string }>`
      SELECT CASE WHEN octet_length(text_json) > ${REPLY_WINDOW}
        THEN json_quote(substr(json_extract('"' || text_json || '"', '$'), ${-REPLY_WINDOW}))
        ELSE '"' || text_json || '"' END AS quoted
      FROM orchestration_v2_projection_turn_item_text_chunks
      WHERE thread_id = ${threadId} AND item_id = ${row.itemId}
      ORDER BY revision DESC LIMIT ${PlanLiterals.limit(sql, LINE_LENGTH + 1)}`;
    let subject = "";
    for (const { quoted } of chunks) {
      subject = (JSON.parse(quoted) as string) + subject;
      if (subject.length >= REPLY_WINDOW) break;
    }
    const summary = activitySummary({
      ...row,
      subject,
      truncated: subject.length < row.textLength,
    });
    return { row, summary };
  });
  return yield* readOnly(
    sql.withTransaction(
      Effect.gen(function* () {
        // An activity with nothing to name falls back to the thread's latest reply.
        const found = (yield* latest(false)) ?? null;
        const chosen =
          found && !found.summary && found.row.kind !== "assistant_message"
            ? ((yield* latest(true)) ?? found)
            : found;
        if (!chosen?.summary) return null;
        return {
          kind: chosen.row.kind,
          status: chosen.row.status,
          updatedAt: chosen.row.updatedAt,
          ...chosen.summary,
        } satisfies AgentThreadLatestActivity;
      }),
    ),
  );
});
