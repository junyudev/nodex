import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2PlanArtifact,
  OrchestrationV2PlanStep,
  OrchestrationV2StepsChange,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
  ProviderInstanceId,
} from "@nodex/runtime-contracts";
import * as DateTime from "effect/DateTime";
import * as Result from "effect/Result";

export type TodoListPlan = Extract<OrchestrationV2PlanArtifact, { readonly kind: "todo_list" }>;
export type TodoListItem = Extract<OrchestrationV2TurnItem, { readonly type: "todo_list" }>;
type StepList = Pick<TodoListPlan, "goal" | "steps">;

/** The list a Run keeps with `update_steps`; one its provider keeps names a native item. */
export const listKeptWithNodex = (
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
): TodoListItem | undefined =>
  turnItems.find(
    (item): item is TodoListItem => item.type === "todo_list" && item.nativeItemRef === null,
  );

/** Unchanged text keeps its step, so revising a list never forgets finished work. */
function reviseSteps(
  previous: ReadonlyArray<OrchestrationV2PlanStep>,
  texts: ReadonlyArray<string>,
): OrchestrationV2PlanStep[] {
  const kept = [...previous];
  const used = new Set(previous.map((step) => step.id));
  let next = 1;
  const newId = () => {
    while (used.has(`step-${next}`)) next += 1;
    const id = `step-${next}`;
    used.add(id);
    return id;
  };
  return texts.map((text) => {
    const index = kept.findIndex((step) => step.text === text);
    return index === -1
      ? { id: newId(), text, status: "pending" }
      : (kept.splice(index, 1)[0] as OrchestrationV2PlanStep);
  });
}

/** The delegated task a step belongs to, as it stands now. */
export interface StepTask {
  readonly task: NonNullable<OrchestrationV2PlanStep["task"]>;
  readonly status: "running" | "completed" | "failed";
}

export const stepStatusOfTask = (status: OrchestrationV2Subagent["status"]): StepTask["status"] =>
  status === "completed"
    ? "completed"
    : status === "failed" || status === "cancelled" || status === "interrupted"
      ? "failed"
      : "running";

const isTaskAtWork = (step: OrchestrationV2PlanStep | undefined) =>
  step?.task !== undefined && step.status === "running";

/**
 * The Agent stands on one step of its own at most. With none, it goes on to the next step once
 * every step before it is done: until then it waits for the tasks doing them.
 */
export function startNextStep(
  steps: ReadonlyArray<OrchestrationV2PlanStep>,
): ReadonlyArray<OrchestrationV2PlanStep> {
  if (steps.some((step) => step.status === "running" && step.task === undefined)) return steps;
  const next = steps.find((step) => step.status !== "completed");
  if (next?.status !== "pending") return steps;
  return steps.map((step) => (step === next ? { ...step, status: "running" } : step));
}

/**
 * Applies one change to a turn's steps, or says in words the Agent can act on why it cannot.
 * `taskOf` reads the task a linked conversation is on.
 */
export function applyStepsChange(
  previous: StepList | undefined,
  change: OrchestrationV2StepsChange,
  taskOf: (link: StepTask["task"]) => StepTask,
): Result.Result<StepList, string> {
  if (Object.values(change).every((value) => value === undefined))
    return Result.fail("Pass steps to write the list, or done or current to move it along.");
  if (previous === undefined && change.steps === undefined)
    return Result.fail("There are no unfinished steps to move along. Pass steps first.");
  if (change.steps?.length === 0) return Result.fail("steps needs at least one step.");

  const steps =
    change.steps === undefined
      ? [...(previous?.steps ?? [])]
      : reviseSteps(previous?.steps ?? [], change.steps);
  const outside = [
    ...(change.done ?? []),
    ...(change.current === undefined ? [] : [change.current]),
    ...(change.tasks ?? []).map(({ step }) => step),
  ].find((position) => position > steps.length);
  if (outside !== undefined)
    return Result.fail(`There is no step ${outside}: the list has ${steps.length}.`);

  const set = (position: number, patch: Partial<OrchestrationV2PlanStep>) => {
    const step = steps[position - 1];
    if (step !== undefined) steps[position - 1] = { ...step, ...patch };
  };
  for (const position of change.done ?? [])
    if (!isTaskAtWork(steps[position - 1])) set(position, { status: "completed" });
  const current = change.current === undefined ? undefined : steps[change.current - 1];
  if (change.current !== undefined && current !== undefined) {
    steps.forEach((step, index) => {
      if (step.status === "running" && step.task === undefined)
        set(index + 1, { status: "pending" });
    });
    // Taking up a step its task no longer works on makes it the Agent's own.
    if (!isTaskAtWork(current))
      steps[change.current - 1] = { id: current.id, text: current.text, status: "running" };
  }
  for (const { step, taskId, threadId } of change.tasks ?? []) {
    const linked = steps[step - 1];
    // A step follows one task: with a second it would finish while the first is still at work.
    if (isTaskAtWork(linked) && linked?.task?.threadId !== threadId)
      return Result.fail(
        `Step ${step} already follows a task at work. Give each task a step of its own: pass steps again with one for each, and link them.`,
      );
    set(step, taskOf({ taskId, threadId }));
  }
  const goal = change.goal ?? previous?.goal;
  return Result.succeed({ ...(goal === undefined ? {} : { goal }), steps: startNextStep(steps) });
}

/**
 * What a delegated task that starts or ends makes of a list its conversation does a step of, or
 * null when it changes nothing. The step follows the conversation's latest task.
 */
export function followTask<List extends Pick<TodoListPlan, "steps">>(
  list: List,
  { task, status }: StepTask,
  options: {
    /** The delegator itself asked for more, so work it had accepted is open again. */
    readonly reopens: boolean;
    /** The reply that keeps the list is still going, so the Agent moves on with it. */
    readonly live: boolean;
  },
  now: DateTime.Utc,
): List | null {
  const moves = (step: OrchestrationV2PlanStep) =>
    step.task?.threadId === task.threadId &&
    (status === "running"
      ? step.status !== "completed" || options.reopens
      : step.status === "running" && step.task.taskId === task.taskId);
  if (!list.steps.some(moves)) return null;
  const moved = list.steps.map((step) => (moves(step) ? { ...step, task, status } : step));
  const steps = options.live && status !== "running" ? startNextStep(moved) : moved;
  return withStepDurations({ ...list, steps }, list, now);
}

/**
 * What a reply that ends normally makes of its list, or null when it changes nothing. Agents end on
 * their last step, or on their own step beside delegated ones, rather than spend another call to
 * mark it, so the end of the reply finishes it. With another step to begin, the Agent stopped short.
 */
export function finishListByReply<List extends Pick<TodoListPlan, "steps">>(
  list: List,
  now: DateTime.Utc,
): List | null {
  const own = list.steps.find((step) => step.status === "running" && step.task === undefined);
  const next = list.steps.find((step) => step !== own && step.status !== "completed");
  if (own === undefined || (next !== undefined && !isTaskAtWork(next))) return null;
  // Only a finished list leaves open whether the work, and so its last step, goes on.
  const finished = {
    ...own,
    status: "completed" as const,
    ...(next === undefined ? { finishedByReply: true as const } : {}),
  };
  const steps = list.steps.map((step) => (step === own ? finished : step));
  return withStepDurations({ ...list, steps }, list, now);
}

/** Takes back what only the end of a reply finished, for the work that goes on with the list. */
export const reopenSteps = (
  steps: ReadonlyArray<OrchestrationV2PlanStep>,
  now: DateTime.Utc,
): ReadonlyArray<OrchestrationV2PlanStep> =>
  steps.map((step) =>
    step.finishedByReply
      ? {
          id: step.id,
          text: step.text,
          status: "running",
          durationAnchorAt: DateTime.formatIso(now),
        }
      : step,
  );

export const stepsFinished = (steps: ReadonlyArray<OrchestrationV2PlanStep>) =>
  steps.every((step) => step.status === "completed");

/** One reply's list, and when the work that reply belongs to began. */
interface KeptList {
  readonly list: Pick<TodoListPlan, "steps">;
  readonly workStartedAt: DateTime.Utc;
}

/**
 * The unfinished list a wake goes on with, from every list the conversation kept in order. The
 * work it carries on comes first. With nothing left there, a task the wake reports brings back the
 * list that handed it over. Only the last list of any work counts: it replaced those before it.
 */
export function listToContinue<Kept extends KeptList>(
  kept: ReadonlyArray<Kept>,
  wake: {
    readonly workStartedAt: DateTime.Utc;
    readonly taskIds: ReadonlyArray<OrchestrationV2Subagent["id"]>;
  },
): Kept | undefined {
  const lastOfWork = (startedAt: DateTime.Utc) =>
    kept.findLast(({ workStartedAt }) => DateTime.Equivalence(workStartedAt, startedAt));
  const current = lastOfWork(wake.workStartedAt);
  const handedOver = kept.findLast(
    (entry) =>
      entry === lastOfWork(entry.workStartedAt) &&
      entry.list.steps.some(({ task }) => task !== undefined && wake.taskIds.includes(task.taskId)),
  );
  return [current, handedOver].find((entry) =>
    entry?.list.steps.some((step) => step.status !== "completed" || step.finishedByReply),
  );
}

/** Writes a Run's list as the record other surfaces read and the item its transcript shows. */
export function stepListEvents(
  item: TodoListItem,
  providerInstanceId: ProviderInstanceId,
  now: DateTime.Utc,
) {
  const { threadId, runId, nodeId, planId, goal, steps } = item;
  const target = {
    threadId,
    ...(runId === null ? {} : { runId }),
    ...(nodeId === null ? {} : { nodeId }),
    providerInstanceId,
    occurredAt: now,
  };
  return [
    ...(nodeId === null
      ? []
      : [
          {
            ...target,
            type: "plan.updated" as const,
            payload: {
              id: planId,
              threadId,
              runId,
              nodeId,
              kind: "todo_list" as const,
              status: stepsFinished(steps) ? ("completed" as const) : ("active" as const),
              ...(goal === undefined ? {} : { goal }),
              steps,
            },
          },
        ]),
    { ...target, type: "turn-item.updated" as const, payload: { ...item, updatedAt: now } },
  ] satisfies ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">>;
}

/** Times each step from the list it was last seen in. */
export function withStepDurations<List extends Pick<TodoListPlan, "steps">>(
  plan: List,
  previous: Pick<TodoListPlan, "steps"> | undefined,
  occurredAt: DateTime.Utc,
): List {
  const occurredAtIso = DateTime.formatIso(occurredAt);
  const occurredAtMs = DateTime.toEpochMillis(occurredAt);
  const previousById = new Map(previous?.steps.map((step) => [step.id, step]));
  // Provider step IDs may be positional. Changed text must not inherit another task's timing.
  const previousStep = (step: TodoListPlan["steps"][number]) => {
    const prior = previousById.get(step.id);
    return prior?.text === step.text ? prior : undefined;
  };
  const hasNewCompletion = plan.steps.some((step) => {
    const prior = previousStep(step);
    return step.status === "completed" && prior?.status !== "completed";
  });
  let fallbackCompletionConsumed = false;

  return {
    ...plan,
    steps: plan.steps.map((step) => {
      const prior = previousStep(step);
      const baseStep = {
        id: step.id,
        text: step.text,
        status: step.status,
        ...(step.task === undefined ? {} : { task: step.task }),
        ...(step.finishedByReply ? { finishedByReply: step.finishedByReply } : {}),
      };
      if (step.status === "completed") {
        if (prior?.status === "completed") {
          return {
            ...baseStep,
            ...(prior.durationMs === undefined ? {} : { durationMs: prior.durationMs }),
          };
        }
        const durationAnchorAt =
          prior?.status === "running" || !fallbackCompletionConsumed
            ? prior?.durationAnchorAt
            : occurredAtIso;
        fallbackCompletionConsumed = true;
        const anchorMs =
          durationAnchorAt === undefined ? occurredAtMs : Date.parse(durationAnchorAt);
        const durationMs = Number.isFinite(anchorMs) ? Math.max(0, occurredAtMs - anchorMs) : 0;
        return {
          ...baseStep,
          ...(durationMs > 0 ? { durationMs } : {}),
        };
      }
      if (step.status === "running") {
        return {
          ...baseStep,
          durationAnchorAt:
            prior?.status === "running" ? (prior.durationAnchorAt ?? occurredAtIso) : occurredAtIso,
        };
      }
      return {
        ...baseStep,
        durationAnchorAt:
          hasNewCompletion || prior?.status !== "pending"
            ? occurredAtIso
            : (prior.durationAnchorAt ?? occurredAtIso),
      };
    }),
  };
}
