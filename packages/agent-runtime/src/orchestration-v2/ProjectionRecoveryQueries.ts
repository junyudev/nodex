import type * as SqlClient from "effect/sql/SqlClient";

import type { ProjectionRecoveryKind } from "./ProjectionStore.ts";

/**
 * Exact partial-index predicates (migration 076). Queries repeat them verbatim so SQLite reads
 * only matching index entries instead of decoding or JSON-parsing every historical row.
 */
export const CONTEXT_RECOVERY_RUN_PREDICATE = `status = 'completed' AND CASE WHEN json_valid(payload_json)
      THEN json_extract(payload_json, '$.contextRecovery.phase') = 'compact' ELSE 0 END`;
export const OPEN_DELIVERY_RUN_PREDICATE = `CASE WHEN json_valid(payload_json)
      THEN json_type(payload_json, '$.delegatedCompletion.delivery') = 'object' ELSE 0 END`;
const UNRESOLVED_CHILD_TASK_PREDICATE = `origin = 'app_owned' AND child_thread_id IS NOT NULL
      AND CASE WHEN json_valid(payload_json)
        THEN json_extract(payload_json, '$.result') IS NULL ELSE 0 END`;
export const HELD_QUEUED_RUN_PREDICATE =
  "status = 'queued' AND COALESCE(json_extract(payload_json, '$.queueHeld'), 0) = 1";

export const HELD_SUBAGENT_TASK_PREDICATE = `subagent.status = 'pending' AND subagent.origin = 'app_owned' AND EXISTS (
    SELECT 1 FROM orchestration_v2_projection_runs AS held
      INDEXED BY orchestration_v2_projection_runs_thread_status_idx
    WHERE held.thread_id = subagent.child_thread_id
      AND json_extract(held.payload_json, '$.delegatedTaskId') = subagent.subagent_id
      AND (${HELD_QUEUED_RUN_PREDICATE})
  )`;

export const LIVE_SUBAGENT_TASK_PREDICATE = `subagent.status IN ('pending', 'running', 'waiting')
  AND NOT (${HELD_SUBAGENT_TASK_PREDICATE})`;

/**
 * A reply waiting out a usage limit: its attempt failed and its durable timer owns what happens
 * next. A continued attempt keeps the recovery streak, so the failed attempt is what tells them apart.
 */
export const usageLimitWaitRunSql = (
  run: string,
) => `json_extract(${run}.payload_json, '$.recovery.kind') = 'usage_limit'
      AND EXISTS (SELECT 1 FROM orchestration_v2_projection_run_attempts AS waited_attempt
        WHERE waited_attempt.attempt_id = json_extract(${run}.payload_json, '$.activeAttemptId')
          AND waited_attempt.status = 'failed')`;

export const LIVE_PROVIDER_THREAD_PREDICATE = `status = 'active' OR CASE WHEN json_valid(payload_json)
      THEN json_array_length(payload_json, '$.pendingBackgroundTasks') > 0 ELSE 0 END`;

/** Lightweight live-Run metadata; the partial predicate keeps history out of the read. */
export const liveRunLivenessCandidates = (sql: SqlClient.SqlClient) => sql<{
  readonly thread_id: string;
  readonly run_id: string;
  readonly active_attempt_id: string;
  readonly attempt_started_at: string | null;
  readonly provider_turn_id: string | null;
}>`
  SELECT run.thread_id, run.run_id, attempt.attempt_id AS active_attempt_id,
    json_extract(attempt.payload_json, '$.startedAt') AS attempt_started_at,
    COALESCE((
      SELECT turn.provider_turn_id FROM orchestration_v2_projection_provider_turns AS turn
      WHERE turn.thread_id = run.thread_id AND turn.run_attempt_id = attempt.attempt_id
      ORDER BY turn.ordinal DESC LIMIT 1
    ), attempt.provider_turn_id) AS provider_turn_id
  FROM orchestration_v2_projection_runs AS run
  JOIN orchestration_v2_projection_run_attempts AS attempt
    ON attempt.attempt_id = json_extract(run.payload_json, '$.activeAttemptId')
  JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = run.thread_id
  WHERE run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
    AND run.status = 'running' AND thread.deleted_at IS NULL
    AND NOT (COALESCE(json_type(run.payload_json, '$.recovery') = 'object', 0) AND attempt.status = 'failed'
      AND EXISTS (SELECT 1 FROM orchestration_v2_effect_outbox AS recovery
        WHERE recovery.effect_id = 'effect:run.recover:' || run.run_id || ':' || (attempt.attempt_ordinal + 1)
          AND recovery.thread_id = run.thread_id AND recovery.effect_type = 'run.recover'
          AND recovery.status IN ('pending', 'running')))

`;

/** Start from the live-turn index, then inspect only those turns' owners. */
export const orphanedRunningProviderTurnThreadIds = (sql: SqlClient.SqlClient) => sql<{
  readonly thread_id: string;
}>`
  WITH live_turns AS MATERIALIZED (
    SELECT thread_id, run_attempt_id, status FROM orchestration_v2_projection_provider_turns
    WHERE status IN ('pending','running')
  )
  SELECT DISTINCT live_turns.thread_id FROM live_turns
  JOIN orchestration_v2_projection_run_attempts AS attempt
    ON attempt.attempt_id = live_turns.run_attempt_id
  JOIN orchestration_v2_projection_runs AS run ON run.run_id = attempt.run_id
  JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = live_turns.thread_id
  WHERE live_turns.status = 'running' AND thread.deleted_at IS NULL
    AND (run.status IN ('completed', 'failed', 'interrupted', 'cancelled', 'rolled_back')
      OR json_extract(run.payload_json, '$.activeAttemptId') IS NOT live_turns.run_attempt_id)
`;

/**
 * Candidate Thread ids for one startup recovery pass. Every branch starts from a live-state
 * index, so startup cost follows unfinished work rather than the size of retained history.
 */
export const recoveryCandidateThreadIds = (
  sql: SqlClient.SqlClient,
  kind: ProjectionRecoveryKind,
) => {
  switch (kind) {
    case "queued-runs":
      return sql`
          SELECT thread_id FROM orchestration_v2_projection_runs
          WHERE status = 'queued'
            AND NOT EXISTS (
              SELECT 1 FROM orchestration_v2_projection_runs AS active
              WHERE active.thread_id = orchestration_v2_projection_runs.thread_id
                AND active.status IN ('preparing', 'starting', 'running', 'waiting')
            )
        `;
    case "context-recoveries":
      return sql`SELECT thread_id FROM orchestration_v2_projection_runs WHERE ${sql.literal(CONTEXT_RECOVERY_RUN_PREDICATE)}`;
    case "delegated-questions":
      return sql`SELECT thread_id FROM orchestration_v2_projection_runtime_requests
        WHERE kind = 'user_input' AND status = 'pending'
        UNION SELECT thread_id FROM orchestration_v2_projection_runs
        WHERE status IN ('queued','preparing','starting','running','waiting')
          AND json_array_length(payload_json, '$.taskQuestionWaits') > 0`;
    case "delegated-usage-waits":
      return sql`SELECT run.thread_id FROM orchestration_v2_projection_runs AS run
        WHERE run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
          AND run.status = 'running'
          AND json_extract(run.payload_json, '$.delegatedTaskId') IS NOT NULL
          AND ${sql.literal(usageLimitWaitRunSql("run"))}`;
    case "delegated-completions":
      return sql`
          SELECT thread_id FROM orchestration_v2_projection_runs
          WHERE ${sql.literal(OPEN_DELIVERY_RUN_PREDICATE)}
        `;
    case "subagent-results":
      // Results are written with their transfer, so every child awaiting one has an
      // app-owned task without a result; historical delivered tasks never qualify.
      return sql`
          WITH unresolved AS MATERIALIZED (
            SELECT DISTINCT child_thread_id AS thread_id
            FROM orchestration_v2_projection_subagents
            WHERE ${sql.literal(UNRESOLVED_CHILD_TASK_PREDICATE)}
          )
          SELECT child.thread_id FROM unresolved
          INNER JOIN orchestration_v2_projection_threads AS child
            ON child.thread_id = unresolved.thread_id
          WHERE CASE WHEN json_valid(child.payload_json) THEN
            json_extract(child.payload_json, '$.lineage.relationshipToParent') = 'subagent'
            AND json_extract(child.payload_json, '$.lineage.parentThreadId') IS NOT NULL
            AND json_extract(child.payload_json, '$.forkedFrom.type') = 'node'
            AND (EXISTS (
              SELECT 1 FROM orchestration_v2_projection_subagents AS task
              JOIN orchestration_v2_projection_runs AS requested
                INDEXED BY orchestration_v2_projection_runs_delegated_task_idx
                ON requested.thread_id = child.thread_id
                AND json_extract(requested.payload_json, '$.delegatedTaskId') = task.subagent_id
              WHERE task.child_thread_id = child.thread_id
                AND task.origin = 'app_owned'
                AND json_extract(task.payload_json, '$.result') IS NULL
                AND requested.status IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
            ) OR (
              -- Imported delegated roots can identify their first Run by lineage alone.
              EXISTS (
                SELECT 1 FROM orchestration_v2_projection_subagents AS task
                WHERE task.subagent_id = json_extract(child.payload_json, '$.forkedFrom.nodeId')
                  AND task.child_thread_id = child.thread_id AND task.origin = 'app_owned'
                  AND json_extract(task.payload_json, '$.result') IS NULL
              )
              AND (
                SELECT status FROM orchestration_v2_projection_runs
                WHERE thread_id = child.thread_id
                  AND ordinal = 1 AND json_extract(payload_json, '$.delegatedTaskId') IS NULL
              ) IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
            ))
            ELSE 0 END
        `;
    case "runtime":
      return sql`
          WITH pending_provider_threads AS MATERIALIZED (
            SELECT provider_thread_id, thread_id, owner_node_id
            FROM orchestration_v2_projection_provider_threads
            WHERE ${sql.literal(LIVE_PROVIDER_THREAD_PREDICATE)}
          ), orphaned_turn_threads AS MATERIALIZED (
            ${orphanedRunningProviderTurnThreadIds(sql)}
          )
          SELECT thread_id FROM orchestration_v2_projection_runs
          WHERE status IN ('preparing', 'starting', 'running', 'waiting')
          UNION
          SELECT thread_id FROM orphaned_turn_threads
          UNION
          -- A held queue already went through recovery; rereading it on
          -- every boot costs a projection read per held thread.
          SELECT thread_id FROM orchestration_v2_projection_runs
          WHERE status = 'queued'
            AND CASE WHEN json_valid(payload_json)
              THEN json_extract(payload_json, '$.queueHeld') IS NOT 1
              ELSE 1 END
          UNION
          SELECT thread_id FROM orchestration_v2_projection_runtime_requests
          WHERE status = 'pending'
          UNION
          SELECT bindings.thread_id
          FROM orchestration_v2_projection_provider_sessions AS sessions
          CROSS JOIN orchestration_v2_projection_provider_session_bindings AS bindings
            ON bindings.provider_session_id = sessions.provider_session_id
          WHERE sessions.status NOT IN ('stopped', 'error')
          UNION
          SELECT thread_id FROM pending_provider_threads
          UNION
          SELECT nodes.thread_id FROM pending_provider_threads
          CROSS JOIN orchestration_v2_projection_nodes AS nodes
            ON nodes.node_id = pending_provider_threads.owner_node_id
          UNION
          SELECT subagents.thread_id FROM pending_provider_threads
          CROSS JOIN orchestration_v2_projection_subagents AS subagents
            ON subagents.provider_thread_id = pending_provider_threads.provider_thread_id
          UNION
          SELECT node.thread_id FROM orchestration_v2_projection_nodes AS node
          WHERE node.status IN ('pending', 'running', 'waiting')
            AND node.run_id IS NULL
            AND node.kind = 'root_turn'
            AND EXISTS (
              SELECT 1 FROM orchestration_v2_projection_subagents AS subagents
              WHERE subagents.child_thread_id = node.thread_id
            )
          UNION
          -- No native subagent outlives the provider process that ran it.
          SELECT thread_id FROM orchestration_v2_projection_subagents
          WHERE origin = 'provider_native'
            AND status IN ('pending', 'running', 'waiting')
          UNION
          SELECT item.thread_id FROM orchestration_v2_projection_turn_items AS item
          WHERE NOT EXISTS (
              SELECT 1 FROM orchestration_v2_projection_runs AS run
              WHERE run.run_id = item.run_id AND run.status = 'rolled_back'
            )
            AND type IN ('command_execution', 'dynamic_tool', 'subagent')
            AND status IN ('pending', 'running', 'waiting')
          UNION
          SELECT thread_id FROM orchestration_v2_effect_outbox
          WHERE status IN ('pending', 'running')
        `;
  }
};
