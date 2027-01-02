import type { AgentUsageTime } from "../../../../src/shared/agent-usage.ts";

export interface TimeSpan {
  readonly startMs: number;
  readonly endMs: number;
}

/** Spans of one Turn. They may overlap each other and reach beyond the Turn. */
export interface TurnActivity {
  readonly turn: TimeSpan;
  readonly waiting: readonly TimeSpan[];
  readonly model: readonly TimeSpan[];
  readonly tools: readonly TimeSpan[];
  readonly subagents: readonly TimeSpan[];
}

const KINDS = ["waiting", "model", "tools", "subagents"] as const;

/** Splits a Turn's time so that every moment belongs to exactly one part. */
function partitionTurn(activity: TurnActivity): AgentUsageTime {
  const { turn } = activity;
  const edges: { atMs: number; kind: number; delta: 1 | -1 }[] = [];
  KINDS.forEach((name, kind) => {
    for (const span of activity[name]) {
      const startMs = Math.max(span.startMs, turn.startMs);
      const endMs = Math.min(span.endMs, turn.endMs);
      if (endMs <= startMs) continue;
      edges.push({ atMs: startMs, kind, delta: 1 }, { atMs: endMs, kind, delta: -1 });
    }
  });
  edges.sort((a, b) => a.atMs - b.atMs);
  const open = KINDS.map(() => 0);
  const spent = KINDS.map(() => 0);
  let previousMs = turn.startMs;
  for (const edge of edges) {
    const current = open.findIndex((count) => count > 0);
    if (current >= 0) spent[current]! += edge.atMs - previousMs;
    open[edge.kind]! += edge.delta;
    previousMs = edge.atMs;
  }
  const totalMs = Math.max(0, turn.endMs - turn.startMs);
  const [waitingMs, modelMs, toolMs, subagentMs] = spent as [number, number, number, number];
  const restMs = totalMs - waitingMs - modelMs - toolMs - subagentMs;
  const measured = activity.model.length > 0;
  return {
    totalMs,
    waitingMs,
    modelMs,
    toolMs,
    subagentMs,
    otherMs: measured ? restMs : 0,
    unmeasuredMs: measured ? 0 : restMs,
  };
}

export function partitionWorkingTime(turns: readonly TurnActivity[]): AgentUsageTime {
  const sum = {
    totalMs: 0,
    waitingMs: 0,
    modelMs: 0,
    toolMs: 0,
    subagentMs: 0,
    otherMs: 0,
    unmeasuredMs: 0,
  };
  for (const turn of turns) {
    const part = partitionTurn(turn);
    for (const key of Object.keys(sum) as (keyof typeof sum)[]) sum[key] += part[key];
  }
  return sum;
}
