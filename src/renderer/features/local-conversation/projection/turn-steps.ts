import type { CodexConversationItem, CodexConversationTurn } from "../../../lib/types";
import type { CodexTurnStepsView } from "../../../../shared/types";

/**
 * What a step shows. The Turn's own Agent is on the `running` step, and `waiting` or `stopped` say
 * why its work there is not moving. Another Agent is on a `delegated` step, and its task ended
 * without finishing a `failed` one.
 */
export type TurnStepMark =
  | "done"
  | "running"
  | "waiting"
  | "stopped"
  | "pending"
  | "delegated"
  | "failed";

export interface TurnStepModel {
  readonly text: string;
  readonly mark: TurnStepMark;
  /** The conversation of the delegated task doing this step. */
  readonly taskThreadId: string | null;
}

export interface TurnStepsModel {
  readonly goal: string | null;
  readonly steps: readonly TurnStepModel[];
  readonly doneCount: number;
  /** The step the Turn's own Agent stands on, or null when it stands on none. */
  readonly currentIndex: number | null;
  /** How many Agents the work waits for while its own Agent stands on no step. */
  readonly awaitedAgents: number;
  /** The step to keep in sight: the current one, or else the first the work waits for. */
  readonly focusIndex: number | null;
  /**
   * `live` steps stand under the Turn's latest message, where the work goes on, waits or stopped.
   * `settled` steps belong to work that ended or that a later Turn left behind: they fold away.
   * `early` steps belong to work that may be over before a card helps anyone: nothing shows them.
   */
  readonly placement: "live" | "early" | "settled";
}

export interface TurnStepsInput {
  readonly list: CodexTurnStepsView;
  readonly turnStatus: CodexConversationTurn["status"];
  readonly isLatestTurn: boolean;
  /** The Agent asked the person for something and cannot go on without it. */
  readonly awaitsPerson: boolean;
  /** Nodex wakes the chat when something outside it happens. */
  readonly awaitsOutside: boolean;
  /** How many Agents this one started are still at work, on a step or beside the list. */
  readonly agentsAtWork: number;
  /** The Agent left commands or other work of its own running, which wakes it when it ends. */
  readonly backgroundAtWork: boolean;
  /** The Turn answers a new request and has not worked on it for long, or did not before it ended. */
  readonly brief: boolean;
}

/** Work shorter than this shows its result soon enough; a card would only come and go. */
export const TURN_STEPS_CARD_DELAY_MS = 30_000;

/** Whether a message opened the Turn. One that Nodex woke goes on with steps already on show. */
export function answersNewRequest(items: readonly CodexConversationItem[]): boolean {
  const opening = items.find(
    (item) => item.type === "userMessage" || item.runtimeNotice !== undefined,
  );
  return opening?.type === "userMessage" && opening.userMessageOrigin?.kind !== "nodex";
}

/** The latest list in a Turn; providers either revise one item or add a newer one. */
export function readTurnSteps(items: readonly CodexConversationItem[]): CodexTurnStepsView | null {
  const list = items.findLast((item) => item.turnSteps !== undefined)?.turnSteps;
  return list === undefined || list.steps.length === 0 ? null : list;
}

/** Steps left, counting one only the end of the reply finished: the chat's work may go on. */
export const hasUnfinishedSteps = (list: Pick<CodexTurnStepsView, "steps">): boolean =>
  list.steps.some((step) => step.status !== "completed" || step.finishedByReply);

export function listsUnfinishedSteps(items: readonly CodexConversationItem[]): boolean {
  const list = readTurnSteps(items);
  return list !== null && hasUnfinishedSteps(list);
}

/** Work on the steps goes on by itself, or will once something it waits for happens. */
export function areStepsUnderWay(model: TurnStepsModel): boolean {
  const current = model.currentIndex === null ? undefined : model.steps[model.currentIndex];
  return current === undefined ? model.awaitedAgents > 0 : current.mark !== "stopped";
}

/** Where a Turn's steps stand, from what the Agent listed and what the Turn is doing. */
export function buildTurnSteps(input: TurnStepsInput): TurnStepsModel {
  const running = input.turnStatus === "inProgress";
  const stopped = input.turnStatus === "interrupted" || input.turnStatus === "failed";
  const goesOn = running || (input.isLatestTurn && (input.awaitsOutside || input.agentsAtWork > 0));
  const steps = input.list.steps.map((step) =>
    step.finishedByReply && goesOn ? { ...step, status: "inProgress" as const } : step,
  );
  // The Agent may end its reply and be woken to go on, by a Wait, a task or a command that ends.
  const mayGoOn =
    input.turnStatus === "completed" && input.isLatestTurn && hasUnfinishedSteps({ steps });
  const isDelegated = (step: (typeof steps)[number]) =>
    step.status === "inProgress" && step.taskThreadId !== undefined;
  const delegated = steps.filter(isDelegated).length;
  // A provider's own list cannot link a step to its task, so the Agent waits on its own step.
  const awaitsUnlinked = input.agentsAtWork > 0 && delegated === 0;
  // The Agent stands on one step. A provider may mark several of its own list, or none; then the
  // first is meant.
  const own =
    steps.find((step) => step.status === "inProgress" && !isDelegated(step)) ??
    (delegated > 0 ? undefined : steps.find((step) => step.status === "pending"));
  // A command left running, such as a server, may never end, so it holds only a step that is left:
  // one the end of the reply finished stays done.
  const awaitsBackground = input.backgroundAtWork && own !== undefined;
  const held = mayGoOn && (input.awaitsOutside || awaitsUnlinked || awaitsBackground);
  const waits = held || (running && input.awaitsPerson);

  const markOf = (step: (typeof steps)[number]): TurnStepMark => {
    if (step.status === "completed") return "done";
    if (step.status === "failed") return "failed";
    if (isDelegated(step)) return "delegated";
    if (step !== own) return "pending";
    if (waits) return "waiting";
    if (running) return "running";
    return stopped ? "stopped" : "pending";
  };
  const models = steps.map((step): TurnStepModel => ({
    text: step.step,
    mark: markOf(step),
    taskThreadId: step.taskThreadId ?? null,
  }));
  const indexOf = (...marks: readonly TurnStepMark[]) => {
    const index = models.findIndex(({ mark }) => marks.includes(mark));
    return index === -1 ? null : index;
  };
  const currentIndex = indexOf("waiting") ?? indexOf("running", "stopped");
  const handedOver = delegated > 0 && (running || mayGoOn);
  // Work that others do, or that stands still, is worth a card however new it is.
  const brief =
    input.brief &&
    !waits &&
    input.agentsAtWork === 0 &&
    steps.every((step) => step.taskThreadId === undefined);
  const live = running || held || handedOver || (stopped && input.isLatestTurn);
  return {
    goal: input.list.goal,
    steps: models,
    doneCount: models.filter(({ mark }) => mark === "done").length,
    currentIndex,
    awaitedAgents: handedOver && currentIndex === null ? delegated : 0,
    focusIndex: currentIndex ?? (handedOver ? indexOf("delegated") : null),
    placement: !live ? "settled" : !brief ? "live" : running ? "early" : "settled",
  };
}

export const TURN_STEPS_WINDOW = 12;
const STEPS_KEPT_BEFORE_CURRENT = 3;

/** The part of a long list worth its height: around the step to keep in sight, or the last ones. */
export function windowTurnSteps(
  total: number,
  focusIndex: number | null,
  size: number = TURN_STEPS_WINDOW,
): { readonly start: number; readonly end: number } {
  if (total <= size) return { start: 0, end: total };
  const anchor = focusIndex === null ? total : focusIndex - STEPS_KEPT_BEFORE_CURRENT;
  const start = Math.max(0, Math.min(anchor, total - size));
  const end = start + size;
  // A line that hides one step takes the height that step would.
  return { start: start === 1 ? 0 : start, end: total - end === 1 ? total : end };
}

const GLANCE_STEPS = 3;

/** The steps a small card has room for: the one to keep in sight, between its neighbours. */
export function glanceTurnSteps(
  total: number,
  focusIndex: number | null,
): { readonly start: number; readonly end: number } {
  const start = Math.max(0, Math.min((focusIndex ?? total) - 1, total - GLANCE_STEPS));
  return { start, end: Math.min(total, start + GLANCE_STEPS) };
}
