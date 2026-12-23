import type { OrchestratorMcpDelegateTaskResult } from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { recordTaskResult } from "../../TaskResultDelivery.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import { TaskToolkit, type TaskView } from "./tools.ts";

/** Task routing uses task identity; source locators stay inside opaque history cursors. */
export const taskView = (task: OrchestratorMcpDelegateTaskResult): TaskView => ({
  taskId: task.taskId,
  status: task.status,
  workState: task.workState,
  recovery: task.recovery ?? null,
  providerInstanceId: task.providerInstanceId,
  model: task.model,
  summary: task.summary,
  latestResult:
    task.latestTerminalStatus === null
      ? null
      : { status: task.latestTerminalStatus, summary: task.latestTerminalSummary },
  hasPendingFollowUps: task.hasPendingChildRuns,
  ...(task.backgroundWork === undefined ? {} : { backgroundWork: task.backgroundWork }),
  pendingQuestions: task.pendingQuestions,
  questions: task.questions,
  pendingApproval: task.pendingApproval,
  waitTimedOut: task.waitTimedOut,
});

const service = Effect.all({
  scope: McpInvocationContext.McpInvocationContext,
  tasks: OrchestratorMcpService.OrchestratorMcpService,
});

const handlers = {
  list_agent_models: McpToolAccess.reads(() =>
    Effect.flatMap(service, ({ scope, tasks }) => tasks.capabilities(scope)),
  ),
  delegate_task: McpToolAccess.actsAsCaller((input) =>
    Effect.flatMap(service, ({ scope, tasks }) =>
      tasks.delegateTask(scope, input).pipe(Effect.tap(recordTaskResult), Effect.map(taskView)),
    ),
  ),
  // Reading a settled result acknowledges its automatic delivery, so status is a write.
  task_status: McpToolAccess.writes(({ taskId }) =>
    Effect.flatMap(service, ({ scope, tasks }) =>
      tasks.taskStatus(scope, taskId).pipe(Effect.tap(recordTaskResult), Effect.map(taskView)),
    ),
  ),
  task_wait: McpToolAccess.writes((input) =>
    Effect.flatMap(service, ({ scope, tasks }) =>
      tasks.waitTask(scope, input).pipe(Effect.tap(recordTaskResult), Effect.map(taskView)),
    ),
  ),
  task_send: McpToolAccess.writes(({ taskId, ...message }) =>
    Effect.flatMap(service, ({ scope, tasks }) =>
      Effect.gen(function* () {
        const threadId = yield* tasks.taskThread(scope, taskId);
        const sent = yield* tasks.sendToThread(
          scope,
          { threadId, ...message },
          { taskId, ...message },
        );
        // The carrying task comes from the Run that received the message, never from the addressed task.
        return {
          conversationTaskId: sent.conversationTaskId ?? taskId,
          taskId: sent.taskId ?? null,
          status: sent.status,
          delivery: sent.delivery,
        };
      }),
    ),
  ),
  task_question: McpToolAccess.writes((input) =>
    Effect.flatMap(service, ({ scope, tasks }) => tasks.taskQuestion(scope, input)),
  ),
  // Acknowledging a child's result is bookkeeping on the caller's own task, so a read stays a read.
  task_read: McpToolAccess.reads(({ taskId, ...page }) =>
    Effect.flatMap(service, ({ scope, tasks }) =>
      Effect.gen(function* () {
        const threadId =
          taskId === undefined
            ? (yield* McpInvocationContext.requireThreadScope(scope, "task_read")).thread.threadId
            : yield* tasks.taskThread(scope, taskId);
        return yield* tasks.readThread(scope, {
          threadId,
          ...(taskId === undefined ? {} : { taskId }),
          ...page,
        });
      }),
    ),
  ),
  task_cancel: McpToolAccess.writes((input) =>
    Effect.flatMap(service, ({ scope, tasks }) => tasks.cancelTask(scope, input)),
  ),
  stop_workflow: McpToolAccess.writes(({ taskId }) =>
    Effect.flatMap(service, ({ scope, tasks }) =>
      tasks.stopWorkflow(scope, taskId).pipe(Effect.as({})),
    ),
  ),
  update_steps: McpToolAccess.actsAsCaller((input) =>
    Effect.flatMap(service, ({ scope, tasks }) => tasks.updateSteps(scope, input)),
  ),
} satisfies McpToolAccess.Handlers<typeof TaskToolkit.tools>;

export const layer = McpToolAccess.toLayer(TaskToolkit, handlers);
