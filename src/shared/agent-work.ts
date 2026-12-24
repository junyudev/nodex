import { z } from "zod";

/** A stretch of one chat's Agent work. Its Runs join while only a short pause separates them. */
export interface AgentWorkSpan {
  readonly sessionId: string;
  readonly rootThreadId: string;
  readonly startedAt: string;
  /** `null` while the work goes on. */
  readonly endedAt: string | null;
  readonly state: "running" | "waiting" | "finished";
}

export interface AgentWorkReadInput {
  readonly from: string;
  readonly to: string;
}

const instant = z.iso.datetime({ precision: 3 });

export const agentWorkReadSchema: z.ZodType<AgentWorkReadInput> = z
  .strictObject({ from: instant, to: instant })
  .refine(({ from, to }) => from < to, "The period ends before it starts");

/** A reply read and answered within this long belongs to the same stretch of work. */
const PAUSE_MS = 10 * 60_000;

interface Worked {
  readonly start: number;
  readonly end: number;
}

/** Joins what one chat did into stretches, oldest first. */
export const joinWork = (work: readonly Worked[], pause = PAUSE_MS): Worked[] => {
  const spans: { start: number; end: number }[] = [];
  for (const { start, end } of work.toSorted((left, right) => left.start - right.start)) {
    const last = spans.at(-1);
    if (last && start - last.end <= pause) last.end = Math.max(last.end, end);
    else spans.push({ start, end });
  }
  return spans;
};
