import {
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { useIntl } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  DAY_MINUTES,
  instantOf,
  isAllDaySlot,
  slotEnd,
  slotStart,
  weekdayOf,
} from "../../../../shared/page-schedule";
import { formatDuration, formatHours, formatTimeRange, formatWeekday } from "../schedule-format";
import { lunarDay } from "../lunar-day";
import {
  blockTextStyle,
  CalendarItemView,
  itemColorStyle,
  type CalendarItemHandlers,
} from "./calendar-item";
import { SNAP_MINUTES, type DragSubject } from "./calendar-drop";
import { calendarHint } from "./calendar-hint";
import {
  barLanes,
  dayOf,
  isBarItem,
  isWeekend,
  minuteOf,
  plannedMinutes,
  timeBlocks,
  type CalendarItem,
} from "./calendar-model";
import { AgentRuns, runsWidth, type AgentRun } from "./agent-runs";
import {
  blockText,
  dayAxis,
  foldOf,
  heightOf,
  HOUR,
  minuteAt,
  nightOf,
  topOf,
  type DayAxis,
  type DayHours,
} from "./day-axis";
import { HourGutter, nightLabel } from "./hour-gutter";
import { setNightHours, useNightHours } from "./night-hours";
import {
  calendarZone,
  draggedItemId,
  openedFold,
  useDragFact,
  wholeDrag,
  zoneAt,
  type CalendarDragState,
} from "./use-calendar-drag";

const LANE = 22;
const GUTTER = "w-14";
/** Where a day starts to look full. */
const FULL_DAY_MINUTES = 8 * 60;

/** The line at the end of every hour. */
const HOUR_LINE = "color-mix(in oklab, var(--color-token-foreground) 7%, transparent)";
const HOUR_LINES = `repeating-linear-gradient(to bottom, transparent 0 ${HOUR - 1}px, ${HOUR_LINE} ${HOUR - 1}px ${HOUR}px)`;

/** What a grid needs beyond its items, the same for hours and for months. */
export interface CalendarGridProps {
  readonly days: readonly number[];
  readonly items: readonly CalendarItem[];
  readonly handlers: CalendarItemHandlers;
  readonly drag: CalendarDragState;
  readonly selectedId: string | null;
  /** The new Page being written, drawn where it will be. */
  readonly draft: CalendarItem | null;
  /** The color of what is dragged, which it keeps where it lands. */
  readonly colorOfDrag: (subject: DragSubject) => string | null;
  readonly now: number;
  /** Names each day in the traditional Chinese calendar too. */
  readonly lunar: boolean;
  readonly beginNew: (event: PointerEvent, subject: DragSubject) => void;
  readonly createAt: (event: MouseEvent, slotStart: number, allDay: boolean) => void;
  readonly showDay: (day: number) => void;
}

/** Marks the days a drag would cover, in the rows that show days as a whole. */
export function DragTarget({
  drag: state,
  days,
  className,
}: {
  readonly drag: CalendarDragState;
  readonly days: readonly number[];
  readonly className: string;
}) {
  const drag = useDragFact(state, wholeDrag);
  if (drag?.target?.kind !== "slot" || (drag.timed && !isAllDaySlot(drag.target.slot))) return null;
  const { slot } = drag.target;
  const first = dayOf(slotStart(slot));
  const last = isAllDaySlot(slot) ? dayOf(slotEnd(slot) - 1) : first;
  const covered = days.flatMap((day, index) => (day >= first && day <= last ? [index] : []));
  if (covered.length === 0) return null;
  const share = 100 / days.length;
  return (
    <span
      className={cn("pointer-events-none absolute", className)}
      style={{ left: `${covered[0]! * share}%`, width: `${covered.length * share}%` }}
    />
  );
}

function DayHeading({
  day,
  now,
  lunar,
  minutes,
  onSelect,
}: {
  readonly day: number;
  readonly now: number;
  readonly lunar: boolean;
  readonly minutes: number;
  readonly onSelect: () => void;
}) {
  const intl = useIntl();
  const isToday = day === dayOf(now);
  const planned = minutes > 0 ? formatDuration(intl, minutes) : null;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={isToday ? "date" : undefined}
      aria-label={intl.formatDate(instantOf(day * DAY_MINUTES), {
        weekday: "long",
        month: "long",
        day: "numeric",
      })}
      className="@container/heading flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden px-2 pt-1 pb-1.5 text-left whitespace-nowrap outline-hidden hover:bg-token-foreground/3 focus-visible:bg-token-foreground/5"
    >
      <span
        className={cn(
          "text-base/6 tabular-nums",
          isToday
            ? "-ml-1 rounded-md bg-info-solid px-1 font-medium text-(--app-color-text-on-accent)"
            : isWeekend(day)
              ? "text-token-text-secondary"
              : "text-token-foreground",
        )}
      >
        {instantOf(day * DAY_MINUTES).getDate()}
      </span>
      <span className="text-xs text-token-description-foreground">
        {formatWeekday(intl, weekdayOf(day))}
        {lunar ? <span className="ml-1.5 opacity-70">{lunarDay(day)}</span> : null}
      </span>
      {planned ? (
        <span
          {...calendarHint([
            intl.formatMessage(
              { id: "schedule.calendar.planned", defaultMessage: "{duration} planned" },
              { duration: planned },
            ),
          ])}
          className={cn(
            "ml-auto hidden text-[11px]",
            lunar ? "@min-[128px]/heading:inline" : "@min-[80px]/heading:inline",
            minutes > FULL_DAY_MINUTES ? "text-warning" : "text-token-description-foreground",
          )}
        >
          {formatHours(intl, minutes)}
        </span>
      ) : null}
    </button>
  );
}

function DayRow({
  days,
  items,
  handlers,
  drag,
  selectedId,
  draft,
  beginNew,
  createAt,
}: CalendarGridProps) {
  const intl = useIntl();
  const bars = barLanes(draft && isBarItem(draft) ? [...items, draft] : items, days);
  const lanes = Math.max(1, ...bars.map((bar) => bar.lane + 1));
  const dragged = useDragFact(drag, draggedItemId);
  const share = 100 / days.length;
  return (
    <div className="flex border-t-[0.5px] border-token-border">
      <span
        className={cn(
          GUTTER,
          "shrink-0 pt-1 pr-2 text-right text-[11px]/5 text-token-description-foreground",
        )}
      >
        {intl.formatMessage({ id: "schedule.calendar.allDay", defaultMessage: "All day" })}
      </span>
      <div
        {...calendarZone("all-day", days)}
        onPointerDown={(event) => {
          const zone = zoneAt(event.clientX, event.clientY);
          if (zone?.kind === "all-day")
            beginNew(event, { kind: "new", anchor: zone.day, allDay: true });
        }}
        onDoubleClick={(event) => {
          const zone = zoneAt(event.clientX, event.clientY);
          if (zone?.kind === "all-day") createAt(event, zone.day * DAY_MINUTES, true);
        }}
        className="relative max-h-[154px] min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
      >
        <div className="pointer-events-none relative" style={{ height: lanes * LANE + 6 }}>
          {days.map((day, index) => (
            <span
              key={day}
              className="absolute inset-y-0 border-l-[0.5px] border-token-border"
              style={{ left: `${index * share}%` }}
            />
          ))}
          <DragTarget
            drag={drag}
            days={days}
            className="inset-y-0.5 rounded-xs bg-token-foreground/8"
          />
          {bars.map((bar) => (
            <CalendarItemView
              key={bar.item.id}
              item={bar.item}
              shape="bar"
              handlers={handlers}
              selected={bar.item.id === selectedId}
              faded={bar.item.id === dragged}
              roundedStart={!bar.continuesBefore}
              roundedEnd={!bar.continuesAfter}
              style={{
                left: `calc(${bar.from * share}% + 2px)`,
                width: `calc(${(bar.to - bar.from + 1) * share}% - 4px)`,
                top: 3 + bar.lane * LANE,
                height: LANE - 2,
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

/** Where a drag over the hours would land, drawn at that time across the whole day. */
function TimePreview({
  drag: state,
  colorOfDrag,
  day,
  axis,
}: Pick<CalendarGridProps, "drag" | "colorOfDrag"> & {
  readonly day: number;
  readonly axis: DayAxis;
}) {
  const intl = useIntl();
  const drag = useDragFact(state, wholeDrag);
  if (drag?.target?.kind !== "slot" || !drag.timed || isAllDaySlot(drag.target.slot)) return null;
  const { slot } = drag.target;
  const start = slotStart(slot) - day * DAY_MINUTES;
  const end = start + slot.length;
  if (start >= DAY_MINUTES || end <= 0) return null;
  const { subject } = drag;
  const title =
    subject.kind === "new"
      ? intl.formatMessage({ id: "schedule.calendar.newPage", defaultMessage: "New Page" })
      : subject.kind === "page"
        ? subject.page.title
        : subject.item.title;
  const piece = { from: Math.max(0, start), to: Math.min(DAY_MINUTES, end) };
  // Somewhere in a fold is all that can be shown of a time in it.
  const span = foldOf(axis, piece) ?? {
    from: Math.max(axis.open.from, piece.from),
    to: Math.min(axis.open.to, piece.to),
  };
  const height = heightOf(axis, span);
  const text = blockText(height);
  const single = text.lines < 2;
  const time = formatTimeRange(intl, slotStart(slot), slotEnd(slot));
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-0.5 z-20 flex overflow-hidden rounded-(--block-corner) px-1 shadow-lg",
        "bg-[color-mix(in_oklab,var(--calendar-item)_24%,var(--color-token-main-surface-primary))] text-[color-mix(in_oklab,var(--calendar-item)_42%,var(--color-token-foreground))]",
        single ? "items-center gap-1.5" : "flex-col py-[3px]",
      )}
      style={{
        ...itemColorStyle(colorOfDrag(subject)),
        ...blockTextStyle(text),
        top: topOf(axis, span.from),
        height,
      }}
    >
      <span className={cn("truncate font-medium", !single && "shrink-0")}>{title}</span>
      <span className="shrink-0 truncate text-[0.92em] tabular-nums opacity-80">{time}</span>
      {drag.copy && !single ? (
        <span className="truncate text-[0.92em] opacity-80">
          {intl.formatMessage({
            id: "schedule.calendar.anotherTime",
            defaultMessage: "One more time",
          })}
        </span>
      ) : null}
    </div>
  );
}

/** The times of one day. */
function DayBlocks({
  day,
  axis,
  items,
  handlers,
  drag,
  selectedId,
}: Pick<CalendarGridProps, "items" | "handlers" | "drag" | "selectedId"> & {
  readonly day: number;
  readonly axis: DayAxis;
}) {
  const dragged = useDragFact(drag, draggedItemId);
  return timeBlocks(items, day, axis).map((block) => (
    <CalendarItemView
      key={block.item.id}
      item={block.item}
      shape="block"
      handlers={handlers}
      selected={block.item.id === selectedId}
      faded={block.item.id === dragged}
      height={block.height}
      roundedStart={!block.continuesBefore}
      roundedEnd={!block.continuesAfter}
      style={{
        top: block.top,
        height: block.height,
        left: `${block.left}%`,
        width: `${block.width}%`,
      }}
    />
  ));
}

/**
 * The day's axis with its night open or folded, and whatever must stay where it is on screen while
 * that changes: the hour at the top, unless `hold` names another.
 */
function useNightAxis(
  scrollRef: RefObject<HTMLDivElement | null>,
  night: DayHours & { readonly folded: boolean },
  opened: number | null,
) {
  const { morning, evening } = night;
  const axis = dayAxis(night.folded && opened === null ? { morning, evening } : null);
  const drawnRef = useRef(axis);
  const holdRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    const drawn = drawnRef.current;
    const hours = scrollRef.current;
    drawnRef.current = axis;
    if (!hours || drawn === axis) return;
    const minute = opened ?? holdRef.current ?? minuteAt(drawn, hours.scrollTop);
    holdRef.current = null;
    hours.scrollTop += topOf(axis, minute) - topOf(drawn, minute);
  }, [axis, opened, scrollRef]);
  const hold = (minute: number) => (holdRef.current = minute);
  return [axis, hold] as const;
}

/** Days side by side with their hours: one day, three days or a week. */
export function TimeGrid({
  scrollRef,
  runs,
  onOpenRun,
  ...props
}: CalendarGridProps & {
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly runs: readonly AgentRun[];
  readonly onOpenRun: (run: AgentRun) => void;
}) {
  const {
    days,
    items,
    handlers,
    drag,
    selectedId,
    draft,
    colorOfDrag,
    now,
    beginNew,
    createAt,
    showDay,
  } = props;
  const intl = useIntl();
  const today = dayOf(now);
  const nowMinute = minuteOf(now);
  const withDraft = draft ? [...items, draft] : items;
  const barItems = items.filter(isBarItem);
  const night = useNightHours();
  const [axis, hold] = useNightAxis(scrollRef, night, useDragFact(drag, openedFold));
  /** The day as a drag of one of its ends has it so far. */
  const [held, setHeld] = useState<DayHours | null>(null);
  const openedAtRef = useRef(-Infinity);
  const folded = axis.folds.length > 0;
  // The hours open where the day is, not at midnight.
  useLayoutEffect(() => {
    const hours = scrollRef.current;
    if (!hours) return;
    const place = (): boolean => {
      if (hours.clientHeight === 0) return false;
      // Two hours of what just passed stay in view above the present. In the small hours, the day
      // that lies ahead matters more than the present.
      const small = nowMinute < 5 * 60;
      const first = topOf(axis, days.includes(today) && !small ? nowMinute - 120 : 8 * 60);
      // Clear of the head, so the first hour can be read.
      hours.scrollTop = first - 12;
      return true;
    };
    if (place()) return;
    // A calendar can be made before it is on screen, where nothing scrolls yet.
    const shown = new ResizeObserver(() => {
      if (place()) shown.disconnect();
    });
    shown.observe(hours);
    return () => shown.disconnect();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- only the first look is placed; a person's own scrolling stays.
  }, []);
  return (
    <div
      ref={scrollRef}
      data-calendar-hours
      className="relative min-h-0 flex-1 overflow-auto overscroll-contain [overflow-anchor:none] [scrollbar-gutter:stable]"
    >
      <div style={{ minWidth: 56 + days.length * 64 }}>
        <div
          data-calendar-head
          // One pixel further up, so no hour shows through where the edge falls between two pixels.
          className="sticky -top-px z-30 -mt-px border-b-[0.5px] border-token-border bg-token-main-surface-primary pt-px"
        >
          <div className="flex">
            <span className={cn(GUTTER, "shrink-0")} />
            {days.map((day) => (
              <DayHeading
                key={day}
                day={day}
                now={now}
                lunar={props.lunar}
                minutes={plannedMinutes(items, day)}
                onSelect={() => showDay(day)}
              />
            ))}
          </div>
          <DayRow {...props} items={barItems} />
        </div>
        <div
          className="relative box-content flex pb-[var(--right-panel-composer-overlay-reserve,0px)]"
          style={{ height: axis.height }}
        >
          <HourGutter
            axis={axis}
            hours={held ?? night}
            now={days.includes(today) ? nowMinute : null}
            held={held !== null}
            className={cn(GUTTER, "shrink-0")}
            onFold={(fold, pressed) => {
              hold(pressed.from);
              setNightHours({ folded: fold });
            }}
            onHold={setHeld}
            onSettle={({ morning, evening }, fold) => {
              hold((morning === night.morning ? evening : morning) * 60);
              setNightHours({ morning, evening, folded: fold });
            }}
          />
          <div
            {...calendarZone("time", days, folded ? night : null)}
            onPointerDown={(event) => {
              const zone = zoneAt(event.clientX, event.clientY);
              if (zone?.kind !== "time") return;
              const minute = Math.floor(zone.minute / SNAP_MINUTES) * SNAP_MINUTES;
              beginNew(event, {
                kind: "new",
                anchor: zone.day * DAY_MINUTES + minute,
                allDay: false,
              });
            }}
            onClick={(event) => {
              const zone = zoneAt(event.clientX, event.clientY);
              if (zone?.kind !== "folded") return;
              openedAtRef.current = event.timeStamp;
              hold(zone.fold.from);
              setNightHours({ folded: false });
            }}
            onDoubleClick={(event) => {
              const zone = zoneAt(event.clientX, event.clientY);
              // The second press of two that opened the night lands on an hour nobody chose.
              if (zone?.kind !== "time" || event.timeStamp - openedAtRef.current < 1000) return;
              const minute = Math.floor(zone.minute / 30) * 30;
              createAt(event, zone.day * DAY_MINUTES + minute, false);
            }}
            className="relative flex min-w-0 flex-1"
          >
            <span
              className="pointer-events-none absolute inset-x-0"
              style={{
                top: topOf(axis, axis.open.from),
                height: topOf(axis, axis.open.to) - topOf(axis, axis.open.from),
                backgroundImage: HOUR_LINES,
              }}
            />
            {days.map((day) => {
              const dayRuns = runs.filter(
                (run) => run.start < (day + 1) * DAY_MINUTES && run.end > day * DAY_MINUTES,
              );
              return (
                <div
                  key={day}
                  className={cn(
                    "relative min-w-0 flex-1 border-l-[0.5px] border-token-border",
                    isWeekend(day) && "bg-token-foreground/[0.018]",
                  )}
                >
                  {(held ? nightOf(held) : axis.folds).map(({ from, to }) => (
                    <span
                      key={from === 0 ? "morning" : "evening"}
                      {...(held ? {} : calendarHint([nightLabel(intl, { from, to }, true)]))}
                      className={cn(
                        "absolute inset-x-0 bg-token-foreground/[0.035]",
                        held ? "pointer-events-none" : "cursor-interaction",
                      )}
                      style={{
                        top: topOf(axis, from),
                        height: topOf(axis, to) - topOf(axis, from),
                        boxShadow: from === 0 ? `inset 0 -1px ${HOUR_LINE}` : undefined,
                      }}
                    />
                  ))}
                  {dayRuns.length > 0 ? (
                    <AgentRuns
                      runs={dayRuns}
                      day={day}
                      axis={axis}
                      wide={days.length === 1}
                      onOpen={onOpenRun}
                    />
                  ) : null}
                  <div
                    // Empty time beneath the blocks belongs to the day.
                    className="pointer-events-none absolute inset-y-0 right-1"
                    style={{ left: runsWidth(dayRuns, days.length === 1) }}
                  >
                    <DayBlocks
                      day={day}
                      axis={axis}
                      items={withDraft}
                      handlers={handlers}
                      drag={drag}
                      selectedId={selectedId}
                    />
                    <TimePreview drag={drag} colorOfDrag={colorOfDrag} day={day} axis={axis} />
                  </div>
                  {day === today ? (
                    <span
                      className="pointer-events-none absolute inset-x-0 z-10 h-0 border-t-[1.5px] border-text-danger before:absolute before:-top-[4.5px] before:-left-1 before:size-[7.5px] before:rounded-full before:bg-text-danger"
                      style={{ top: topOf(axis, nowMinute) }}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
