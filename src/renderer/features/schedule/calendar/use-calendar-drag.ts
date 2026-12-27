import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { startPointerDrag, type PointerDrag } from "@/lib/pointer-drag";
import { createValueStore, type ReadableStore } from "@/lib/value-store";
import { DAY_MINUTES, isAllDaySlot, sameSlot, slotStart } from "../../../../shared/page-schedule";
import {
  dropTarget,
  type DragSubject,
  type DropTarget,
  type DropZone,
  type Grab,
} from "./calendar-drop";
import { dayAxis, foldAt, minuteAt, type DayHours } from "./day-axis";
import { dayOf } from "./calendar-model";

/**
 * Marks an element as a place to drop, with the days it lies over from left to right and, for
 * hours, the day whose night is folded away in it.
 */
export const calendarZone = (
  kind: Exclude<DropZone["kind"], "folded">,
  days: readonly number[] = [],
  folded: DayHours | null = null,
) => ({
  "data-calendar-zone": kind,
  "data-calendar-days": days.join(","),
  "data-calendar-folded": folded ? `${folded.morning},${folded.evening}` : undefined,
});

export interface CalendarDrag {
  readonly subject: DragSubject;
  readonly target: DropTarget | null;
  /** Another time for the same Page instead of a move. */
  readonly copy: boolean;
  /** Over hours, where the time itself is drawn; elsewhere a label follows the pointer. */
  readonly timed: boolean;
  /** The first minute of the fold this drag rested on, which opened the night for it. */
  readonly opened: number | null;
}

/**
 * What is being dragged, outside React state: it changes with every step of the pointer, and only
 * what draws the drag follows it. The calendar beneath, with everything on it, stays as it is.
 */
export type CalendarDragState = ReadableStore<CalendarDrag | null>;

/** Follows one stable fact about a drag, or the drag itself. */
export const useDragFact = <Fact extends string | number | boolean | CalendarDrag | null>(
  state: CalendarDragState,
  fact: (drag: CalendarDrag | null) => Fact,
): Fact => useSyncExternalStore(state.subscribe, () => fact(state.get()));

export const wholeDrag = (drag: CalendarDrag | null): CalendarDrag | null => drag;

export const isDragging = (drag: CalendarDrag | null): boolean => drag !== null;

/** The item a drag is taking away from its place. */
export const draggedItemId = (drag: CalendarDrag | null): string | null =>
  drag && "item" in drag.subject && !drag.copy ? drag.subject.item.id : null;

/** The fold a drag has opened, if it has. */
export const openedFold = (drag: CalendarDrag | null): number | null => drag?.opened ?? null;

const ZONE_KINDS: ReadonlySet<string> = new Set(["time", "all-day", "day", "tray"]);
const MOVE_THRESHOLD = 4;
const SCROLL_EDGE = 32;
/** How long a drag stays at an edge before the hours scroll, so crossing it leaves them still. */
const SCROLL_AFTER_MS = 200;
/** How long a drag rests on folded hours before they open for it. */
const OPEN_AFTER_MS = 500;

const zoneElementAt = (x: number, y: number): HTMLElement | null =>
  document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-calendar-zone]") ?? null;

/** The zone under a point, measured from the element itself so scrolling needs no bookkeeping. */
export const zoneAt = (
  x: number,
  y: number,
  element: HTMLElement | null = zoneElementAt(x, y),
): DropZone | null => {
  const kind = element?.dataset.calendarZone;
  if (!element || !kind || !ZONE_KINDS.has(kind)) return null;
  if (kind === "tray") return { kind };
  const days = (element.dataset.calendarDays ?? "").split(",").map(Number);
  const box = element.getBoundingClientRect();
  const position = Math.floor(((x - box.left) / box.width) * days.length);
  const day = days[Math.min(days.length - 1, Math.max(0, position))]!;
  if (kind === "time") {
    const [morning, evening] = (element.dataset.calendarFolded ?? "").split(",").map(Number);
    const axis = dayAxis(evening ? { morning: morning!, evening } : null);
    const minute = minuteAt(axis, ((y - box.top) / box.height) * axis.height);
    const fold = foldAt(axis, minute);
    return fold ? { kind: "folded", day, fold } : { kind, day, minute };
  }
  return { kind: kind as "all-day" | "day", day };
};

const grabOf = (subject: DragSubject, zone: DropZone | null): Grab => {
  if (subject.kind !== "move" || !zone || zone.kind === "tray") return { minutes: 0, days: 0 };
  const start = slotStart(subject.item.slot);
  return {
    minutes:
      zone.kind === "time" && !isAllDaySlot(subject.item.slot)
        ? zone.day * DAY_MINUTES + zone.minute - start
        : 0,
    days: zone.day - dayOf(start),
  };
};

const sameTarget = (left: DropTarget | null, right: DropTarget | null): boolean =>
  left === right ||
  (left?.kind === "slot" && right?.kind === "slot"
    ? sameSlot(left.slot, right.slot)
    : left?.kind === right?.kind && left?.kind === "tray");

/**
 * One drag for everything a calendar moves: a time, either of its edges, a Page from the tray,
 * and a new stretch of empty time. State changes only when the outcome does; the label that
 * follows the pointer is moved directly.
 */
export function useCalendarDrag({
  scrollRef,
  onDrop,
}: {
  readonly scrollRef: RefObject<HTMLElement | null>;
  readonly onDrop: (subject: DragSubject, target: DropTarget, copy: boolean) => void;
}) {
  const [state] = useState(() => createValueStore<CalendarDrag | null>(null));
  const labelRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<PointerDrag | null>(null);
  const draggedRef = useRef(false);
  // Read when the drag ends, by when the calendar may have been drawn again.
  const dropRef = useRef(onDrop);
  useLayoutEffect(() => {
    dropRef.current = onDrop;
  });
  useEffect(() => () => activeRef.current?.dispose(), []);

  const begin = (press: ReactPointerEvent, subject: DragSubject): void => {
    // A press on an item or a button also reaches the empty time beneath, which leaves it alone.
    if (subject.kind === "new" && (press.target as Element).closest("button, [role='button']"))
      return;
    const from = { x: press.clientX, y: press.clientY };
    const grab = grabOf(subject, zoneAt(from.x, from.y));
    let at = from;
    let moved = false;
    let cancelled = false;
    let copying = press.altKey;
    let current: CalendarDrag | null = null;
    let frame = 0;
    let opened: number | null = null;
    let opening = 0;
    let stale = false;
    let edgeSince: number | null = null;
    // A zone outside the calendar, such as a day of the month beside it, shows the drag over it.
    let over: HTMLElement | null = null;
    const markOver = (element: HTMLElement | null) => {
      if (over === element) return;
      if (over) delete over.dataset.calendarOver;
      over = element;
      if (over) over.dataset.calendarOver = "true";
    };

    const update = () => {
      const element = zoneElementAt(at.x, at.y);
      const zone = zoneAt(at.x, at.y, element);
      const kept = subject.kind === "new" ? (current?.target ?? null) : null;
      const landing = zone && dropTarget(subject, zone, grab);
      markOver(landing ? element : null);
      const target = landing ?? kept;
      const copy =
        copying &&
        subject.kind === "move" &&
        subject.item.kind === "occurrence" &&
        target?.kind === "slot";
      const timed =
        zone?.kind === "time" ||
        zone?.kind === "folded" ||
        subject.kind === "new" ||
        subject.kind.startsWith("resize");
      if (zone?.kind !== "folded") {
        clearTimeout(opening);
        opening = 0;
      } else if (opening === 0) {
        opening = window.setTimeout(() => {
          opened = zone.fold.from;
          update();
          // Once the hours are drawn, the pointer is on one of them.
          stale = true;
        }, OPEN_AFTER_MS);
      }
      if (labelRef.current)
        labelRef.current.style.transform = `translate(${at.x + 12}px, ${at.y + 10}px)`;
      if (
        current &&
        sameTarget(current.target, target) &&
        current.copy === copy &&
        current.timed === timed &&
        current.opened === opened
      )
        return;
      current = { subject, target, copy, timed, opened };
      state.set(current);
    };

    /** How far the hours scroll for a pointer near their top or bottom. */
    const edgeStep = (hours: HTMLElement): number => {
      const box = hours.getBoundingClientRect();
      if (at.x <= box.left || at.x >= box.right) return 0;
      const top = box.top + stickyHeight(hours);
      // The all-day row above the hours is a place to drop, not an edge to scroll at.
      if (at.y <= top) return 0;
      const above = top + SCROLL_EDGE - at.y;
      if (above > 0) return -Math.ceil(above / 4);
      return Math.ceil(Math.min(Math.max(0, at.y - (box.bottom - SCROLL_EDGE)), SCROLL_EDGE) / 4);
    };

    // Holding a drag at an edge scrolls the hours.
    const scroll = (now: number) => {
      const hours = scrollRef.current;
      const step = hours ? edgeStep(hours) : 0;
      edgeSince = step === 0 ? null : (edgeSince ?? now);
      if (hours && edgeSince !== null && now - edgeSince >= SCROLL_AFTER_MS) {
        const before = hours.scrollTop;
        hours.scrollTop += step;
        if (hours.scrollTop !== before) stale = true;
      }
      if (stale) {
        stale = false;
        update();
      }
      frame = requestAnimationFrame(scroll);
    };

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancelled = true;
        activeRef.current?.dispose();
        return;
      }
      if (event.key !== "Alt" || !moved) return;
      copying = event.type === "keydown";
      update();
    };

    activeRef.current?.dispose();
    activeRef.current = startPointerDrag(press, {
      onMove: (event) => {
        at = { x: event.clientX, y: event.clientY };
        copying = event.altKey;
        if (!moved) {
          if (Math.hypot(at.x - from.x, at.y - from.y) < MOVE_THRESHOLD) return;
          moved = true;
          draggedRef.current = true;
          frame = requestAnimationFrame(scroll);
        }
        update();
      },
      onEnd: (end) => {
        cancelAnimationFrame(frame);
        clearTimeout(opening);
        markOver(null);
        window.removeEventListener("keydown", onKey, true);
        window.removeEventListener("keyup", onKey, true);
        activeRef.current = null;
        state.set(null);
        // The click that ends a drag belongs to the drag.
        if (moved) setTimeout(() => (draggedRef.current = false));
        if (moved && !cancelled && end === "release" && current?.target)
          dropRef.current(subject, current.target, current.copy);
      },
    });
    if (!activeRef.current) return;
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);
  };

  return { state, begin, labelRef, wasDragged: () => draggedRef.current };
}

const stickyHeight = (hours: HTMLElement): number =>
  hours.querySelector<HTMLElement>("[data-calendar-head]")?.offsetHeight ?? 0;
