import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { FlagIcon, RepeatIcon } from "@/components/shared/icons";
import { useIntl } from "@/lib/i18n";
import { StatusIcon } from "@/lib/status-presentation";
import { cn } from "@/lib/utils";
import { isDayOnly } from "../../../../shared/date-value";
import { DAY_MINUTES, isAllDaySlot, slotEnd, slotStart } from "../../../../shared/page-schedule";
import { formatDue, formatSlot, formatTime, formatTimeRange } from "../schedule-format";
import type { DragSubject } from "./calendar-drop";
import { calendarHint } from "./calendar-hint";
import { blockText, type BlockText } from "./day-axis";
import { isEditableItem, isPastDue, isSuggestedItem, type CalendarItem } from "./calendar-model";

/** What an item can ask of the calendar it is drawn on. */
export interface CalendarItemHandlers {
  readonly begin: (event: PointerEvent, subject: DragSubject) => void;
  readonly open: (item: CalendarItem, event: MouseEvent | KeyboardEvent) => void;
  readonly toggleDone: (item: CalendarItem) => void;
  readonly keyDown: (item: CalendarItem, event: KeyboardEvent) => void;
}

/** `block` fills its time; `bar` lies over days; `line` is timed work in a month cell. */
export type CalendarItemShape = "block" | "bar" | "line";

const DEFAULT_COLOR = "var(--color-chart-blue)";
export const itemColorStyle = (color: string | null): CSSProperties =>
  ({ "--calendar-item": color ?? DEFAULT_COLOR }) as CSSProperties;

/** The text a block has room for, with corners that leave a short one its shape. */
export const blockTextStyle = ({ fontSize, lineHeight }: BlockText): CSSProperties =>
  ({
    fontSize,
    lineHeight: `${lineHeight}px`,
    "--block-corner": fontSize < 12 ? "var(--radius-2xs)" : "var(--radius-xs)",
  }) as CSSProperties;

/** Opaque, so the hour lines pass behind the text. */
const EVENT =
  "bg-[color-mix(in_oklab,var(--color-token-foreground)_5%,var(--color-token-main-surface-primary))] text-token-text-secondary hover:bg-[color-mix(in_oklab,var(--color-token-foreground)_9%,var(--color-token-main-surface-primary))]";
const TINTED =
  "bg-[color-mix(in_oklab,var(--calendar-item)_18%,var(--color-token-main-surface-primary))] text-[color-mix(in_oklab,var(--calendar-item)_42%,var(--color-token-foreground))] hover:bg-[color-mix(in_oklab,var(--calendar-item)_25%,var(--color-token-main-surface-primary))]";
const TINTED_DONE =
  "bg-[color-mix(in_oklab,var(--calendar-item)_9%,var(--color-token-main-surface-primary))] text-token-description-foreground hover:bg-[color-mix(in_oklab,var(--calendar-item)_14%,var(--color-token-main-surface-primary))]";

/** Not part of the plan yet, so it is an outline of what the plan could be. */
const SUGGESTED =
  "border border-dashed border-[color-mix(in_oklab,var(--calendar-item)_70%,transparent)] bg-[color-mix(in_oklab,var(--calendar-item)_6%,var(--color-token-main-surface-primary))] text-[color-mix(in_oklab,var(--calendar-item)_42%,var(--color-token-foreground))] hover:bg-[color-mix(in_oklab,var(--calendar-item)_12%,var(--color-token-main-surface-primary))]";

/** Marks run with the words, so every line after the first has the whole width. */
const INLINE_MARK = "mr-[0.3em] shrink-0 align-[-0.13em]";

const MARK_COLOR =
  "text-[color-mix(in_oklab,var(--calendar-item)_85%,var(--color-token-foreground))]";

/** A flag that points at the day something is due. */
function FlagMark() {
  return <FlagIcon className={cn(INLINE_MARK, "inline-block size-[1em] text-danger")} />;
}

function Mark({
  item,
  onToggle,
}: {
  readonly item: CalendarItem;
  readonly onToggle: (() => void) | null;
}) {
  const intl = useIntl();
  if (item.kind === "event") return null;
  if (item.kind === "date" && item.marker) return <FlagMark />;
  const status = item.done ? "done" : item.page.status === "done" ? "plan" : item.page.status;
  const glyph =
    status || item.done ? <StatusIcon statusId={status} className="size-[1em]" /> : null;
  const place = cn(INLINE_MARK, MARK_COLOR, "inline-flex");
  if (!onToggle) return glyph && <span className={place}>{glyph}</span>;
  return (
    <button
      type="button"
      role="checkbox"
      tabIndex={-1}
      aria-checked={item.done}
      aria-label={intl.formatMessage(
        { id: "schedule.calendar.markDone", defaultMessage: "Done: {title}" },
        { title: item.title },
      )}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className={cn(
        place,
        "relative rounded-full before:absolute before:-inset-1 before:rounded-full hover:before:bg-token-foreground/10",
      )}
    >
      {glyph ?? (
        <span className="size-[1em] rounded-full border-[1.5px] border-current opacity-60" />
      )}
    </button>
  );
}

/** One item, wherever a calendar draws it. Its position comes from the grid it is in. */
export function CalendarItemView({
  item,
  shape,
  handlers,
  selected,
  faded,
  height = 0,
  roundedStart = true,
  roundedEnd = true,
  style,
}: {
  readonly item: CalendarItem;
  readonly shape: CalendarItemShape;
  readonly handlers: CalendarItemHandlers;
  readonly selected: boolean;
  /** The place a drag is leaving. */
  readonly faded: boolean;
  /** What a block has room for. Everything else is one line. */
  readonly height?: number;
  readonly roundedStart?: boolean;
  readonly roundedEnd?: boolean;
  readonly style?: CSSProperties;
}) {
  const intl = useIntl();
  const { slot } = item;
  const timed = !isAllDaySlot(slot);
  const editable = isEditableItem(item);
  const marker = item.kind === "date" && item.marker;
  const text = blockText(shape === "block" ? height : 0);
  const { lines, lineHeight } = text;
  const single = lines < 2;
  const late = item.kind === "occurrence" && !item.done && isPastDue(item.page, slot);
  const lateText = late
    ? intl.formatMessage({ id: "schedule.calendar.afterDue", defaultMessage: "After its due date" })
    : null;
  const quiet = marker || shape === "line";
  const suggested = isSuggestedItem(item);
  const suggestedText = suggested
    ? intl.formatMessage({ id: "schedule.suggestion.title", defaultMessage: "Suggested" })
    : null;
  const said = [
    item.title,
    marker ? formatDue(intl, slotStart(slot) / DAY_MINUTES) : formatSlot(intl, slot),
    suggestedText,
    lateText,
  ].filter((words) => words !== null);
  const resizable = editable && !marker && !(item.kind === "date" && isDayOnly(item.propertyId));
  const time = timed
    ? single
      ? formatTime(intl, slotStart(slot))
      : formatTimeRange(intl, slotStart(slot), slotEnd(slot))
    : null;
  const details = [time, suggestedText, item.kind === "event" ? item.location : null].filter(
    (detail): detail is string => Boolean(detail),
  );
  const title = (
    <>
      {/* Side by side in a narrow day, the words matter more. */}
      <span className={cn(shape === "block" && "hidden @min-[3.5rem]/item:inline")}>
        <Mark
          item={item}
          onToggle={
            item.kind === "occurrence" && !item.pending && !suggested
              ? () => handlers.toggleDone(item)
              : null
          }
        />
      </span>
      {/* The flag of the due date it comes after: a narrow block has no room to say so in words. */}
      {lateText ? <FlagMark /> : null}
      <span className={cn(item.done && "line-through decoration-1")}>{item.title}</span>
    </>
  );
  const handle = (edge: "resize-start" | "resize-end", className: string) => (
    <span
      aria-hidden="true"
      onPointerDown={(event) => {
        event.stopPropagation();
        if (editable) handlers.begin(event, { kind: edge, item });
      }}
      className={cn("absolute touch-none", className)}
    />
  );
  return (
    <div
      role="button"
      tabIndex={0}
      data-calendar-item={item.id}
      data-database-view-page-id={item.kind === "event" ? undefined : item.page.page_id}
      aria-label={said.join(", ")}
      {...calendarHint(said)}
      onPointerDown={(event) => {
        if (event.button === 0) event.currentTarget.focus();
        if (editable) handlers.begin(event, { kind: "move", item });
      }}
      onClick={(event) => {
        event.stopPropagation();
        handlers.open(item, event);
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => handlers.keyDown(item, event)}
      style={{
        ...itemColorStyle(item.kind === "event" ? (item.color ?? "gray") : item.color),
        ...(shape === "block" ? blockTextStyle(text) : {}),
        ...style,
      }}
      className={cn(
        "group/item @container/item pointer-events-auto absolute flex touch-none overflow-hidden text-left text-xs/4 outline-hidden select-none",
        "focus-visible:ring-2 focus-visible:ring-token-focus-border",
        shape === "block" ? "px-1" : "px-1.5",
        single ? "items-center gap-1" : "flex-col py-[3px]",
        // The outline takes a pixel of the same room.
        suggested && (shape === "block" ? "px-[3px]" : "px-[5px]"),
        suggested && !single && "py-[2px]",
        item.kind === "event" && "pl-[7px]",
        roundedStart && (shape === "block" ? "rounded-t-(--block-corner)" : "rounded-l-xs"),
        roundedEnd && (shape === "block" ? "rounded-b-(--block-corner)" : "rounded-r-xs"),
        shape === "block" && "shadow-[0_0_0_1px_var(--color-token-main-surface-primary)]",
        suggested
          ? SUGGESTED
          : quiet
            ? cn(
                "hover:bg-token-list-hover-background",
                item.done ? "text-token-description-foreground" : "text-token-foreground",
              )
            : item.kind === "event"
              ? EVENT
              : item.done
                ? TINTED_DONE
                : TINTED,
        selected && "z-10 ring-2 ring-(--calendar-item) ring-inset",
        faded && "opacity-40",
      )}
    >
      {item.kind === "event" ? (
        <span
          aria-hidden="true"
          className={cn(
            "absolute left-0 w-[3px] bg-(--calendar-item)",
            shape === "line" ? "inset-y-[3px] rounded-full" : "inset-y-0",
          )}
        />
      ) : null}
      {single ? (
        <>
          <span className={cn("min-w-0 flex-1 truncate font-medium", quiet && "font-normal")}>
            {title}
          </span>
          {time ? (
            <span className="hidden shrink-0 text-[0.92em] opacity-75 @min-[7rem]/item:inline">
              {time}
            </span>
          ) : null}
        </>
      ) : (
        <div className="flex flex-col overflow-hidden" style={{ maxHeight: lines * lineHeight }}>
          <span
            className="line-clamp-(--lines) shrink-0 font-medium wrap-anywhere hyphens-auto"
            style={{ "--lines": lines } as CSSProperties}
          >
            {title}
          </span>
          {details.map((detail) => (
            <span key={detail} className="shrink-0 truncate text-[0.92em] opacity-75">
              {detail}
              {detail === time && item.kind === "occurrence" && item.repeating ? (
                <RepeatIcon className="ml-[0.3em] inline-block size-[1em] align-[-0.13em]" />
              ) : null}
            </span>
          ))}
        </div>
      )}
      {resizable && shape === "block" ? (
        <>
          {roundedStart ? handle("resize-start", "inset-x-0 top-0 h-1.5 cursor-ns-resize") : null}
          {roundedEnd ? handle("resize-end", "inset-x-0 bottom-0 h-1.5 cursor-ns-resize") : null}
        </>
      ) : null}
      {resizable && shape === "bar" && !timed ? (
        <>
          {roundedStart ? handle("resize-start", "inset-y-0 left-0 w-1.5 cursor-ew-resize") : null}
          {roundedEnd ? handle("resize-end", "inset-y-0 right-0 w-1.5 cursor-ew-resize") : null}
        </>
      ) : null}
    </div>
  );
}
