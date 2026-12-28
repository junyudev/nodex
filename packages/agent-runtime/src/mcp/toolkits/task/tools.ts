import {
  NodeId,
  NonNegativeInt,
  OrchestrationV2DelegatedTaskBackgroundWork,
  OrchestrationV2RunStatus,
  OrchestrationV2UserInputQuestion,
  OrchestrationV2DispatchCommandResult,
  OrchestratorMcpCapabilitiesResult,
  OrchestratorMcpTaskRecovery,
  OrchestratorMcpDelegatedTaskStatus,
  OrchestratorMcpDelegateTaskInput,
  OrchestratorMcpIdempotencyKey,
  OrchestratorMcpFailure,
  OrchestratorMcpPendingTaskApproval,
  OrchestratorMcpPendingTaskQuestion,
  OrchestratorMcpDeliveredTaskQuestion,
  OrchestratorMcpTerminalDelegatedTaskStatus,
  PositiveInt,
  ProviderInstanceId,
  ProviderInteractionMode,
  ProviderUserInputAnswers,
  RunId,
  RuntimeRequestId,
  TrimmedNonEmptyString,
} from "@nodex/runtime-contracts";
import { ANTHROPIC_ALWAYS_LOAD } from "@nodex/runtime-shared/nodexAppMcp";
import type { AgentTurnItem } from "../../../nodex/Interface.ts";
import type { HistoryItem } from "../../../nodex/history-contracts.ts";
import { Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { RequiredToolCapability } from "../../McpToolExposure.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";

/**
 * Agent-facing task contracts. A delegated child is addressed only by its
 * taskId; opaque cursors retain source locators and canonical activity retains diagnostic data. Product Sessions
 * belong to the host's Session tools.
 */
const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  OrchestratorMcpService.OrchestratorMcpService,
];

const TaskIdentity = NodeId.annotate({ description: "taskId returned by delegate_task." });

const TaskResult = Schema.Struct({
  status: OrchestratorMcpTerminalDelegatedTaskStatus,
  summary: Schema.NullOr(Schema.String),
});

export const TaskView = Schema.Struct({
  taskId: NodeId,
  status: OrchestratorMcpDelegatedTaskStatus,
  workState: Schema.Literals([
    "working",
    "recovering",
    "waiting_for_children",
    "result_available",
  ]).annotate({
    description:
      "result_available only when the task and every task it delegated have settled; a finished turn with live nested work is waiting_for_children. recovering means Nodex is automatically continuing the task after a transient provider failure: keep waiting, do not send it a message to resume it.",
  }),
  recovery: Schema.optional(Schema.NullOr(OrchestratorMcpTaskRecovery)).annotate({
    description:
      "While recovering: the cause kind, attempt, attempt limit (null when it keeps retrying until the connection returns), next attempt time and the failure message.",
  }),
  providerInstanceId: ProviderInstanceId,
  model: Schema.NullOr(Schema.String),
  summary: Schema.NullOr(Schema.String).annotate({
    description: "The task's final result, including provider errors on failure.",
  }),
  latestResult: Schema.NullOr(TaskResult).annotate({
    description: "The newest settled turn in the task's conversation, including follow-ups.",
  }),
  hasPendingFollowUps: Schema.Boolean.annotate({
    description: "Follow-up turns are queued or running in the task's conversation.",
  }),
  backgroundWork: Schema.optional(OrchestrationV2DelegatedTaskBackgroundWork),
  pendingQuestions: Schema.Array(OrchestratorMcpPendingTaskQuestion),
  questions: Schema.Array(OrchestratorMcpDeliveredTaskQuestion),
  pendingApproval: OrchestratorMcpPendingTaskApproval,
  waitTimedOut: Schema.Boolean.annotate({
    description:
      "True only on the call whose wait budget elapsed. The task keeps running; read it later.",
  }),
});
export type TaskView = typeof TaskView.Type;

const TaskWaitInput = Schema.Struct({
  taskId: TaskIdentity,
  timeoutMs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 * 60 * 1_000 })),
  ).annotate({ description: "Wait budget; default 10 minutes. It never cancels the task." }),
});

export const TaskQuestionInput = Schema.Struct({
  action: Schema.Literals(["list", "read", "respond", "dismiss"]),
  taskId: TaskIdentity,
  requestId: Schema.optional(RuntimeRequestId).annotate({
    description: "Required for read, respond and dismiss.",
  }),
  answers: Schema.optional(ProviderUserInputAnswers).annotate({
    description: "Required for respond; maps question ids to answers.",
  }),
});
export type TaskQuestionInput = typeof TaskQuestionInput.Type;
export const TaskQuestionResult = Schema.Union([
  Schema.Struct({ requestIds: Schema.Array(RuntimeRequestId) }),
  Schema.Struct({
    requestId: RuntimeRequestId,
    questions: Schema.Array(OrchestrationV2UserInputQuestion),
  }),
  Schema.Struct({
    ...OrchestrationV2DispatchCommandResult.fields,
    followUp: Schema.NullOr(Schema.Struct({ taskId: NodeId, message: Schema.String })),
  }),
]);
export type TaskQuestionResult = typeof TaskQuestionResult.Type;

const TaskCancelInput = Schema.Struct({
  taskId: TaskIdentity,
  reason: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000))),
  idempotencyKey: Schema.optional(OrchestratorMcpIdempotencyKey),
});
export const TaskCancelResult = Schema.Struct({
  taskId: NodeId,
  status: Schema.Literals([
    "cancel_requested",
    "completed",
    "failed",
    "cancelled",
    "interrupted",
  ]).annotate({
    description:
      "Status of the addressed task after Stop was requested for its conversation. A settled task keeps its original status and result.",
  }),
});

const TaskSendInput = Schema.Struct({
  taskId: TaskIdentity,
  message: TrimmedNonEmptyString.check(Schema.isMaxLength(120_000)),
  mode: Schema.optional(Schema.Literals(["auto", "queue", "steer", "restart"])).annotate({
    description:
      "auto starts an idle task conversation, steers a steerable turn, or queues otherwise. queue adds a separate turn, steer updates the running turn, restart interrupts and restarts it.",
  }),
  idempotencyKey: Schema.optional(OrchestratorMcpIdempotencyKey),
});
export const TaskSendResult = Schema.Struct({
  conversationTaskId: NodeId.annotate({
    description:
      "The delegated task that names the whole child conversation. It stays valid for task_status, task_wait, task_send and task_cancel, and reports the conversation's latest result.",
  }),
  taskId: Schema.NullOr(NodeId).annotate({
    description:
      "The task carrying this message's result. A follow-up that starts a turn has its own task. A Steer uses the receiving turn's task, or null if that turn has no task. While a Steer is queued, this is the intended target's task.",
  }),
  status: OrchestrationV2RunStatus,
  delivery: Schema.Literals(["started", "queued", "steered", "restarted"]),
});
export type TaskSendResult = typeof TaskSendResult.Type;

// Providers may hide advertised bounds; clamp large positive reads while preserving invalid zero.
const readLimit = (maximum: number) =>
  PositiveInt.pipe(
    Schema.decodeTo(
      PositiveInt.check(Schema.isLessThanOrEqualTo(maximum)),
      SchemaTransformation.transform({
        decode: (value) => Math.min(value, maximum),
        encode: (value) => value,
      }),
    ),
  );
const TaskReadInput = Schema.Struct({
  taskId: Schema.optional(TaskIdentity).annotate({
    description: "Omit to read your own conversation.",
  }),
  cursor: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096))),
  itemId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
  textOffset: Schema.optional(NonNegativeInt),
  view: Schema.optional(Schema.Literals(["messages", "activity"])),
  order: Schema.optional(Schema.Literals(["newest_first", "oldest_first"])),
  limit: Schema.optional(readLimit(100)),
  maxCharsPerItem: Schema.optional(readLimit(50_000)),
});
export type TaskReadInput = typeof TaskReadInput.Type;
const ContentPosition = {
  offset: NonNegativeInt,
  totalChars: NonNegativeInt,
  nextCursor: Schema.NullOr(Schema.String),
};
export const TaskConversationItem = Schema.Struct({
  id: Schema.String,
  runId: Schema.NullOr(Schema.String),
  type: Schema.String,
  status: Schema.NullOr(Schema.String),
  visibility: Schema.optional(Schema.Literals(["local", "inherited", "synthetic"])),
  title: Schema.optional(Schema.NullOr(Schema.String)),
  updatedAt: Schema.optional(Schema.String),
  messageId: Schema.optional(Schema.NullOr(Schema.String)),
  createdBy: Schema.optional(Schema.NullOr(Schema.String)),
  creationSource: Schema.optional(Schema.NullOr(Schema.String)),
  content: Schema.Union([
    Schema.Struct({ ...ContentPosition, format: Schema.Literal("text"), text: Schema.String }),
    Schema.Struct({
      ...ContentPosition,
      format: Schema.Literal("json_fragment"),
      text: Schema.String,
    }),
    Schema.Struct({
      ...ContentPosition,
      format: Schema.Literal("json"),
      value: Schema.Struct({
        source: Schema.Literal("runtime"),
        item: Schema.Record(Schema.String, Schema.Unknown),
      }),
    }),
  ]),
});
export const TaskReadResult = Schema.Struct({
  conversation: Schema.Struct({
    taskId: Schema.NullOr(NodeId),
    title: Schema.String,
    status: Schema.Union([Schema.Literal("idle"), OrchestrationV2RunStatus]),
    providerInstanceId: ProviderInstanceId,
    model: Schema.String,
    interactionMode: ProviderInteractionMode,
    activeRunId: Schema.NullOr(RunId),
    latestRunId: Schema.NullOr(RunId),
    runCount: NonNegativeInt,
    itemCount: NonNegativeInt,
    pendingRequestCount: NonNegativeInt,
  }),
  items: Schema.Array(TaskConversationItem),
  page: Schema.Struct({
    order: Schema.Literals(["newest_first", "oldest_first"]),
    view: Schema.Literals(["messages", "activity"]),
    limit: PositiveInt,
    hasMore: Schema.Boolean,
    nextCursor: Schema.NullOr(Schema.String),
    tailCursor: Schema.NullOr(Schema.String),
  }),
});
/** Canonical item validation stays with the owner; the public schema does not duplicate its provider union. */
export type TaskReadResult = Omit<typeof TaskReadResult.Type, "items"> & {
  readonly items: readonly Omit<
    HistoryItem<{
      readonly source: "runtime";
      readonly item: AgentTurnItem;
    }>,
    "sourceThreadId" | "senderThreadId"
  >[];
};

const StopWorkflowInput = Schema.Struct({
  taskId: NodeId.annotate({
    description: "taskId of the running workflow item in your own conversation.",
  }),
});

const ListAgentModelsTool = Tool.make("list_agent_models", {
  description:
    "List provider instances and models that delegate_task can run, from the same live catalog as the composer, with each model's selectable options.",
  success: OrchestratorMcpCapabilitiesResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "List Agent models")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const DelegateTaskTool = Tool.make("delegate_task", {
  description:
    "Start a child task from a self-contained prompt, on any model from list_agent_models; provider, model and modes inherit unless set. Prefer mode async and continue or end your turn: results and questions wake you. mode wait returns on a result, a question, an approval or timeoutMs, without cancelling the child.",
  parameters: OrchestratorMcpDelegateTaskInput,
  success: TaskView,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Strict, true)
  .annotate(Tool.Title, "Delegate a task")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const TaskStatusTool = Tool.make("task_status", {
  description:
    "Read a delegated task's status and result. Completion wakes include results when they fit; read here when the wake says to. Reading a settled result acknowledges it.",
  parameters: Schema.Struct({ taskId: TaskIdentity }),
  success: TaskView,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Get task status")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const TaskWaitTool = Tool.make("task_wait", {
  description:
    "Wait for a task's result, approval or question, or timeoutMs; the task keeps running. Use only when this turn needs the result; otherwise end your turn and let completion wake you. Answer or dismiss returned questions.",
  parameters: TaskWaitInput,
  success: TaskView,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Wait for a task")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const TaskSendTool = Tool.make("task_send", {
  description:
    "Send a follow-up to a delegated task's conversation; its taskId keeps working for reads, follow-ups and cancellation. A follow-up that starts a turn gets its own taskId, whose completion wakes you; a steer joins the running turn. For an independent round, call delegate_task with the full context.",
  parameters: TaskSendInput,
  success: TaskSendResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Strict, true)
  .annotate(Tool.Title, "Send to a task")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const TaskQuestionTool = Tool.make("task_question", {
  description:
    "Questions from a task you delegated: list, read, respond with answers keyed by question id, or dismiss a message question. Answer or dismiss each delivered question; a late answer starts a follow-up task. Approvals are excluded.",
  parameters: TaskQuestionInput,
  success: TaskQuestionResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Answer a task question")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const TaskReadTool = Tool.make("task_read", {
  description:
    "Read your own conversation, or a delegated task by taskId. newest_first by default; oldest_first reads forward with page.tailCursor. Use itemId for a point read, and page or content cursors to continue. Reading a complete child result acknowledges it.",
  parameters: TaskReadInput,
  success: TaskReadResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Read a task conversation")
  // Strict so a misspelled paging parameter fails instead of reading from the start.
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const TaskCancelTool = Tool.make("task_cancel", {
  description:
    "Stop a delegated task's conversation, its queued follow-ups and its delegated work; they send no result or wake. A settled task keeps its status.",
  parameters: TaskCancelInput,
  success: TaskCancelResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Strict, true)
  .annotate(Tool.Title, "Cancel a task")
  .annotate(Tool.Destructive, true);

const StopWorkflowTool = Tool.make("stop_workflow", {
  description:
    "Stop a running Claude workflow that your own conversation started, including all of its phases and agents. Read task_read activity to find its subagentId and pass it as taskId.",
  parameters: StopWorkflowInput,
  success: Schema.Struct({}),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Stop a workflow")
  .annotate(Tool.Destructive, true);

const StepPosition = PositiveInt.annotate({ description: "1-based position in the list." });

const UpdateStepsInput = Schema.Struct({
  goal: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(1_000))).annotate({
    description:
      "Send it with a new list: one short sentence telling the user what they get when the steps are done. Nodex shows it above the list.",
  }),
  steps: Schema.optional(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(1_000))).check(
      Schema.isMaxLength(100),
    ),
  ).annotate({
    description:
      "The whole list, in order (1–12 steps); replaces the previous list. While the list is unfinished, a step with unchanged text keeps its state.",
  }),
  done: Schema.optional(Schema.Array(StepPosition)).annotate({
    description:
      "Steps you finished. The next one then starts by itself, once every step before it is done.",
  }),
  current: Schema.optional(StepPosition).annotate({
    description:
      "The step you are on, when it is not simply the next one, such as one you work on beside your delegated tasks. A step whose task failed becomes yours.",
  }),
  tasks: Schema.optional(
    Schema.Array(Schema.Struct({ step: StepPosition, taskId: TaskIdentity })),
  ).annotate({
    description:
      "Steps a delegated task is doing, one task for each step. The person sees that Agent and its progress there, and the step finishes with the task.",
  }),
});
export type UpdateStepsInput = typeof UpdateStepsInput.Type;

export const StepsView = Schema.Struct({
  done: NonNegativeInt,
  total: NonNegativeInt,
  /** The Agent's own step, or null while it waits for the tasks doing the others. */
  current: Schema.NullOr(Schema.Struct({ step: PositiveInt, text: Schema.String })),
});
export type StepsView = typeof StepsView.Type;

const UpdateStepsTool = Tool.make("update_steps", {
  description:
    'Keep the list of steps Nodex shows under your latest message while you work. Every request that edits files or Nodex content, or runs more than one command, gets one (implement-and-test, investigate-then-fix, anything the user listed); only a single-call answer or pure conversation does not. Send it in the same message as another tool call (in parallel) whenever you can, so it costs no extra round trip.\n- First call: with the VERY FIRST tool call of the turn, even one that only reads or lists files: goal and steps, the whole list in order, short imperative phrases in the user\'s language (no numbering). The first step starts by itself. If you must look around first, make "Look at how X is set up" step one and refine the list once you know.\n- Next step: done alongside the call that begins it (completes your step, starts the next one); leave the last step in progress: Nodex checks it off when your turn ends normally.\n- Out of order: done with current (1-based).\n- The work changed, including when a finding changes what is left and right after the user interrupts or sends a new instruction mid-task: steps again, the whole new list, so it never shows abandoned steps. A step with unchanged text keeps its state.\n- A step you delegated: tasks, with a step of its own for each task. That task then moves the step, also when it fails or you send it more work. When you stop to wait for delegated tasks, leave your own step in progress.\nKeep to one step of your own at a time. A later turn can continue an unfinished list with done or current; once a list is finished, a new request gets a list of only its own work. Do not also write the steps as a list in your message.',
  parameters: UpdateStepsInput,
  success: StepsView,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Strict, true)
  .annotate(Tool.Title, "Update steps")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  // An Agent that has to search for this first never lists its steps.
  .annotate(Tool.Meta, { [ANTHROPIC_ALWAYS_LOAD]: true })
  .annotate(RequiredToolCapability, "steps");

/** The Runtime's Agent-facing tools; Session tools come from the host. */
export const TaskToolkit = Toolkit.make(
  ListAgentModelsTool,
  DelegateTaskTool,
  TaskStatusTool,
  TaskWaitTool,
  TaskSendTool,
  TaskQuestionTool,
  TaskReadTool,
  TaskCancelTool,
  StopWorkflowTool,
  UpdateStepsTool,
);
