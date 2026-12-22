import {
  OrchestrationV2UserInputQuestion,
  type OrchestrationV2Run,
} from "@nodex/runtime-contracts";
import type { AgentWire } from "../nodex/Interface.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { readWaiting, type WaitingAdmission } from "./RunAdmission.ts";
import {
  LIVE_RUN_PREDICATE,
  readSessionAttention,
  readTreeSessionAttention,
  runScope,
} from "./SessionAttention.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@nodex/runtime-shared/nodeSqliteClient";
import { actingRunSql } from "./ExecutionActivity.ts";
import { LIVE_SUBAGENT_TASK_PREDICATE, usageLimitWaitRunSql } from "./ProjectionRecoveryQueries.ts";
import * as PlanLiterals from "../persistence/PlanLiterals.ts";

const readScopedActivity = Effect.fnUntraced(function* (threadId: string, runId: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    hasWork: number;
    quietExpected: number;
    updatedAt: string | null;
  }>`
    WITH RECURSIVE ${runScope(sql, threadId, runId)}, work(kind, updated_at) AS (
      SELECT 'task', max(subagent.updated_at,coalesce(child.updated_at,subagent.updated_at))
      FROM scoped_runs scope
      JOIN orchestration_v2_projection_subagents subagent
        ON subagent.thread_id=scope.thread_id AND subagent.run_id=scope.run_id
      LEFT JOIN orchestration_v2_projection_threads child ON child.thread_id=subagent.child_thread_id
      WHERE ${sql.literal(LIVE_SUBAGENT_TASK_PREDICATE)}
      UNION ALL
      SELECT 'command', tool.updated_at
      FROM scoped_runs scope
      JOIN orchestration_v2_projection_turn_items tool
        ON tool.thread_id=scope.thread_id AND tool.run_id=scope.run_id
      WHERE tool.type='command_execution' AND tool.status IN ('pending','running','waiting')
    ), live(waiting, acting) AS (
      SELECT ${sql.literal(usageLimitWaitRunSql("live_run"))}, ${sql.literal(actingRunSql("live_run"))}
      FROM scoped_runs scope CROSS JOIN orchestration_v2_projection_runs AS live_run
        ON live_run.run_id=scope.run_id
      WHERE ${sql.literal(LIVE_RUN_PREDICATE)}
    )
    SELECT count(*) > 0 AS hasWork, max(updated_at) AS updatedAt,
      -- A command can outlive the Run that started it, so it counts with or without a live Run.
      (count(CASE WHEN kind='command' THEN 1 END) > 0 OR EXISTS (SELECT 1 FROM live WHERE waiting))
        AND NOT EXISTS (SELECT 1 FROM live WHERE acting) AS quietExpected
    FROM work`;
  return {
    hasWork: row?.hasWork === 1,
    quietExpected: row?.quietExpected === 1,
    progressAt: row?.updatedAt ?? null,
  };
});

export type SessionRunSummary = Pick<
  AgentWire<OrchestrationV2Run>,
  "ordinal" | "status" | "providerInstanceId" | "requestedAt" | "startedAt" | "completedAt"
> & {
  readonly runId: string;
  readonly model: string;
  /** The effort explicitly selected for this Run, before any provider mapping. */
  readonly requestedEffort: string | null;
  readonly interruptRequested: boolean;
  readonly failureMessage?: string | null;
};
export interface SessionReadDetails {
  readonly scopedActivity?: {
    readonly hasWork: boolean;
    readonly quietExpected: boolean;
    readonly progressAt: string | null;
  };
  readonly waitingAdmissions: readonly WaitingAdmission[];
  /** A later queued or canceled-before-start Run must not hide an executed round. */
  readonly latestStartedRun: { readonly runId: string; readonly startedAt: string } | null;
  readonly runCount: number;
  readonly pendingRequestCount: number;
  readonly recentRuns: readonly SessionRunSummary[];
  readonly pendingRequests: readonly {
    readonly id: string;
    readonly kind: "question" | "approval";
    readonly questions: readonly (typeof OrchestrationV2UserInputQuestion.Type)[];
  }[];
  readonly nextOrdinal: number | null;
}

/** Runs are selected by the indexed ordinal before decoding or joining any history. */
export const readSessionDetails = Effect.fn("SessionReadDetails.read")(function* (
  threadId: string,
  limit: number,
  beforeOrdinal?: number,
  runId?: string,
  scoped = false,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const recentRuns = yield* sql<SessionRunSummary>`
    SELECT run_id AS runId, ordinal, status,
      provider_instance_id AS providerInstanceId,
      COALESCE(json_extract(payload_json, '$.modelSelection.model'), '') AS model,
      (SELECT json_extract(option.value, '$.value')
        FROM json_each(runs.payload_json, '$.modelSelection.options') option
        WHERE json_extract(option.value, '$.id') IN ('reasoningEffort','effort','variant','thought_level')
          AND json_type(option.value, '$.value') = 'text' LIMIT 1) AS requestedEffort,
      requested_at AS requestedAt,
      json_extract(payload_json, '$.startedAt') AS startedAt,
      completed_at AS completedAt,
      CASE WHEN status = 'failed' THEN (SELECT json_extract(item.payload_json, '$.failure.message')
        FROM orchestration_v2_projection_turn_items item
        WHERE item.thread_id = runs.thread_id AND item.run_id = runs.run_id
          AND item.type = 'error' AND item.status = 'failed'
        ORDER BY item.ordinal DESC, item.turn_item_id DESC LIMIT 1) END AS failureMessage,
      EXISTS(SELECT 1 FROM orchestration_v2_projection_turn_items item
        WHERE item.thread_id = runs.thread_id AND item.run_id = runs.run_id
          AND item.type = 'run_interrupt_request') AS interruptRequested
    FROM orchestration_v2_projection_runs runs
    WHERE thread_id = ${threadId}
      ${runId === undefined ? sql`` : sql`AND run_id = ${runId}`}
      AND (${beforeOrdinal ?? null} IS NULL OR ordinal < ${beforeOrdinal ?? null})
    ORDER BY ordinal DESC LIMIT ${PlanLiterals.limit(sql, limit + 1)}`;
      const [latestStartedRun] = yield* sql<{ runId: string; startedAt: string }>`
        SELECT run_id AS runId, json_extract(payload_json,'$.startedAt') AS startedAt
        FROM orchestration_v2_projection_runs
        WHERE thread_id = ${threadId} AND startedAt IS NOT NULL
        ORDER BY ordinal DESC LIMIT 1`;
      const counts = yield* sql<{
        readonly runCount: number;
      }>`
    SELECT
      (SELECT COUNT(*) FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}) AS runCount`;
      const threads = yield* sql<{
        root: string;
      }>`SELECT json_extract(payload_json, '$.lineage.rootThreadId') AS root
        FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}`;
      const attention =
        threads[0]?.root === threadId
          ? yield* readTreeSessionAttention(threadId, scoped ? runId : undefined)
          : (
              (yield* readSessionAttention([threadId], scoped ? runId : undefined)).get(threadId)
                ?.requests ?? []
            ).map((request) => ({ ...request, threadId }));
      const pendingRequests = yield* Effect.forEach(attention, (request) =>
        Effect.gen(function* () {
          // Select only the question envelope, never transcript or tool-result bodies.
          const rows =
            request.kind === "question"
              ? yield* sql<{ questions: string }>`
            SELECT COALESCE(json_extract(payload_json,'$.questions'),'[]') AS questions
            FROM orchestration_v2_projection_turn_items INDEXED BY orchestration_v2_projection_turn_items_node_ordinal_idx
            WHERE thread_id=${request.threadId} AND type='user_input_request'
              AND node_id=(SELECT node_id FROM orchestration_v2_projection_runtime_requests
                WHERE thread_id=${request.threadId} AND runtime_request_id=${request.id})
              AND json_extract(payload_json,'$.requestId')=${request.id} LIMIT 1`
              : [];
          const questions = yield* Schema.decodeEffect(
            Schema.fromJsonString(Schema.Array(OrchestrationV2UserInputQuestion)),
          )(rows[0]?.questions ?? "[]");
          return { id: request.id, kind: request.kind, questions };
        }),
      );
      return {
        ...(scoped && runId ? { scopedActivity: yield* readScopedActivity(threadId, runId) } : {}),
        waitingAdmissions: yield* readWaiting(threadId),
        latestStartedRun: latestStartedRun ?? null,
        runCount: counts[0]?.runCount ?? 0,
        pendingRequestCount: pendingRequests.length,
        pendingRequests,
        recentRuns: recentRuns
          .slice(0, limit)
          .map((run) => ({ ...run, interruptRequested: Boolean(run.interruptRequested) })),
        nextOrdinal: recentRuns.length > limit ? recentRuns[limit - 1]!.ordinal : null,
      } satisfies SessionReadDetails;
    }),
  );
}, NodeSqliteClient.readOnly);
