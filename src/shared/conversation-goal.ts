import type { AgentSnapshot } from "@nodex/agent-runtime/contracts";
import type { ThreadGoal } from "@nodex/codex-app-server-protocol/v2";
import { agentDefinition } from "./agents/registry";

type RuntimeProjection = Pick<AgentSnapshot["projection"], "thread" | "providerThreads" | "runs">;
type RuntimeProviderThread = RuntimeProjection["providerThreads"][number];
type RuntimeGoal = NonNullable<RuntimeProviderThread["goal"]>;

export type ConversationGoalStatus = ThreadGoal["status"];

/** What a person may do with a goal, as its Agent allows. */
export interface ConversationGoalControls {
  /** Pause an active goal, and resume one that stopped. */
  readonly pauseResume: boolean;
  readonly clear: boolean;
  /** Rewrite the objective in place. */
  readonly edit: boolean;
}

/**
 * The objective a chat's Agent keeps working toward on its own, as the Agent last reported it.
 * Accounting belongs to each Agent: Codex counts time and tokens, Claude counts the checks that
 * found the goal unmet. Values an Agent does not report stay null and are never estimated.
 */
export interface ConversationGoal {
  readonly objective: string;
  readonly status: ConversationGoalStatus;
  /** The Agent is working on the goal now, so its clock runs on from `reportedAtMs`. */
  readonly working: boolean;
  /** When the Agent reported this state. */
  readonly reportedAtMs: number | null;
  readonly timeUsedSeconds: number | null;
  readonly tokensUsed: number | null;
  readonly tokenBudget: number | null;
  readonly checks: number | null;
  readonly lastCheck: string | null;
  /** The turn whose reply achieved the goal, once it is complete. */
  readonly achievedTurnId: string | null;
  readonly controls: ConversationGoalControls;
}

const NATIVE_CODEX_CONTROLS: ConversationGoalControls = {
  pauseResume: true,
  clear: true,
  edit: true,
};

/** What the Agent's definition lets a person do with its goal. Other Agents only report theirs. */
function runtimeGoalControls(driver: string): ConversationGoalControls {
  const goals = agentDefinition(driver).capabilities.goals;
  return { pauseResume: goals?.pause === true, clear: goals !== undefined, edit: false };
}

const RUNTIME_GOAL_STATUSES = {
  active: "active",
  paused: "paused",
  blocked: "blocked",
  usage_limited: "usageLimited",
  budget_limited: "budgetLimited",
  complete: "complete",
} as const satisfies Record<RuntimeGoal["status"], ConversationGoalStatus>;

/** A goal kept by a native Codex conversation, which reports full accounting and every control. */
export function conversationGoalFromCodex(goal: ThreadGoal): ConversationGoal {
  return {
    objective: goal.objective,
    status: goal.status,
    working: goal.status === "active",
    reportedAtMs: goal.updatedAt * 1000,
    timeUsedSeconds: goal.timeUsedSeconds,
    tokensUsed: goal.tokensUsed,
    tokenBudget: goal.tokenBudget,
    checks: null,
    lastCheck: null,
    achievedTurnId: null,
    controls: NATIVE_CODEX_CONTROLS,
  };
}

/** The provider thread that carries a Runtime chat now, which owns its native goal. */
export function activeRuntimeGoalThread(
  projection: Pick<RuntimeProjection, "thread" | "providerThreads">,
): (RuntimeProviderThread & { readonly goal: RuntimeGoal }) | null {
  const id = projection.thread.activeProviderThreadId;
  const thread = id === null ? undefined : projection.providerThreads.find((t) => t.id === id);
  return thread?.goal ? { ...thread, goal: thread.goal } : null;
}

const timeOf = (value: unknown): number | null => {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const ms = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};

const LIVE_RUN_STATUSES = new Set(["preparing", "starting", "running", "waiting"]);

/**
 * The goal a Runtime chat's Agent keeps, or null. Its clock runs only while a Run works, so a
 * goal left active across a restart does not appear to make progress on its own.
 */
export function conversationGoalFromRuntime(
  projection: RuntimeProjection,
): ConversationGoal | null {
  const thread = activeRuntimeGoalThread(projection);
  if (!thread) return null;
  const { goal } = thread;
  const status = RUNTIME_GOAL_STATUSES[goal.status];
  const reportedAtMs = timeOf(goal.updatedAt);
  return {
    objective: goal.objective,
    status,
    working:
      status === "active" && projection.runs.some((run) => LIVE_RUN_STATUSES.has(run.status)),
    reportedAtMs,
    timeUsedSeconds: goal.timeUsedSeconds ?? null,
    tokensUsed: goal.tokensUsed ?? null,
    tokenBudget: goal.tokenBudget ?? null,
    checks: goal.checks ?? null,
    lastCheck: goal.lastCheck ?? null,
    achievedTurnId:
      status === "complete" && reportedAtMs !== null
        ? achievingRunId(projection.runs, reportedAtMs)
        : null,
    controls: runtimeGoalControls(thread.driver),
  };
}

/** The latest Run that started by the time the goal was reported complete: its reply achieved it. */
function achievingRunId(runs: RuntimeProjection["runs"], reportedAtMs: number): string | null {
  let achieving: { readonly id: string; readonly startedAtMs: number } | null = null;
  for (const run of runs) {
    const startedAtMs = timeOf(run.startedAt);
    if (startedAtMs === null || startedAtMs > reportedAtMs) continue;
    if (!achieving || startedAtMs >= achieving.startedAtMs) achieving = { id: run.id, startedAtMs };
  }
  return achieving?.id ?? null;
}

/** A conversation's goal: Runtime chats report it directly, native Codex chats in their own shape. */
export function selectConversationGoal(
  conversation:
    | {
        readonly goal?: ConversationGoal | null;
        readonly threadGoal?: ThreadGoal | null;
      }
    | null
    | undefined,
): ConversationGoal | null {
  if (!conversation) return null;
  if (conversation.goal !== undefined) return conversation.goal;
  return conversation.threadGoal ? conversationGoalFromCodex(conversation.threadGoal) : null;
}

/** A goal the person still has with the chat: anything short of achieved. */
export function isConversationGoalOpen(goal: ConversationGoal | null): goal is ConversationGoal {
  return goal !== null && goal.status !== "complete";
}

/** The status a goal's pause/resume control moves it to, when the Agent allows one. */
export function conversationGoalToggleTarget(goal: ConversationGoal): "paused" | "active" | null {
  if (!goal.controls.pauseResume) return null;
  if (goal.status === "active") return "paused";
  if (goal.status === "paused" || goal.status === "blocked" || goal.status === "usageLimited")
    return "active";
  return null;
}

/** Time spent on the goal, running on from its last report while the Agent works. */
export function conversationGoalWorkedMs(goal: ConversationGoal, nowMs: number): number | null {
  if (goal.timeUsedSeconds === null) return null;
  const reported = goal.timeUsedSeconds * 1000;
  if (!goal.working || goal.reportedAtMs === null) return reported;
  return Math.max(reported, reported + nowMs - goal.reportedAtMs);
}
