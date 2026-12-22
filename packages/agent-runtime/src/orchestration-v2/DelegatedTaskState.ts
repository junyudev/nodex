import type {
  OrchestrationV2Run,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  OrchestratorMcpDelegateTaskResult,
} from "@nodex/runtime-contracts";
import { conversationBackgroundWork } from "@nodex/runtime-shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";

export function summarizeDelegatedTaskBackgroundWork(
  child: Pick<OrchestrationV2ThreadProjection, "thread" | "providerThreads">,
): NonNullable<OrchestrationV2Subagent["backgroundWork"]> {
  return conversationBackgroundWork(child).map((task) => {
    const name = (task.command?.trim() || task.description || task.taskId).replace(/\s+/g, " ");
    const chars = Array.from(name);
    return {
      name: chars.length > 120 ? `${chars.slice(0, 119).join("")}…` : name,
      startedAt: task.startedAt === undefined ? null : DateTime.formatIso(task.startedAt),
    };
  });
}

type TerminalTaskStatus = "completed" | "failed" | "cancelled" | "interrupted";
export type DelegatedTaskStatus = TerminalTaskStatus | "queued" | "waiting" | "running";

export function taskStatusForRun(
  run: Pick<OrchestrationV2Run, "status" | "recovery"> | undefined,
): DelegatedTaskStatus {
  switch (run?.status) {
    case "queued":
      return "queued";
    case "waiting":
      return "waiting";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
    case "rolled_back":
      return "cancelled";
    case "interrupted":
      return "interrupted";
    case "preparing":
    case "starting":
    case "running":
    case undefined:
      return "running";
  }
}

export function delegatedTaskRun(
  childProjection: Pick<OrchestrationV2ThreadProjection, "runs" | "contextTransfers">,
  task: OrchestrationV2Subagent,
): OrchestrationV2Run | undefined {
  const taskRun = childProjection.runs.find((run) => run.delegatedTaskId === task.id);
  if (taskRun !== undefined) return taskRun;
  const spawnTransfer = childProjection.contextTransfers.find(
    (transfer) =>
      transfer.type === "subagent_spawn" &&
      transfer.sourceThreadId === task.threadId &&
      transfer.targetThreadId === task.childThreadId,
  );
  if (spawnTransfer === undefined) {
    // Legacy delegated-task projections predate the durable spawn transfer.
    return childProjection.runs[0];
  }
  return spawnTransfer.targetRunId === null
    ? undefined
    : childProjection.runs.find((run) => run.id === spawnTransfer.targetRunId);
}

export function isTerminalTaskStatus(status: string): status is TerminalTaskStatus {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted"
  );
}

/**
 * A blocking wait returns when the delegating Agent has something to decide: a question, an
 * approval, a result, or a usage-limit wait that would otherwise hold it for hours.
 */
export function endsTaskWait(
  result: Pick<
    OrchestratorMcpDelegateTaskResult,
    "status" | "questions" | "pendingApproval" | "recovery"
  >,
  now: DateTime.Utc,
): boolean {
  return (
    result.questions.length > 0 ||
    result.pendingApproval !== null ||
    isTerminalTaskStatus(result.status) ||
    (result.recovery?.kind === "usage_limit" &&
      Date.parse(result.recovery.nextAttemptAt) > DateTime.toEpochMillis(now))
  );
}

/** A terminal child Run can still owe a result after restart or while its children finish. */
export function delegatedTaskExecutionState(input: {
  readonly task: Pick<OrchestrationV2Subagent, "status" | "result">;
  readonly childRun: OrchestrationV2Run | undefined;
  readonly latestRun: OrchestrationV2Run | undefined;
  readonly resultPending: boolean;
}): {
  readonly status: DelegatedTaskStatus;
  readonly workState: "working" | "recovering" | "waiting_for_children" | "result_available";
} {
  const { task, childRun, latestRun, resultPending } = input;
  const taskWorkState = !isTerminalTaskStatus(taskStatusForRun(latestRun))
    ? (latestRun ?? childRun)?.recovery !== undefined
      ? "recovering"
      : "working"
    : resultPending
      ? "waiting_for_children"
      : "result_available";
  const workState = task.result !== null ? "result_available" : taskWorkState;
  const runStatus = taskStatusForRun(latestRun ?? childRun);
  const status =
    task.result !== null
      ? taskStatusForRun(isTerminalTaskStatus(task.status) ? { status: task.status } : childRun)
      : workState === "result_available"
        ? runStatus
        : runStatus === "queued"
          ? "queued"
          : "running";
  return { status, workState };
}
