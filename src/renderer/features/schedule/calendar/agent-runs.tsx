import { useIntl } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { DAY_MINUTES } from "../../../../shared/page-schedule";
import { formatTime, formatTimeRange } from "../schedule-format";
import { calendarHint } from "./calendar-hint";
import { foldOf, topOf, type DayAxis } from "./day-axis";

/** A stretch of Agent work, in wall-clock minutes, or the next time an Automation starts one. */
export interface AgentRun {
  readonly id: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly state: "running" | "waiting" | "finished" | "planned";
  readonly target:
    | { readonly kind: "chat"; readonly sessionId: string }
    | { readonly kind: "automation"; readonly automationId: string };
}

const RAIL_COLOR: Readonly<Record<AgentRun["state"], string>> = {
  running: "bg-info-solid",
  waiting: "bg-text-warning",
  finished: "bg-token-foreground/25",
  planned: "border border-token-foreground/45",
};

/** Room for this many runs side by side. Work beyond that shares the last lane. */
const LANES = 3;
const WIDE = 240;

/** Which lane each run takes, so runs that share a moment stay apart. */
export const runLanes = (runs: readonly AgentRun[]): ReadonlyMap<string, number> => {
  const ends: number[] = [];
  return new Map(
    runs
      .toSorted((left, right) => left.start - right.start || right.end - left.end)
      .map((run) => {
        const free = ends.findIndex((end) => end <= run.start);
        const lane = Math.min(free < 0 ? ends.length : free, LANES - 1);
        ends[lane] = Math.max(ends[lane] ?? 0, run.end);
        return [run.id, lane];
      }),
  );
};

/** How far the plan of a day stands clear of what Agents did in it. */
export const runsWidth = (runs: readonly AgentRun[], wide: boolean): number =>
  runs.length === 0 ? 2 : wide ? WIDE + 16 : 4 + 4 * laneCount(runLanes(runs));

const laneCount = (lanes: ReadonlyMap<string, number>): number =>
  Math.max(1, ...[...lanes.values()].map((lane) => lane + 1));

/** What Agents did beside what people planned: a thin rail in a week, readable in a single day. */
export function AgentRuns({
  runs,
  day,
  axis,
  wide: roomy,
  onOpen,
}: {
  readonly runs: readonly AgentRun[];
  readonly day: number;
  readonly axis: DayAxis;
  readonly wide: boolean;
  readonly onOpen: (run: AgentRun) => void;
}) {
  const intl = useIntl();
  const from = day * DAY_MINUTES;
  const lanes = runLanes(runs);
  const laneWidth = WIDE / laneCount(lanes);
  return runs.map((run) => {
    const start = Math.max(0, run.start - from);
    const end = Math.min(DAY_MINUTES, run.end - from);
    // A folded night has room for its rails, not for their names.
    const wide = roomy && !foldOf(axis, { from: start, to: end });
    const top = topOf(axis, start);
    const height = Math.max(wide ? 20 : 6, topOf(axis, end) - top);
    const lane = lanes.get(run.id) ?? 0;
    const time =
      run.state === "running" || run.state === "waiting"
        ? intl.formatMessage(
            { id: "schedule.calendar.runningSince", defaultMessage: "Since {time}" },
            { time: formatTime(intl, run.start) },
          )
        : run.state === "planned"
          ? formatTime(intl, run.start)
          : formatTimeRange(intl, run.start, run.end);
    const title =
      run.title ||
      intl.formatMessage({ id: "schedule.calendar.agentWork", defaultMessage: "Agent work" });
    const label = `${title}, ${time}`;
    return (
      <button
        key={run.id}
        type="button"
        aria-label={label}
        {...calendarHint([title, time])}
        onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          onOpen(run);
        }}
        className={cn(
          "absolute z-[5] outline-hidden focus-visible:ring-2 focus-visible:ring-token-focus-border",
          wide
            ? "flex flex-col overflow-hidden rounded-xs bg-token-foreground/5 px-2 py-0.5 text-left text-[11px]/4 text-token-text-secondary shadow-[0_0_0_1px_var(--color-token-main-surface-primary)] hover:bg-token-foreground/10"
            : "w-[3px] rounded-full before:absolute before:-inset-x-0.5 before:inset-y-0",
          !wide && RAIL_COLOR[run.state],
          !wide && run.state === "planned" && "size-[7px]",
        )}
        style={{
          top,
          height: !wide && run.state === "planned" ? undefined : height,
          left: wide ? 6 + lane * laneWidth : (roomy ? 6 : 2) + lane * 4,
          width: wide ? laneWidth - 2 : undefined,
        }}
      >
        {wide ? (
          <>
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={cn("size-1.5 shrink-0 rounded-full", RAIL_COLOR[run.state])} />
              <span className="truncate">{title}</span>
            </span>
            {height > 34 ? <span className="truncate tabular-nums opacity-75">{time}</span> : null}
          </>
        ) : null}
      </button>
    );
  });
}
