import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@nodex/runtime-shared/nodeSqliteClient";
import * as PlanLiterals from "../persistence/PlanLiterals.ts";

/** Enough for a week of a very busy store; an older Run beyond it is left out. */
export const ROOT_RUNS_BETWEEN_LIMIT = 4_000;

export interface RootRunsBetweenInput {
  readonly from: string;
  readonly to: string;
}

export interface FinishedRootRun {
  readonly rootThreadId: string;
  readonly startedAt: string;
  readonly completedAt: string;
}

/** When every chat's own Runs worked in a period, newest first. A Run still going is not here. */
export const readRootRunsBetween = Effect.fn("RootRunsBetween.read")(function* ({
  from,
  to,
}: RootRunsBetweenInput) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<FinishedRootRun>`
    SELECT run.thread_id AS rootThreadId,
      json_extract(run.payload_json, '$.startedAt') AS startedAt,
      run.completed_at AS completedAt
    FROM orchestration_v2_projection_runs AS run
    CROSS JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = run.thread_id
    WHERE run.status IN ('completed', 'failed', 'cancelled', 'interrupted')
      AND run.completed_at IS NOT NULL AND run.completed_at >= ${from}
      AND run.requested_at < ${to}
      AND json_extract(run.payload_json, '$.startedAt') IS NOT NULL
      AND thread.deleted_at IS NULL
      AND json_extract(thread.payload_json, '$.lineage.rootThreadId') = thread.thread_id
    ORDER BY run.completed_at DESC LIMIT ${PlanLiterals.limit(sql, ROOT_RUNS_BETWEEN_LIMIT)}`;
}, NodeSqliteClient.readOnly);
