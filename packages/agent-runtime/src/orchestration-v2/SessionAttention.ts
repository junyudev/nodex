import { RuntimeRequestId, ThreadId } from "@nodex/runtime-contracts";
import * as DateTime from "effect/DateTime";
import type { ThreadActiveFlag } from "@nodex/codex-app-server-protocol/v2";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Shared attention policy for Session observations and execution activity. */
export const ATTENTION_KINDS = {
  approval: "approval",
  input: "input",
  question: "question",
} as const;
type AttentionKind = (typeof ATTENTION_KINDS)[keyof typeof ATTENTION_KINDS];
export const ATTENTION_KIND_SQL_LIST = Object.values(ATTENTION_KINDS)
  .map((kind) => `'${kind}'`)
  .join(", ");

const WORKING_RUN_STATUSES = "'preparing', 'starting', 'running'";
/** A waiting Run drains effects; its provider has stopped working. */
export const WORKING_RUN_PREDICATE = `status IN (${WORKING_RUN_STATUSES})`;
/** Matches the active-provider partial index; waiting Runs still own live work. */
export const LIVE_RUN_PREDICATE = `status IN (${WORKING_RUN_STATUSES}, 'waiting')`;

const USER_INPUT_REQUEST_KIND = "user_input";
export const ASYNC_QUESTION_PREDICATE = `kind = '${USER_INPUT_REQUEST_KIND}' AND CASE WHEN json_valid(payload_json)
      THEN json_extract(payload_json, '$.responseCapability.type') = 'message' ELSE 0 END`;
export const REQUEST_ATTENTION_KIND_SQL = `CASE WHEN kind <> '${USER_INPUT_REQUEST_KIND}' THEN '${ATTENTION_KINDS.approval}'
      WHEN ${ASYNC_QUESTION_PREDICATE} THEN '${ATTENTION_KINDS.question}' ELSE '${ATTENTION_KINDS.input}' END`;
/** Request status and response capability own answerability, independently of the Run. */
export const PENDING_ATTENTION_REQUEST_PREDICATE = `status = 'pending' AND kind NOT IN ('dynamic_tool_call', 'auth_refresh')
  AND CASE WHEN json_valid(payload_json)
    THEN json_extract(payload_json, '$.responseCapability.type') IN ('live', 'runtime', 'message') ELSE 0 END`;

/** Async questions await the person only after their own Thread stops working. */
export const AWAITS_PERSON_PREDICATE = `facts.kind <> '${ATTENTION_KINDS.question}' OR NOT EXISTS (
      SELECT 1 FROM orchestration_v2_projection_runs AS working
      INDEXED BY orchestration_v2_projection_runs_thread_status_idx
      WHERE working.thread_id = facts.thread_id AND ${WORKING_RUN_PREDICATE})`;

/** FROM/WHERE fact fragment; callers select their columns and append scope filters on secret. */
export const SECRET_CARD_ATTENTION_FACT_FROM_SQL = `FROM orchestration_v2_projection_turn_items AS secret
      INDEXED BY orchestration_v2_projection_turn_items_pending_secret_idx
    WHERE secret.type = 'secret_request' AND secret.status = 'waiting'
      AND json_extract(secret.payload_json, '$.nodeId') IS NOT NULL
      AND EXISTS (SELECT 1 FROM orchestration_v2_projection_runs AS live
        WHERE live.run_id = secret.run_id AND ${LIVE_RUN_PREDICATE})`;

const attentionFlags = {
  [ATTENTION_KINDS.approval]: "waitingOnApproval",
  [ATTENTION_KINDS.input]: "waitingOnUserInput",
  [ATTENTION_KINDS.question]: "waitingOnUserInput",
} satisfies Record<AttentionKind, ThreadActiveFlag>;

interface AttentionFact {
  readonly kind: AttentionKind;
  readonly awaitsPerson: boolean;
}

/** SQL classifies eligibility once; observations expose only the native attention vocabulary. */
export function sessionAttentionFlags(
  facts: readonly AttentionFact[],
): readonly ThreadActiveFlag[] {
  const flags = new Set<ThreadActiveFlag>();
  for (const fact of facts) {
    if (!fact.awaitsPerson) continue;
    flags.add(attentionFlags[fact.kind]);
  }
  return [...flags].sort();
}

/** Compact attention facts for Thread observations, optionally restricted to one exact Run. */
export const readSessionAttention = Effect.fn("SessionAttention.read")(function* (
  threadIds: readonly string[],
  runId?: string,
) {
  const attention = new Map<
    string,
    {
      readonly activeFlags: readonly ThreadActiveFlag[];
      readonly requestIds: readonly string[];
      readonly requests: readonly { readonly id: string; readonly kind: "question" | "approval" }[];
    }
  >();
  if (threadIds.length === 0) return attention;
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly thread_id: string;
    readonly id: string;
    readonly kind: AttentionKind;
    readonly awaits_person: number;
  }>`
    WITH facts(thread_id, id, kind) AS (
      SELECT request.thread_id, request.runtime_request_id, ${sql.literal(REQUEST_ATTENTION_KIND_SQL)}
      FROM orchestration_v2_projection_runtime_requests request
      WHERE request.thread_id IN ${sql.in(threadIds)} AND ${sql.literal(PENDING_ATTENTION_REQUEST_PREDICATE)}
        ${
          runId === undefined
            ? sql``
            : sql`AND EXISTS (
          SELECT 1 FROM orchestration_v2_projection_nodes node
          WHERE node.node_id = request.node_id AND node.run_id = ${runId})`
        }
      UNION ALL
      SELECT secret.thread_id, secret.turn_item_id, ${sql.literal(`'${ATTENTION_KINDS.input}'`)}
      ${sql.literal(SECRET_CARD_ATTENTION_FACT_FROM_SQL)}
        AND secret.thread_id IN ${sql.in(threadIds)}
        ${runId === undefined ? sql`` : sql`AND secret.run_id = ${runId}`}
    ) SELECT facts.*, (${sql.literal(AWAITS_PERSON_PREDICATE)}) AS awaits_person
    FROM facts ORDER BY thread_id, id, kind`;
  const byThread = Arr.groupBy(rows, (row) => row.thread_id);
  for (const [threadId, facts] of Object.entries(byThread)) {
    attention.set(threadId, {
      activeFlags: sessionAttentionFlags(
        facts.map((fact) => ({ kind: fact.kind, awaitsPerson: fact.awaits_person !== 0 })),
      ),
      requestIds: facts.map((fact) => fact.id),
      requests: facts.map((fact) => ({
        id: fact.id,
        kind:
          fact.kind === ATTENTION_KINDS.approval ? ("approval" as const) : ("question" as const),
      })),
    });
  }
  return attention;
});

/** Own approvals and live input always wait; asynchronous questions wait between working Runs. */
export const OWN_ATTENTION_PREDICATE = `facts.thread_id = json_extract(thread.payload_json, '$.lineage.rootThreadId')
      AND (${AWAITS_PERSON_PREDICATE})`;

const DELEGATED_THREAD = `json_extract(thread.payload_json, '$.lineage.relationshipToParent') = 'subagent'
      AND json_extract(thread.payload_json, '$.creationSource') IS NOT 'provider'`;

/** Child approvals and questions handed to the person share one tree attention policy. */
export const CHILD_ATTENTION_PREDICATE = `${DELEGATED_THREAD}
      AND ((facts.kind = '${ATTENTION_KINDS.approval}'
      AND EXISTS (SELECT 1 FROM orchestration_v2_projection_runs AS live
        INDEXED BY orchestration_v2_projection_runs_thread_status_idx
        WHERE live.thread_id = facts.thread_id AND ${LIVE_RUN_PREDICATE}))
      OR (facts.kind IN ('${ATTENTION_KINDS.input}', '${ATTENTION_KINDS.question}')
        AND EXISTS (SELECT 1 FROM orchestration_v2_projection_runtime_requests AS handed
          WHERE handed.thread_id = facts.thread_id AND handed.runtime_request_id = facts.request_id
            AND json_type(handed.payload_json, '$.questionHandoff') = 'object')))`;

/** An ordinary message reaches this chat's questions even during a working Run.
 * Side chats share attention with their source, but never share responses. */
export const readQuestionsBeforeMessage = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  createdAt: DateTime.Utc,
) =>
  sql<{ thread_id: string; runtime_request_id: string }>`
    WITH questions AS (
      SELECT thread_id, runtime_request_id, json_type(payload_json, '$.questionHandoff') = 'object' AS handed
      FROM orchestration_v2_projection_runtime_requests
      WHERE status = 'pending' AND ${sql.literal(ASYNC_QUESTION_PREDICATE)}
        AND created_at < ${DateTime.formatIso(createdAt)}
    )
    SELECT questions.thread_id, questions.runtime_request_id
    FROM questions JOIN orchestration_v2_projection_threads thread ON thread.thread_id = questions.thread_id
    WHERE thread.deleted_at IS NULL AND (
      (thread.thread_id = ${threadId} AND json_extract(thread.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent')
      OR (questions.handed AND ${sql.literal(DELEGATED_THREAD)}
        AND (thread.thread_id = ${threadId} OR (
          json_extract(thread.payload_json, '$.lineage.rootThreadId') = ${threadId}
          AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_threads root
            WHERE root.thread_id = ${threadId} AND json_type(root.payload_json, '$.sideChat') = 'object')
        )))
    )`.pipe(
    Effect.map((rows) =>
      rows.map((row) => ({
        threadId: ThreadId.make(row.thread_id),
        requestId: RuntimeRequestId.make(row.runtime_request_id),
      })),
    ),
  );

/**
 * A side chat has its own execution root but no catalog row. Its user attention also reaches
 * the source's root; source lookups follow only exact Thread identities, never retained history.
 */
export const SIDE_CHAT_SOURCE_ROOT = `SELECT json_extract(source.payload_json, '$.lineage.rootThreadId')
      FROM orchestration_v2_projection_threads AS source
      WHERE source.thread_id = json_extract(owner.payload_json, '$.sideChat.sourceThreadId')
        AND source.deleted_at IS NULL`;

/** One Run and the Runs of tasks it actually delegated, including nested tasks. */
export const runScope = (sql: SqlClient.SqlClient, threadId: string, runId: string) => sql`
  scoped_runs(thread_id, run_id) AS (
    VALUES (${threadId}, ${runId})
    UNION
    SELECT child.thread_id, child.run_id
    FROM scoped_runs parent
    JOIN orchestration_v2_projection_subagents task
      ON task.thread_id = parent.thread_id AND task.run_id = parent.run_id
    JOIN orchestration_v2_projection_runs child ON child.thread_id = task.child_thread_id
      AND json_extract(child.payload_json, '$.delegatedTaskId') = task.subagent_id
  )`;

/** Root Session details use exactly the activity tree policy, starting only from live requests. */
export const readTreeSessionAttention = Effect.fn("SessionAttention.readTree")(function* (
  threadId: string,
  runId?: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const ownsAttention =
    runId === undefined
      ? sql.literal(OWN_ATTENTION_PREDICATE)
      : sql`
    facts.thread_id = ${threadId} AND (facts.kind <> 'question' OR NOT EXISTS (
      SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}
        AND run_id = ${runId} AND ${sql.literal(WORKING_RUN_PREDICATE)}))`;
  return yield* sql<{
    readonly id: string;
    readonly threadId: string;
    readonly kind: "question" | "approval";
  }>`
    WITH RECURSIVE ${runId === undefined ? sql`` : sql`${runScope(sql, threadId, runId)},`}
    facts(thread_id, request_id, kind) AS MATERIALIZED (
      SELECT thread_id, runtime_request_id, ${sql.literal(REQUEST_ATTENTION_KIND_SQL)}
      FROM orchestration_v2_projection_runtime_requests request
      WHERE ${sql.literal(PENDING_ATTENTION_REQUEST_PREDICATE)}
        ${
          runId === undefined
            ? sql``
            : sql`AND EXISTS (
          SELECT 1 FROM orchestration_v2_projection_nodes node
          JOIN scoped_runs scope ON scope.thread_id=node.thread_id AND scope.run_id=node.run_id
          WHERE node.node_id=request.node_id AND node.thread_id=request.thread_id
        )`
        }
      UNION ALL
      SELECT secret.thread_id, secret.turn_item_id, 'input'
      ${sql.literal(SECRET_CARD_ATTENTION_FACT_FROM_SQL)}
        ${
          runId === undefined
            ? sql``
            : sql`AND EXISTS (
          SELECT 1 FROM scoped_runs scope WHERE scope.thread_id=secret.thread_id AND scope.run_id=secret.run_id
        )`
        }
    ), rooted(root_thread_id, thread_id, request_id, kind) AS (
      SELECT json_extract(thread.payload_json, '$.lineage.rootThreadId'), facts.thread_id, facts.request_id, facts.kind
      FROM facts CROSS JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = facts.thread_id
      WHERE thread.deleted_at IS NULL AND ((${ownsAttention}) OR (${sql.literal(CHILD_ATTENTION_PREDICATE)}))
      UNION
      SELECT (${sql.literal(SIDE_CHAT_SOURCE_ROOT)}), rooted.thread_id, rooted.request_id, rooted.kind
      FROM rooted CROSS JOIN orchestration_v2_projection_threads AS owner ON owner.thread_id = rooted.root_thread_id
      WHERE ${runId === undefined ? sql`json_extract(owner.payload_json, '$.sideChat.sourceThreadId') IS NOT NULL` : sql`0`}
    ) SELECT request_id AS id, thread_id AS threadId,
      CASE WHEN kind = 'approval' THEN 'approval' ELSE 'question' END AS kind
    FROM rooted WHERE root_thread_id = ${threadId} ORDER BY thread_id, request_id, kind`;
});
