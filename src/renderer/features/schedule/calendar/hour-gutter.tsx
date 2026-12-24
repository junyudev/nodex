import type { KeyboardEvent, PointerEvent } from "react";
import { ChevronDownIcon } from "@/components/shared/icons";
import { NodexTooltip } from "@/components/ui/tooltip";
import { useIntl, type IntlShape } from "@/lib/i18n";
import { usePointerDrag } from "@/lib/pointer-drag";
import { cn } from "@/lib/utils";
import { DAY_MINUTES } from "../../../../shared/page-schedule";
import { formatClock, formatTime } from "../schedule-format";
import {
  minuteAt,
  moveDayEnd,
  nightOf,
  topOf,
  type DayAxis,
  type DayHours,
  type Stretch,
} from "./day-axis";

const HOURS = Array.from({ length: 23 }, (_, index) => index + 1);
/** Closer to the present than this, the name of an hour makes way for it. */
const CROWDED = 13;
const TIP_DELAY = 400;

/** What pressing one end of the night does. */
export const nightLabel = (intl: IntlShape, { from, to }: Stretch, folded: boolean): string => {
  const hours = { from: formatTime(intl, from), to: formatTime(intl, to % DAY_MINUTES) };
  return folded
    ? intl.formatMessage(
        { id: "schedule.calendar.showNight", defaultMessage: "Show {from} – {to}" },
        hours,
      )
    : intl.formatMessage(
        { id: "schedule.calendar.foldNight", defaultMessage: "Fold {from} – {to} away" },
        hours,
      );
};

/** One end of the day, which can be dragged by whole hours while the night is open. */
function DayEnd({
  end,
  hours,
  axis,
  held,
  onChange,
  onSettle,
}: {
  readonly end: keyof DayHours;
  readonly hours: DayHours;
  readonly axis: DayAxis;
  /** Being dragged right now. */
  readonly held: boolean;
  /** Follows a drag; `null` lets go without a change. */
  readonly onChange: (hours: DayHours | null) => void;
  /** What a drag leaves folds at once, to show the outcome. The keys may want another step. */
  readonly onSettle: (hours: DayHours, folded: boolean) => void;
}) {
  const intl = useIntl();
  const startPointerDrag = usePointerDrag();
  const hour = hours[end];
  const press = (event: PointerEvent<HTMLElement>) => {
    const column = event.currentTarget.parentElement!;
    let latest: DayHours | null = null;
    startPointerDrag(event, {
      onMove: ({ clientY }) => {
        const box = column.getBoundingClientRect();
        const y = ((clientY - box.top) / box.height) * axis.height;
        latest = moveDayEnd(hours, end, Math.round(minuteAt(axis, y) / 60));
        onChange(latest);
      },
      onEnd: (ending) => {
        onChange(null);
        if (latest && ending === "release") onSettle(latest, true);
      },
    });
  };
  const step = (event: KeyboardEvent) => {
    const by = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (by === 0) return;
    event.preventDefault();
    event.stopPropagation();
    onSettle(moveDayEnd(hours, end, hour + by), false);
  };
  const label =
    end === "morning"
      ? intl.formatMessage({ id: "schedule.calendar.morning", defaultMessage: "Start of the day" })
      : intl.formatMessage({ id: "schedule.calendar.evening", defaultMessage: "End of the day" });
  return (
    <NodexTooltip
      side="right"
      delay={TIP_DELAY}
      disabled={held}
      tooltipContent={intl.formatMessage({
        id: "schedule.calendar.moveNight",
        defaultMessage: "Drag to change the hours that fold away",
      })}
    >
      <div
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-orientation="vertical"
        aria-valuemin={end === "morning" ? 0 : hours.morning}
        aria-valuemax={end === "morning" ? hours.evening : 24}
        aria-valuenow={hour}
        aria-valuetext={formatTime(intl, hour * 60)}
        onPointerDown={press}
        onKeyDown={step}
        className={cn(
          "group/end absolute inset-x-0 z-10 flex h-3 cursor-ns-resize touch-none items-center pl-1 outline-hidden",
          "opacity-0 group-hover/gutter:opacity-100 focus-visible:opacity-100",
          held && "opacity-100",
        )}
        style={{ top: Math.min(axis.height - 12, Math.max(0, topOf(axis, hour * 60) - 6)) }}
      >
        <span
          className={cn(
            "h-1 w-2 rounded-full",
            held
              ? "bg-text-info"
              : "bg-token-foreground/30 group-hover/end:bg-token-foreground/60 group-focus-visible/end:bg-text-info",
          )}
        />
      </div>
    </NodexTooltip>
  );
}

/** The names of the hours, and the two ends of the night with what folds and moves them. */
export function HourGutter({
  axis,
  hours,
  now,
  held,
  className,
  onFold,
  onHold,
  onSettle,
}: {
  readonly axis: DayAxis;
  readonly hours: DayHours;
  /** The minute of the day it is, or `null` when that day is not shown. */
  readonly now: number | null;
  /** Whether an end of the day is being dragged. */
  readonly held: boolean;
  readonly className?: string;
  /** Folds or opens both ends of the night. The pressed one stays where it is. */
  readonly onFold: (folded: boolean, pressed: Stretch) => void;
  readonly onHold: (hours: DayHours | null) => void;
  readonly onSettle: (hours: DayHours, folded: boolean) => void;
}) {
  const intl = useIntl();
  const folded = axis.folds.length > 0;
  const nowTop = now === null ? null : topOf(axis, now);
  const crowded = (top: number) => nowTop !== null && Math.abs(top - nowTop) < CROWDED;
  return (
    <div className={cn("group/gutter relative", className)}>
      {nightOf(hours).map((night) => {
        const top = topOf(axis, night.from);
        const height = topOf(axis, night.to) - top;
        const label = nightLabel(intl, night, folded);
        return (
          <NodexTooltip
            key={night.from === 0 ? "morning" : "evening"}
            side="right"
            delay={TIP_DELAY}
            disabled={held}
            tooltipContent={label}
          >
            <button
              type="button"
              aria-expanded={!folded}
              aria-label={label}
              onClick={() => onFold(!folded, night)}
              className={cn(
                "absolute inset-x-0 flex cursor-interaction items-center justify-end pr-2 outline-hidden",
                "text-token-description-foreground hover:text-token-foreground focus-visible:ring-2 focus-visible:ring-token-focus-border focus-visible:ring-inset",
                folded
                  ? "hover:bg-token-foreground/5"
                  : "group-hover/gutter:bg-token-foreground/4 hover:bg-token-foreground/7",
                held && "bg-token-foreground/7",
              )}
              style={{ top, height }}
            >
              {folded && !crowded(top + height / 2) ? (
                <span aria-hidden="true" className="flex flex-col items-center">
                  <ChevronDownIcon className="size-2.5 rotate-180" />
                  <ChevronDownIcon className="-mt-0.5 size-2.5" />
                </span>
              ) : null}
            </button>
          </NodexTooltip>
        );
      })}
      {HOURS.map((hour) => {
        const minute = hour * 60;
        const top = topOf(axis, minute);
        if (minute < axis.open.from || minute > axis.open.to || crowded(top)) return null;
        return (
          <span
            key={hour}
            className={cn(
              "pointer-events-none absolute right-2 -translate-y-1/2 text-[11px] tabular-nums text-token-description-foreground",
              held &&
                (hour === hours.morning || hour === hours.evening) &&
                "font-medium text-token-foreground",
            )}
            style={{ top }}
          >
            {formatTime(intl, minute)}
          </span>
        );
      })}
      {now !== null && nowTop !== null ? (
        <span
          className={cn(
            "pointer-events-none absolute right-1.5 text-[11px] whitespace-nowrap tabular-nums text-danger",
            nowTop >= 8 && "-translate-y-1/2",
          )}
          style={{ top: nowTop }}
        >
          {formatClock(intl, now)}
        </span>
      ) : null}
      {folded
        ? null
        : (["morning", "evening"] as const).map((end) => (
            <DayEnd
              key={end}
              end={end}
              hours={hours}
              axis={axis}
              held={held}
              onChange={onHold}
              onSettle={onSettle}
            />
          ))}
    </div>
  );
}
