import { useLayoutEffect, useRef, useState } from "react";
import { useIntl } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { DAY_MINUTES, instantOf, isAllDaySlot, weekdayOf } from "../../../../shared/page-schedule";
import { lunarDay } from "../lunar-day";
import { formatWeekday } from "../schedule-format";
import { CalendarItemView } from "./calendar-item";
import { barLanes, dayOf, firstDayOfMonth, isWeekend } from "./calendar-model";
import { DragTarget, type CalendarGridProps } from "./time-grid";
import { calendarZone, draggedItemId, useDragFact, zoneAt } from "./use-calendar-drag";

const LANE = 21;
const DATE_HEIGHT = 26;
const MIN_WEEK_HEIGHT = 104;

/** How many lanes a week can draw, which follows the height the month is given. */
function useWeekLanes(weeks: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [lanes, setLanes] = useState(4);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const week = Math.max(MIN_WEEK_HEIGHT, element.clientHeight / weeks);
      setLanes(Math.max(1, Math.floor((week - DATE_HEIGHT - 2) / LANE)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [weeks]);
  return { ref, lanes };
}

type MonthGridProps = CalendarGridProps & {
  /** A day of the month on screen; other months stay quiet around it. */
  readonly month: number;
};

function MonthWeek({
  week,
  lanes,
  items,
  handlers,
  drag,
  selectedId,
  draft,
  now,
  lunar,
  beginNew,
  createAt,
  showDay,
  month,
}: Omit<MonthGridProps, "days"> & {
  readonly week: readonly number[];
  readonly lanes: number;
}) {
  const intl = useIntl();
  const share = 100 / week.length;
  const thisMonth = firstDayOfMonth(month);
  const bars = barLanes(draft ? [...items, draft] : items, week);
  // The last lane gives way to "more" on days that need it.
  const hidden = week.map(
    (_, index) =>
      bars.filter((bar) => bar.lane >= lanes && bar.from <= index && bar.to >= index).length,
  );
  const capped = hidden.some((count) => count > 0) ? lanes - 1 : lanes;
  const more = week.map(
    (_, index) =>
      bars.filter((bar) => bar.lane >= capped && bar.from <= index && bar.to >= index).length,
  );
  const dragged = useDragFact(drag, draggedItemId);
  return (
    <div
      {...calendarZone("day", week)}
      onPointerDown={(event) => {
        const zone = zoneAt(event.clientX, event.clientY);
        if (zone?.kind === "day") beginNew(event, { kind: "new", anchor: zone.day, allDay: true });
      }}
      onDoubleClick={(event) => {
        const zone = zoneAt(event.clientX, event.clientY);
        if (zone?.kind === "day") createAt(event, zone.day * DAY_MINUTES, true);
      }}
      className="relative flex-1 border-b-[0.5px] border-token-border last:border-b-0"
      style={{ minHeight: MIN_WEEK_HEIGHT }}
    >
      {week.map((day, index) => {
        const date = instantOf(day * DAY_MINUTES);
        const first = date.getDate() === 1;
        const isToday = day === dayOf(now);
        return (
          <div
            key={day}
            className={cn(
              "pointer-events-none absolute inset-y-0 border-l-[0.5px] border-token-border px-1.5 pt-1",
              index === 0 && "border-l-0",
              isWeekend(day) && "bg-token-foreground/[0.018]",
            )}
            style={{ left: `${index * share}%`, width: `${share}%` }}
          >
            <button
              type="button"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => showDay(day)}
              aria-current={isToday ? "date" : undefined}
              aria-label={intl.formatDate(date, {
                weekday: "long",
                month: "long",
                day: "numeric",
              })}
              className={cn(
                "pointer-events-auto h-5 min-w-5 rounded-md px-1 text-xs/5 tabular-nums outline-hidden focus-visible:ring-2 focus-visible:ring-token-focus-border",
                isToday
                  ? "bg-info-solid font-medium text-(--app-color-text-on-accent)"
                  : firstDayOfMonth(day) === thisMonth
                    ? "text-token-foreground hover:bg-token-foreground/5"
                    : "text-token-description-foreground/70 hover:bg-token-foreground/5",
              )}
            >
              {first ? intl.formatDate(date, { month: "short", day: "numeric" }) : date.getDate()}
            </button>
            {lunar ? (
              <span className="ml-1 text-[11px] text-token-description-foreground/70">
                {lunarDay(day)}
              </span>
            ) : null}
            {more[index]! > 0 ? (
              <button
                type="button"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => showDay(day)}
                className="pointer-events-auto absolute left-1 rounded-md px-1.5 text-[11px]/5 text-token-description-foreground hover:bg-token-foreground/5 hover:text-token-foreground"
                style={{ top: DATE_HEIGHT + capped * LANE }}
              >
                {intl.formatMessage(
                  { id: "schedule.calendar.more", defaultMessage: "{count} more" },
                  { count: more[index]! },
                )}
              </button>
            ) : null}
          </div>
        );
      })}
      <DragTarget drag={drag} days={week} className="inset-y-0 bg-token-foreground/6" />
      {bars
        .filter((bar) => bar.lane < capped)
        .map((bar) => (
          <CalendarItemView
            key={bar.item.id}
            item={bar.item}
            shape={isAllDaySlot(bar.item.slot) || bar.to > bar.from ? "bar" : "line"}
            handlers={handlers}
            selected={bar.item.id === selectedId}
            faded={bar.item.id === dragged}
            roundedStart={!bar.continuesBefore}
            roundedEnd={!bar.continuesAfter}
            style={{
              left: `calc(${bar.from * share}% + 3px)`,
              width: `calc(${(bar.to - bar.from + 1) * share}% - 6px)`,
              top: DATE_HEIGHT + bar.lane * LANE,
              height: LANE - 2,
            }}
          />
        ))}
    </div>
  );
}

export function MonthGrid({ days, ...props }: MonthGridProps) {
  const intl = useIntl();
  const columns = days.findIndex(
    (day, index) => index > 0 && weekdayOf(day) === weekdayOf(days[0]!),
  );
  const perWeek = columns < 0 ? days.length : columns;
  const weeks = Array.from({ length: days.length / perWeek }, (_, index) =>
    days.slice(index * perWeek, (index + 1) * perWeek),
  );
  const { ref, lanes } = useWeekLanes(weeks.length);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex border-b-[0.5px] border-token-border pb-1">
        {weeks[0]!.map((day) => (
          <span
            key={day}
            className="flex-1 truncate px-2 text-xs text-token-description-foreground"
          >
            {formatWeekday(intl, weekdayOf(day))}
          </span>
        ))}
      </div>
      <div
        ref={ref}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-[var(--right-panel-composer-overlay-reserve,0px)]"
      >
        {weeks.map((week) => (
          <MonthWeek key={week[0]} {...props} week={week} lanes={lanes} />
        ))}
      </div>
    </div>
  );
}
