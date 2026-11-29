import type { IntlShape } from "@/lib/i18n";
import type { AgentWorkflowRun, AgentWorkflowRunSummary } from "@nodex/agent-runtime/contracts";
import { formatCompactDurationUnit } from "./thread-worked-for-time";

export type WorkflowRunPhase = AgentWorkflowRun["phases"][number];
export type WorkflowRunAgent = WorkflowRunPhase["agents"][number];
export type WorkflowAgentState = WorkflowRunAgent["state"];
export type WorkflowAgentCounts = AgentWorkflowRunSummary["phases"][number]["agents"];
export type WorkflowSummaryPhase = AgentWorkflowRunSummary["phases"][number];
type SummaryPhase = WorkflowSummaryPhase;

/**
 * Where a phase stands. `upcoming` is a phase the run has not entered and may still reach;
 * `empty` is one that ended, or was never reached, without any agent running in it.
 */
export type WorkflowPhaseState =
  | "upcoming"
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "stopped"
  | "empty";

/** How the run itself stands, in the words every workflow surface uses. */
export type WorkflowRunState = "running" | "completed" | "failed" | "stopped";

export interface WorkflowRunTotals extends WorkflowAgentCounts {
  readonly total: number;
  /** Agents that ended, however they ended. */
  readonly settled: number;
}

const STATES = ["queued", "running", "completed", "failed", "stopped"] as const;

function withTotals(counts: WorkflowAgentCounts): WorkflowRunTotals {
  const settled = counts.completed + counts.failed + counts.stopped;
  return { ...counts, settled, total: settled + counts.queued + counts.running };
}

/** A run read's phases in the summary's shape, so one set of rules reads both. */
export function summarizeWorkflowRunPhases(
  phases: readonly WorkflowRunPhase[],
): readonly SummaryPhase[] {
  return phases.map((phase) => {
    const agents = { queued: 0, running: 0, completed: 0, failed: 0, stopped: 0 };
    for (const agent of phase.agents) agents[agent.state] += 1;
    return { title: phase.title, reached: phase.reached, agents };
  });
}

export function workflowPhaseTotals(phase: SummaryPhase): WorkflowRunTotals {
  return withTotals(phase.agents);
}

/** Every agent of the run, by state. */
export function workflowRunTotals(phases: readonly SummaryPhase[]): WorkflowRunTotals {
  const counts = { queued: 0, running: 0, completed: 0, failed: 0, stopped: 0 };
  for (const phase of phases) for (const state of STATES) counts[state] += phase.agents[state];
  return withTotals(counts);
}

/** The run's own status, read from the subagent status its execution owner reports. */
export function workflowRunState(status: AgentWorkflowRun["status"]): WorkflowRunState {
  switch (status) {
    case "pending":
    case "running":
    case "waiting":
      return "running";
    case "completed":
    case "idle":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "stopped";
  }
}

export function workflowPhaseState(phase: SummaryPhase, runLive: boolean): WorkflowPhaseState {
  const phaseTotals = workflowPhaseTotals(phase);
  if (phaseTotals.total === 0) return runLive ? "upcoming" : "empty";
  if (phaseTotals.running > 0) return "running";
  if (phaseTotals.queued > 0) return phaseTotals.settled > 0 ? "running" : "queued";
  if (phaseTotals.failed > 0) return "failed";
  if (phaseTotals.stopped > 0) return "stopped";
  return "completed";
}

/**
 * The phase the run is working through: the first with agents still to finish, else the latest
 * phase it entered while it is still going. Null once nothing is under way.
 */
export function currentWorkflowPhaseIndex(
  phases: readonly SummaryPhase[],
  runLive: boolean,
): number | null {
  const working = phases.findIndex((phase) => {
    const phaseTotals = workflowPhaseTotals(phase);
    return phaseTotals.running + phaseTotals.queued > 0;
  });
  if (working >= 0) return working;
  if (!runLive) return null;
  const reached = phases.findLastIndex((phase) => phase.reached && phase.title !== null);
  return reached >= 0 ? reached : null;
}

/** The description only when it says more than the name a reader already sees. */
export function workflowRunDescription(
  run: Pick<AgentWorkflowRunSummary, "name" | "description">,
  displayName: string,
): string | null {
  const description = run.description?.trim();
  return description && description !== displayName ? description : null;
}

/** Members a phase shows before Show more; a failure past the cut always shows. */
export const WORKFLOW_PHASE_VISIBLE_AGENTS = 10;

export function visibleWorkflowAgents(
  agents: readonly WorkflowRunAgent[],
  expanded: boolean,
  limit = WORKFLOW_PHASE_VISIBLE_AGENTS,
): { readonly agents: readonly WorkflowRunAgent[]; readonly hidden: number } {
  if (expanded || agents.length <= limit + 1) return { agents, hidden: 0 };
  const shown = agents.filter((agent, index) => index < limit || agent.state === "failed");
  return { agents: shown, hidden: agents.length - shown.length };
}

/**
 * Which phases open by default: the ones still working and the ones that failed, and a run's
 * only phase. A run that finished cleanly opens none, so its plan reads as one list of outcomes.
 */
export function defaultOpenWorkflowPhases(
  phases: readonly SummaryPhase[],
  runLive: boolean,
): ReadonlySet<number> {
  const withAgents = phases.flatMap((phase, index) =>
    workflowPhaseTotals(phase).total > 0 ? [index] : [],
  );
  if (withAgents.length === 1) return new Set(withAgents);
  return new Set(
    phases.flatMap((phase, index) => {
      const state = workflowPhaseState(phase, runLive);
      return state === "running" || state === "queued" || state === "failed" ? [index] : [];
    }),
  );
}

/** A member's time: how long it has run so far, or how long it took. */
export function workflowAgentElapsedMs(agent: WorkflowRunAgent, nowMs: number): number | null {
  if (agent.state === "running")
    return agent.startedAt === undefined ? null : Math.max(0, nowMs - agent.startedAt);
  return agent.durationMs ?? null;
}

/** How long a phase has taken: from its first member's start to its last member's end, or now. */
export function workflowPhaseElapsedMs(
  agents: readonly WorkflowRunAgent[],
  nowMs: number,
): number | null {
  let start: number | null = null;
  let end: number | null = null;
  for (const agent of agents) {
    if (agent.startedAt === undefined) continue;
    start = start === null ? agent.startedAt : Math.min(start, agent.startedAt);
    const agentEnd =
      agent.state === "running"
        ? nowMs
        : agent.durationMs === undefined
          ? null
          : agent.startedAt + agent.durationMs;
    if (agentEnd !== null) end = end === null ? agentEnd : Math.max(end, agentEnd);
  }
  return start === null || end === null ? null : Math.max(0, end - start);
}

/**
 * What a member row says beside its name: the error a failure left, the answer a finished member
 * gave, why a stopped member stopped when the run says, or the brief a working member was given.
 */
export function workflowAgentPreview(agent: WorkflowRunAgent): string | null {
  const text =
    agent.state === "completed" || agent.state === "failed" || agent.state === "stopped"
      ? (agent.result ?? agent.prompt)
      : agent.prompt;
  const line = text?.replace(/\s+/gu, " ").trim();
  return line ? line : null;
}

/** Two units at most, so a long run reads `1h 5m` and a short one `42s`. */
export function formatWorkflowDuration(durationMs: number, intl: IntlShape): string {
  const totalSeconds = Math.floor(Math.max(0, durationMs) / 1_000);
  const units = [
    ["day", Math.floor(totalSeconds / 86_400)],
    ["hour", Math.floor(totalSeconds / 3_600) % 24],
    ["minute", Math.floor(totalSeconds / 60) % 60],
    ["second", totalSeconds % 60],
  ] as const;
  const first = units.findIndex(([, value]) => value > 0);
  if (first < 0) return formatCompactDurationUnit("second", 0, intl);
  return units
    .slice(first, first + 2)
    .filter(([, value], index) => index === 0 || value > 0)
    .map(([unit, value]) => formatCompactDurationUnit(unit, value, intl))
    .join(" ");
}

export function formatWorkflowTokens(tokens: number, intl: IntlShape): string {
  return intl.formatMessage(
    { id: "conversation.workflowRun.tokens", defaultMessage: "{count} tokens" },
    { count: intl.formatNumber(tokens, { notation: "compact", maximumFractionDigits: 1 }) },
  );
}

export function formatWorkflowToolCalls(toolCalls: number, intl: IntlShape): string {
  return intl.formatMessage(
    {
      id: "conversation.workflowRun.toolCalls",
      defaultMessage: "{count, plural, one {# tool} other {# tools}}",
    },
    { count: toolCalls },
  );
}

/**
 * What a run's script returned, as a reader shows it: text a script returned reads as text, and
 * anything else as its JSON. Text that only repeats the run's summary is not shown twice.
 */
export function workflowReturnedValue(
  returned: AgentWorkflowRun["returned"],
  summary: string | null,
): { readonly kind: "text" | "json"; readonly value: string } | null {
  if (!returned) return null;
  if (!returned.truncated && returned.json.startsWith('"')) {
    try {
      const text = JSON.parse(returned.json) as unknown;
      if (typeof text === "string") {
        const trimmed = text.trim();
        return trimmed && trimmed !== summary?.trim() ? { kind: "text", value: trimmed } : null;
      }
    } catch {
      // Not a complete string after all; it reads as the JSON it is.
    }
  }
  return { kind: "json", value: returned.json };
}
