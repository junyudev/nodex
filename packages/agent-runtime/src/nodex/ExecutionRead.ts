import { createHash } from "node:crypto";
import {
  ThreadId,
  type RunId,
  type OrchestrationV2PlanStep,
  type OrchestrationV2Run,
} from "@nodex/runtime-contracts";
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
  AgentThreadAction,
  AgentThreadDoing,
  AgentThreadExecution,
  AgentThreadNow,
  AgentTurnItem,
} from "./Interface.ts";
import { thoughtHeadingSources } from "../../../../src/shared/thought-heading.ts";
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

const DETAIL_LENGTH = 140;
const SAID_LENGTH = 320;
/** Twice what a message shows, so whitespace and Markdown it sheds never leave it short. */
const SAID_WINDOW = 2 * SAID_LENGTH;
/** A summarized Thought's latest heading sits near its end, so only its end is read. */
const THOUGHT_WINDOW = 1024;

/** One line, its whitespace collapsed, bounded without splitting a Unicode character. */
const subjectLine = (value: string | null | undefined): string | null => {
  const line = value?.trim().replace(/\s+/gu, " ");
  if (!line) return null;
  const chars = Array.from(line);
  return chars.length > DETAIL_LENGTH ? chars.slice(0, DETAIL_LENGTH - 1).join("") + "…" : line;
};

/** The start of a message, as Markdown, bounded without splitting a Unicode character. */
export const messageHead = (text: string): string | null => {
  const head = text.trimStart();
  if (!head.trim()) return null;
  const chars = Array.from(head);
  return chars.length > SAID_LENGTH
    ? chars
        .slice(0, SAID_LENGTH - 1)
        .join("")
        .trimEnd() + "…"
    : head.trimEnd();
};

/**
 * The latest heading in the end of a Thought. A window that starts mid-line may start inside a
 * heading, so a cut window skips its first line.
 */
export const thoughtHeading = (text: string, cut: boolean): string | null => {
  const lineBreak = text.search(/[\r\n]/u);
  const source = !cut ? text : lineBreak < 0 ? "" : text.slice(lineBreak + 1);
  for (const heading of thoughtHeadingSources(source)) {
    const line = subjectLine(heading);
    if (line) return line;
  }
  return null;
};

const ACTIONS = {
  command_execution: "run",
  file_change: "edit",
  dynamic_tool: "call",
  file_search: "search",
  web_search: "search",
  subagent: "delegate",
  compaction: "compact",
} as const satisfies Partial<Record<AgentTurnItem["type"], AgentThreadAction>>;

type TextRow = {
  readonly itemId: string;
  readonly textLength: number | null;
  /** The bounded window of a settled item's text; a streaming item's text is in chunks. */
  readonly text: string | null;
};

type DoingRow = {
  readonly kind: AgentTurnItem["type"];
  /** Set while a message streams. */
  readonly textLength: number | null;
  readonly status: AgentTurnItem["status"];
  readonly startedAt: string | null;
  readonly readPath: string | null;
  readonly subject: string | null;
};

const isActionKind = (kind: AgentTurnItem["type"]): kind is keyof typeof ACTIONS => kind in ACTIONS;

/**
 * Where one thread's own work stands, from its latest Run that has begun: the Run's latest words,
 * the action under way or the Thought between actions, the to-do list it keeps and why it failed.
 * A handful of indexed point reads; only bounded windows of text are ever decoded.
 */
export const readThreadNow = Effect.fn("Runtime.readThreadNow")(function* (threadId: ThreadId) {
  const sql = yield* SqlClient.SqlClient;

  // Read on the chunk primary key, from whichever end the reader needs. Keep short chunks
  // escaped until JS can join split surrogate pairs, and bound even a large initial snapshot.
  const itemText = Effect.fnUntraced(function* (
    row: TextRow,
    from: "start" | "end",
    window: number,
  ) {
    if (row.textLength === null) return row.text ?? "";
    const chunks = yield* sql<{ quoted: string }>`
      SELECT CASE WHEN octet_length(text_json) > ${window}
        THEN json_quote(substr(json_extract('"' || text_json || '"', '$'), ${from === "start" ? 1 : -window}, ${window}))
        ELSE '"' || text_json || '"' END AS quoted
      FROM orchestration_v2_projection_turn_item_text_chunks
      WHERE thread_id = ${threadId} AND item_id = ${row.itemId}
      ORDER BY revision ${sql.literal(from === "start" ? "ASC" : "DESC")}
      LIMIT ${PlanLiterals.limit(sql, from === "start" ? SAID_LENGTH + 1 : THOUGHT_WINDOW / 4)}`;
    let text = "";
    for (const { quoted } of chunks) {
      const part = JSON.parse(quoted) as string;
      text = from === "start" ? text + part : part + text;
      if (text.length >= window) break;
    }
    return text;
  });

  const doingNow = Effect.fnUntraced(function* (runId: string) {
    const [latest] = yield* sql<DoingRow>`
      SELECT item.type AS kind, item.status, item.text_length AS textLength,
        json_extract(item.payload_json, '$.startedAt') AS startedAt,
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
          WHEN 'subagent' THEN (SELECT json_extract(subagent.payload_json, '$.title')
            FROM orchestration_v2_projection_subagents subagent
            WHERE subagent.subagent_id = json_extract(item.payload_json, '$.subagentId'))
        END, 1, 256) AS subject
      FROM orchestration_v2_projection_turn_items item
      WHERE item.thread_id = ${threadId} AND item.run_id = ${runId}
        AND item.type IN ('command_execution', 'file_change', 'dynamic_tool', 'file_search',
          'web_search', 'subagent', 'compaction', 'reasoning', 'assistant_message')
      ORDER BY item.ordinal DESC, item.turn_item_id DESC LIMIT 1`;
    if (latest && isActionKind(latest.kind)) {
      // An action waiting on approval is still the one it is about to take.
      if (latest.status === "running" || latest.status === "pending" || latest.status === "waiting")
        return {
          kind: "action",
          action: latest.readPath ? "read" : ACTIONS[latest.kind],
          detail: subjectLine(latest.readPath ?? latest.subject),
          startedAt: latest.startedAt,
        } satisfies AgentThreadDoing;
    } else if (
      latest?.kind === "assistant_message" &&
      (latest.textLength !== null || latest.status === "running")
    )
      return { kind: "writing" } satisfies AgentThreadDoing;
    // Between actions the thread thinks, as its transcript says, about its latest Thought.
    const [thought] = yield* sql<TextRow>`
      SELECT turn_item_id AS itemId, text_length AS textLength,
        CASE WHEN text_length IS NULL
          THEN substr(json_extract(payload_json, '$.text'), ${-THOUGHT_WINDOW}) END AS text
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId} AND run_id = ${runId} AND type = 'reasoning'
      ORDER BY ordinal DESC, turn_item_id DESC LIMIT 1`;
    const text = thought ? yield* itemText(thought, "end", THOUGHT_WINDOW) : "";
    return {
      kind: "thinking",
      heading: thoughtHeading(text, Array.from(text).length >= THOUGHT_WINDOW),
    } satisfies AgentThreadDoing;
  });

  return yield* readOnly(
    sql.withTransaction(
      Effect.gen(function* () {
        const [run] = yield* sql<{ runId: string; status: OrchestrationV2Run["status"] }>`
          SELECT run_id AS runId, status FROM orchestration_v2_projection_runs
          WHERE thread_id = ${threadId} AND status NOT IN ('queued', 'rolled_back')
          ORDER BY ordinal DESC LIMIT 1`;
        if (!run) return null;
        const [message] = yield* sql<TextRow>`
          SELECT turn_item_id AS itemId, text_length AS textLength,
            CASE WHEN text_length IS NULL
              THEN substr(json_extract(payload_json, '$.text'), 1, ${SAID_WINDOW}) END AS text
          FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId} AND run_id = ${run.runId} AND type = 'assistant_message'
            AND (text_length > 0 OR (text_length IS NULL AND json_extract(payload_json, '$.text') <> ''))
          ORDER BY ordinal DESC, turn_item_id DESC LIMIT 1`;
        const saidText = message
          ? messageHead(yield* itemText(message, "start", SAID_WINDOW))
          : null;
        const ended = terminal(run.status);
        const [plan] = ended
          ? []
          : yield* sql<{ steps: string | null }>`
          SELECT json_extract(payload_json, '$.steps') AS steps
          FROM orchestration_v2_projection_plans
          WHERE run_id = ${run.runId} AND thread_id = ${threadId}
            AND kind = 'todo_list' AND status = 'active'
          ORDER BY rowid DESC LIMIT 1`;
        const steps = plan?.steps
          ? (JSON.parse(plan.steps) as ReadonlyArray<
              Pick<OrchestrationV2PlanStep, "text" | "status" | "task">
            >)
          : [];
        const done = steps.filter((step) => step.status === "completed").length;
        const [failed] =
          run.status === "failed"
            ? yield* sql<{ message: string | null }>`
          SELECT json_extract(payload_json, '$.failure.message') AS message
          FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId} AND run_id = ${run.runId} AND type = 'error'
          ORDER BY ordinal DESC, turn_item_id DESC LIMIT 1`
            : [];
        return {
          said: message && saidText ? { itemId: message.itemId, text: saidText } : null,
          doing: ended
            ? null
            : run.status === "waiting"
              ? { kind: "waiting" }
              : yield* doingNow(run.runId),
          plan:
            done < steps.length
              ? {
                  done,
                  total: steps.length,
                  // The step the Agent itself is on; the tasks it delegated speak for themselves.
                  step: subjectLine(
                    steps.find((step) => step.status === "running" && step.task === undefined)
                      ?.text,
                  ),
                }
              : null,
          failure: subjectLine(failed?.message),
        } satisfies AgentThreadNow;
      }),
    ),
  );
});
