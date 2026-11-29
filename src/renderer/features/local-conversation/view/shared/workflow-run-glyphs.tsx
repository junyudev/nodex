import { ActivitySpinnerIcon, CheckmarkIcon, CloseIcon } from "@/components/shared/icons";
import { cn } from "@/lib/utils";
import {
  workflowPhaseState,
  workflowPhaseTotals,
  type WorkflowAgentState,
  type WorkflowPhaseState,
  type WorkflowSummaryPhase,
} from "../../workflow-run-presentation";

/** One glyph per state, shared by phases and members, so a state looks the same everywhere. */
export type WorkflowGlyphState = WorkflowAgentState | WorkflowPhaseState;

const BOX = "inline-flex size-4 shrink-0 items-center justify-center";

export function WorkflowStateGlyph({
  state,
  className,
}: {
  readonly state: WorkflowGlyphState;
  readonly className?: string;
}) {
  switch (state) {
    case "running":
      return (
        <span className={cn(BOX, "text-info", className)} aria-hidden="true">
          <ActivitySpinnerIcon className="size-2.5" />
        </span>
      );
    case "completed":
      return (
        <span className={cn(BOX, "text-info", className)} aria-hidden="true">
          <CheckmarkIcon className="size-3" />
        </span>
      );
    case "failed":
      return (
        <span className={cn(BOX, "text-danger", className)} aria-hidden="true">
          <CloseIcon className="size-3" />
        </span>
      );
    case "stopped":
      return (
        <span className={cn(BOX, "text-tertiary", className)} aria-hidden="true">
          <span className="size-[7px] rounded-[1.5px] bg-current" />
        </span>
      );
    case "queued":
      return (
        <span className={cn(BOX, "text-tertiary", className)} aria-hidden="true">
          <span className="size-2 rounded-full border border-dashed border-current" />
        </span>
      );
    case "upcoming":
      return (
        <span className={cn(BOX, "text-tertiary", className)} aria-hidden="true">
          <span className="size-2 rounded-full border border-current" />
        </span>
      );
    case "empty":
      return (
        <span className={cn(BOX, "text-tertiary", className)} aria-hidden="true">
          <span className="h-px w-2 rounded-full bg-current" />
        </span>
      );
  }
}

/**
 * The plan at a glance: one segment per phase, filled as its agents finish, so how far the run
 * has come and where it failed read without a word.
 */
export function WorkflowPhaseRail({
  phases,
  runLive,
  className,
}: {
  readonly phases: readonly WorkflowSummaryPhase[];
  readonly runLive: boolean;
  readonly className?: string;
}) {
  if (phases.length === 0) return null;
  return (
    <span className={cn("flex h-1 min-w-0 gap-0.5", className)} aria-hidden="true">
      {phases.map((phase, index) => {
        const totals = workflowPhaseTotals(phase);
        const share = (count: number) => (totals.total === 0 ? 0 : (count / totals.total) * 100);
        return (
          <span
            key={`${index}:${phase.title ?? ""}`}
            className={cn(
              "flex h-full min-w-1 flex-1 overflow-hidden rounded-full bg-text/10",
              // A phase still ahead of a live run keeps only its track.
              runLive && workflowPhaseState(phase, runLive) === "upcoming" && "opacity-60",
            )}
          >
            <span
              className="h-full bg-(--color-text-info)"
              style={{ width: `${share(totals.completed)}%` }}
            />
            <span
              className="h-full bg-(--color-text-danger)"
              style={{ width: `${share(totals.failed)}%` }}
            />
            <span
              className="h-full bg-(--color-text-tertiary)"
              style={{ width: `${share(totals.stopped)}%` }}
            />
          </span>
        );
      })}
    </span>
  );
}
