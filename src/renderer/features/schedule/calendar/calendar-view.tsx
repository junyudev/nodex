import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/components/ui/toast";
import {
  NodexContextMenuContent,
  NodexContextMenuItem,
  NodexContextMenuPortal,
  NodexContextMenuRoot,
  NodexContextMenuTrigger,
} from "@/components/ui/context-menu";
import { NodexDropdownSeparator } from "@/components/ui/dropdown";
import { NodexPopover, NodexPopoverContent } from "@/components/ui/popover";
import type { ContentInteractionHistoryScope } from "@/lib/content-interaction-history";
import { useIntl } from "@/lib/i18n";
import { useAutomationsNavigation } from "@/features/automations/automations-navigation";
import { useNodexReferenceRouter } from "@/lib/nodex-reference-router";
import { APP_SHELL_FLOATING_UI_LAYER_CLASS } from "@/lib/app-shell-layers";
import { focusRichTitleDomBoundary } from "@/lib/rich-title-editor-dom";
import { cn } from "@/lib/utils";
import { createUuidV7 } from "../../../../shared/uuid-v7";
import { isDayOnly, placedValue, type DateValue } from "../../../../shared/date-value";
import {
  allDaySlot,
  DAY_MINUTES,
  dayText,
  isAllDaySlot,
  sameSlot,
  slotEnd,
  slotStart,
  timedSlot,
  type CalendarPage,
  type CalendarScope,
  type ScheduleSlot,
} from "../../../../shared/page-schedule";
import { ScheduleHistoryContext, useScheduleActions } from "../schedule-actions";
import { defaultStart, firstWeekday, formatSlot, today } from "../schedule-format";
import { createScheduledPage } from "../schedule-history";
import { useCalendar } from "../schedule-runtime";
import { useScheduleTimeline } from "../use-schedule-timeline";
import type { AgentRun } from "./agent-runs";
import { useCurrentMinute } from "./calendar-clock";
import { EventDetails, PageDetails, preloadPageCard } from "./calendar-details";
import { CalendarDraftForm, type CalendarDestination, type CalendarDraft } from "./calendar-draft";
import { SNAP_MINUTES, type DragSubject, type DropTarget } from "./calendar-drop";
import { CalendarHint } from "./calendar-hint";
import type { CalendarItemHandlers } from "./calendar-item";
import { calendarItems, eventItems } from "./calendar-items";
import { useAgentRuns } from "./agent-runs-source";
import {
  calendarDays,
  dateOf,
  dayOf,
  isSuggestedItem,
  readPeriod,
  stepDay,
  type CalendarItem,
  type CalendarMode,
  type DateItem,
  type EventItem,
  type OccurrenceItem,
} from "./calendar-model";
import { findItem, focusItem, itemToward, useItemAnchor } from "./calendar-navigation";
import { useCalendarPlace, type CalendarPlace } from "./calendar-place";
import { CalendarSuggestions } from "./calendar-suggestions";
import { CalendarToolbar } from "./calendar-toolbar";
import { CalendarTray, trayItemId, type WaitingPage } from "./calendar-tray";
import { MonthGrid } from "./month-grid";
import { TimeGrid } from "./time-grid";
import {
  isDragging,
  useCalendarDrag,
  useDragFact,
  wholeDrag,
  type CalendarDragState,
} from "./use-calendar-drag";

const DRAFT = "draft";
/** A calendar narrower than this has no room for a week of hours. */
const WEEK_WIDTH = 720;

export interface CalendarViewProps {
  /** Names this calendar, so it reopens the way it was left. */
  readonly surfaceKey: string;
  readonly scope: CalendarScope;
  /** The content whose undo history these changes join; `null` until it is known. */
  readonly historyScope: ContentInteractionHistoryScope | null;
  /** The Date Property that places Pages here, or `null` for their schedule. */
  readonly placeBy: { readonly propertyId: string; readonly name: string } | null;
  readonly trayTitle: string;
  readonly colorOf: (page: CalendarPage) => string | null;
  readonly destinations: readonly CalendarDestination[];
  readonly onOpenPage: (pageId: string, title: string) => void;
  /** Whether a Page is drawn at all. A marker is a date beside the plan. */
  readonly shows?: (page: CalendarPage, marker: boolean) => boolean;
  /** Names a Date Property that is drawn as a marker. */
  readonly markerName?: string;
  /** A subscribed calendar as it is drawn here, or `null` to leave its events out. */
  readonly calendarOf?: (
    subscriptionId: string,
  ) => { readonly name: string; readonly color: string | null } | null;
  /** Whether what Agents did stands beside the plan. */
  readonly agentWork?: boolean;
  /** Stands before the days, such as the calendars to choose from. */
  readonly leading?: ReactNode;
}

const everyPage = (): boolean => true;
const noCalendar = (): null => null;

/** A Page nobody has saved yet, as the calendar draws it. */
const unsavedPage = (title: string, destination: CalendarDestination | null): CalendarPage => ({
  page_id: createUuidV7(),
  page_key: null,
  title,
  database_id: destination?.databaseId ?? null,
  database_name: destination?.databaseId ? destination.name : null,
  data_source_id: destination?.dataSourceId ?? null,
  status: null,
  priority: null,
  estimate: null,
  due_date: null,
  assignee: null,
  auto_start: false,
  color: null,
});

const shifted = (slot: ScheduleSlot, minutes: number): ScheduleSlot =>
  isAllDaySlot(slot)
    ? allDaySlot(dayOf(slotStart(slot) + minutes), slot.length)
    : timedSlot(slotStart(slot) + minutes, slot.length);

/** How many days fit, which decides the mode of a calendar nobody has set yet. */
function useHasRoomForWeek(root: RefObject<HTMLElement | null>): boolean {
  const [roomy, setRoomy] = useState(true);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setRoomy(element.clientWidth >= WEEK_WIDTH));
    observer.observe(element);
    return () => observer.disconnect();
  }, [root]);
  return roomy;
}

/** Everything there is on these days, the same items until something about them changes. */
function useCalendarItems(
  scope: CalendarScope,
  period: { readonly first: number; readonly last: number },
  {
    colorOf,
    datesAreMarkers,
    keep,
    calendarOf,
  }: Parameters<typeof calendarItems>[1] & {
    readonly calendarOf: Parameters<typeof eventItems>[1];
  },
) {
  const { calendar, error, refetch } = useCalendar(
    scope,
    dayText(period.first),
    dayText(period.last),
  );
  const items: readonly CalendarItem[] = calendar
    ? [
        ...calendarItems(calendar, { colorOf, datesAreMarkers, keep }),
        ...eventItems(calendar, calendarOf),
      ]
    : [];
  return { calendar, items, error, refetch };
}

/** Names what is being dragged where the grid itself does not draw it. */
function DragLabel({
  drag: state,
  labelRef,
}: {
  readonly drag: CalendarDragState;
  readonly labelRef: RefObject<HTMLDivElement | null>;
}) {
  const intl = useIntl();
  const drag = useDragFact(state, wholeDrag);
  const subject = drag?.subject;
  const title =
    subject?.kind === "page"
      ? subject.page.title
      : subject?.kind === "move"
        ? subject.item.title
        : null;
  const slot = drag?.target?.kind === "slot" ? drag.target.slot : null;
  const drawn = drag?.timed && slot !== null && !isAllDaySlot(slot);
  return createPortal(
    <div
      ref={labelRef}
      aria-hidden="true"
      className={cn(
        "pointer-events-none fixed top-0 left-0 max-w-64 rounded-lg bg-token-dropdown-background px-2 py-1 text-xs text-token-foreground shadow-lg ring-[0.5px] ring-token-border",
        APP_SHELL_FLOATING_UI_LAYER_CLASS,
        (!title || drawn) && "invisible",
      )}
    >
      <p className="truncate font-medium">{title}</p>
      {slot ? (
        <p className="truncate text-token-description-foreground tabular-nums">
          {formatSlot(intl, slot)}
        </p>
      ) : null}
    </div>,
    document.body,
  );
}

/**
 * One calendar for a Database View and for everything a person has: days with their hours or a
 * month, the Pages still waiting for a time, and every way to move work between them.
 */
export function CalendarView(props: CalendarViewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const history = useScheduleTimeline(rootRef, props.historyScope);
  return (
    <ScheduleHistoryContext value={history}>
      <CalendarSurface {...props} key={props.surfaceKey} rootRef={rootRef} />
    </ScheduleHistoryContext>
  );
}

function CalendarSurface({
  rootRef,
  surfaceKey,
  scope,
  placeBy,
  trayTitle,
  colorOf,
  destinations,
  onOpenPage,
  shows = everyPage,
  markerName = "",
  calendarOf = noCalendar,
  agentWork = false,
  leading,
}: CalendarViewProps & { readonly rootRef: RefObject<HTMLDivElement | null> }) {
  const intl = useIntl();
  const client = useQueryClient();
  const actions = useScheduleActions();
  const now = useCurrentMinute();
  const [place, changePlace] = useCalendarPlace(surfaceKey);
  const roomy = useHasRoomForWeek(rootRef);
  useEffect(preloadPageCard, []);
  const mode: CalendarMode = place.mode ?? (roomy ? "week" : "three");
  const days = calendarDays(mode, place.day, {
    firstWeekday: firstWeekday(intl.locale),
    weekends: place.weekends,
  });
  const period = readPeriod(days);
  const dayOnly = placeBy !== null && isDayOnly(placeBy.propertyId);
  const { calendar, items, error, refetch } = useCalendarItems(scope, period, {
    colorOf,
    calendarOf,
    datesAreMarkers: placeBy === null,
    keep: (page, done, marker) => (place.finished || !done) && shows(page, marker),
  });
  const [selected, setSelected] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<WaitingPage | null>(null);
  const [draft, setDraft] = useState<CalendarDraft | null>(null);
  const [menuFor, setMenuFor] = useState<CalendarItem | null>(null);
  /** A waiting Page that was just placed from its details, which stay open where it lands. */
  const [arriving, setArriving] = useState<string | null>(null);
  const detailsRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);
  /** The last key pressed in the details was Escape. */
  const escapedRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const trayRef = useRef<HTMLElement>(null);
  const refocusRef = useRef<{
    readonly is: (item: CalendarItem) => boolean;
    readonly reveal: boolean;
    landed?: boolean;
  } | null>(null);
  const heldFocusRef = useRef(false);

  const runs = useAgentRuns(agentWork && mode !== "month" ? days : null, now);
  const references = useNodexReferenceRouter();
  const automations = useAutomationsNavigation();
  const openRun = ({ target }: AgentRun) => {
    if (target.kind === "automation") automations?.openTask(target.automationId);
    else
      void references?.open(
        { kind: "session", sessionId: target.sessionId },
        { source: { surface: "workbench" }, gesture: { kind: "menu", action: "open" } },
      );
  };
  const suggestions = items.filter(
    (item): item is OccurrenceItem =>
      isSuggestedItem(item) &&
      dayOf(slotStart(item.slot)) <= days.at(-1)! &&
      dayOf(slotEnd(item.slot) - 1) >= days[0]!,
  );
  const arrived = arriving
    ? items.find(
        (item) =>
          item.kind !== "event" &&
          item.page.page_id === arriving &&
          (item.kind === "date" ? !item.marker : !item.pending && !item.proposal),
      )
    : undefined;
  if (arrived) {
    setArriving(null);
    setWaiting(null);
    setSelected(arrived.id);
  }
  const selectedItem = items.find((item) => item.id === selected) ?? null;
  const anchor = useItemAnchor(rootRef, selected);
  const destination =
    destinations.find((item) => item.id === place.destination) ?? destinations[0] ?? null;

  const close = () => {
    setArriving(null);
    setSelected(null);
    setDraft(null);
    setWaiting(null);
  };
  /** Closes what is open and hands the keys back to the item it belongs to. */
  const closeToItem = () => {
    const item = selected ? findItem(rootRef.current, selected) : null;
    close();
    item?.focus();
  };
  /** Enter or Tab on the item whose details are open leads into them. */
  const enterDetails = (event: KeyboardEvent) => {
    const { key, target } = event;
    if (!(target instanceof HTMLElement) || target.dataset.calendarItem !== (selected ?? ""))
      return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (key !== "Enter" && key !== "Tab") return;
    if (titleRef.current) focusRichTitleDomBoundary(titleRef.current, "end");
    else detailsRef.current?.querySelector<HTMLElement>("button, a[href]")?.focus();
    event.preventDefault();
    event.stopPropagation();
  };
  const go = (change: Partial<CalendarPlace>) => {
    close();
    changePlace(change);
  };
  const showDay = (day: number) => go(mode === "day" ? { mode: null, day } : { mode: "day", day });
  const startDraft = (slot: ScheduleSlot) => {
    setDraft({
      slot: dayOnly && !isAllDaySlot(slot) ? allDaySlot(dayOf(slotStart(slot)), 1) : slot,
      title: "",
    });
    setSelected(DRAFT);
  };

  const openPage = (pageId: string, title: string) => {
    close();
    onOpenPage(pageId, title);
  };

  const createPage = async (draft: CalendarDraft | null, open: boolean) => {
    if (!draft?.title.trim()) return;
    const page = unsavedPage(draft.title.trim(), destination);
    close();
    const pageId = await createScheduledPage(client, {
      page,
      slot: draft.slot,
      placeBy: placeBy?.propertyId ?? null,
      destination: destination ?? { dataSourceId: null, viewId: null },
    });
    if (!pageId) return;
    if (open) {
      onOpenPage(pageId, page.title);
      return;
    }
    toast.info(
      intl.formatMessage(
        { id: "schedule.calendar.created", defaultMessage: "Created “{title}”" },
        { title: page.title },
      ),
      {
        action: {
          label: intl.formatMessage({ id: "schedule.calendar.open", defaultMessage: "Open" }),
          onClick: () => onOpenPage(pageId, page.title),
        },
      },
    );
  };

  /** Gives a waiting Page its place, by whatever places Pages here. */
  const placeWaiting = (
    page: CalendarPage,
    dateRevision: number | null,
    slot: ScheduleSlot,
    value = placedValue(slot, null),
  ) => {
    refocusRef.current = {
      is: (item) =>
        item.kind !== "event" && item.page.page_id === page.page_id && sameSlot(item.slot, slot),
      reveal: false,
    };
    if (placeBy === null || dateRevision === null) {
      void actions.place(page, slot);
      return;
    }
    void actions.changeDate({
      pageId: page.page_id,
      propertyId: placeBy.propertyId,
      value,
      before: null,
      revision: dateRevision,
      page,
    });
  };

  const changeItemDate = (item: DateItem, value: DateValue | null) =>
    void actions.changeDate({
      pageId: item.page.page_id,
      propertyId: item.propertyId,
      value,
      before: dateOf(item),
      revision: item.revision,
      page: item.page,
    });

  const occurrence = (item: OccurrenceItem) => ({
    pageId: item.page.page_id,
    key: item.key,
    slot: item.slot,
    repeating: item.repeating,
  });

  const moveItem = (item: CalendarItem, slot: ScheduleSlot, copy = false) => {
    if (item.kind === "occurrence") {
      if (copy) void actions.place(item.page, slot, true);
      else if (!sameSlot(item.slot, slot)) void actions.move(occurrence(item), slot);
    }
    if (item.kind === "date" && !sameSlot(item.slot, slot))
      changeItemDate(item, placedValue(slot, dateOf(item)));
  };
  const removeItem = (item: CalendarItem) => {
    if (item.kind === "occurrence" && !item.pending)
      void (item.proposal
        ? actions.answer([occurrence(item)], false)
        : actions.remove(occurrence(item)));
    if (item.kind === "date") changeItemDate(item, null);
  };
  const toggleDone = (item: CalendarItem) => {
    if (item.kind === "occurrence" && !item.pending && !item.proposal)
      void actions.setDone(occurrence(item), !item.done);
  };

  const onDrop = (subject: DragSubject, target: DropTarget, copy: boolean) => {
    if (subject.kind === "new") {
      if (target.kind === "slot") startDraft(target.slot);
      return;
    }
    close();
    if (subject.kind === "page") {
      if (target.kind === "slot") placeWaiting(subject.page, subject.dateRevision, target.slot);
      return;
    }
    if (target.kind === "tray") removeItem(subject.item);
    else {
      if (!copy) refocusRef.current = { is: ({ id }) => id === subject.item.id, reveal: false };
      moveItem(subject.item, target.slot, copy);
    }
  };
  const { state: drag, begin, labelRef, wasDragged } = useCalendarDrag({ scrollRef, onDrop });
  const dragging = useDragFact(drag, isDragging);

  const moveByKey = (item: CalendarItem, event: KeyboardEvent): ScheduleSlot | null => {
    const allDay = isAllDaySlot(item.slot);
    const { key, shiftKey } = event;
    if (key === "ArrowLeft") return shifted(item.slot, -DAY_MINUTES);
    if (key === "ArrowRight") return shifted(item.slot, DAY_MINUTES);
    if (key !== "ArrowUp" && key !== "ArrowDown") return null;
    const by = key === "ArrowUp" ? -1 : 1;
    if (shiftKey) {
      const length = item.slot.length + by * (allDay ? 1 : SNAP_MINUTES);
      return length < (allDay ? 1 : SNAP_MINUTES) ? null : { ...item.slot, length };
    }
    if (allDay || mode === "month") return shifted(item.slot, by * 7 * DAY_MINUTES);
    return shifted(item.slot, by * SNAP_MINUTES);
  };

  const handlers: CalendarItemHandlers = {
    begin,
    open: (item, event) => {
      if (wasDragged() || (item.kind === "occurrence" && item.pending)) return;
      if (item.kind !== "event" && (event.metaKey || event.ctrlKey)) {
        openPage(item.page.page_id, item.page.title);
        return;
      }
      setDraft(null);
      setWaiting(null);
      setSelected(item.id === selected ? null : item.id);
    },
    toggleDone,
    keyDown: (item, event) => {
      if (event.target !== event.currentTarget) return;
      const { key } = event;
      if (key === "Enter") {
        if (item.kind !== "event" && (event.metaKey || event.ctrlKey))
          openPage(item.page.page_id, item.page.title);
        else setSelected(item.id);
      } else if (key === " ") toggleDone(item);
      else if (key === "Backspace" || key === "Delete") removeItem(item);
      else if (key.startsWith("Arrow") && event.altKey) {
        const slot = moveByKey(item, event);
        if (!slot || (item.kind === "occurrence" && item.pending) || item.kind === "event") return;
        refocusRef.current = { is: ({ id }) => id === item.id, reveal: true };
        moveItem(item, slot);
        const day = dayOf(slotStart(slot));
        if (!days.includes(day)) changePlace({ day });
      } else if (key.startsWith("Arrow") && !event.metaKey && !event.ctrlKey) {
        const next = itemToward(event.currentTarget as HTMLElement, key);
        if (next) focusItem(next);
      } else return;
      event.preventDefault();
      event.stopPropagation();
    },
  };

  // An item moved into another day is drawn anew there, and a new time once more when Core has
  // named it; the keys stay with it. One that is gone leaves them with the calendar, so the next
  // key, such as Undo, still means this place.
  useLayoutEffect(() => {
    const active = document.activeElement;
    const lost = heldFocusRef.current && active === document.body;
    const moved = refocusRef.current;
    if (moved && (!moved.landed || lost || active === rootRef.current)) {
      const target = items.find(moved.is);
      const element = target ? findItem(rootRef.current, target.id) : null;
      if (element) {
        moved.landed = true;
        if (moved.reveal) focusItem(element);
        else element.focus({ preventScroll: true });
        return;
      }
    }
    if (lost) rootRef.current?.focus({ preventScroll: true });
  });

  // The calendar follows a time that its editor moves out of sight.
  const selectedDay = selectedItem ? dayOf(slotStart(selectedItem.slot)) : null;
  const selectedLastDay = selectedItem ? dayOf(slotEnd(selectedItem.slot) - 1) : null;
  const follow = useEffectEvent((first: number, last: number) => {
    if (!days.some((day) => day >= first && day <= last)) changePlace({ day: first });
  });
  useEffect(() => {
    if (selectedDay !== null && selectedLastDay !== null) follow(selectedDay, selectedLastDay);
  }, [selectedDay, selectedLastDay]);

  const onSurfaceKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (!rootRef.current?.contains(event.target as Node)) return;
    if ((event.target as HTMLElement).closest("input, textarea, select, [contenteditable='true']"))
      return;
    const steps: Readonly<Record<string, () => void>> = {
      d: () => go({ mode: "day" }),
      "3": () => go({ mode: "three" }),
      w: () => go({ mode: "week" }),
      m: () => go({ mode: "month" }),
      t: () => go({ day: today() }),
      n: startNew,
      ArrowLeft: () => go({ day: stepDay(mode, place.day, -1) }),
      ArrowRight: () => go({ day: stepDay(mode, place.day, 1) }),
    };
    const step = steps[event.key.length === 1 ? event.key.toLowerCase() : event.key];
    if (!step) return;
    event.preventDefault();
    step();
  };

  const startNew = () => {
    const present = dayOf(now);
    const day = days.includes(present)
      ? present
      : (days.find((item) => item >= present) ?? days[0]!);
    if (mode === "month" || dayOnly) startDraft(allDaySlot(day, 1));
    else startDraft(timedSlot(defaultStart(day, now), 60));
  };

  const toggleTray = () => {
    close();
    changePlace({ tray: !(trayRef.current?.offsetParent != null) });
  };

  // A Page has the color of its place from the first moment it is drawn there.
  const newPageColor = colorOf(unsavedPage("", destination));
  const draftItem: CalendarItem | null = draft
    ? {
        kind: "occurrence",
        id: DRAFT,
        key: DRAFT,
        page: unsavedPage(draft.title, destination),
        title:
          draft.title ||
          intl.formatMessage({ id: "schedule.calendar.newPage", defaultMessage: "New Page" }),
        slot: draft.slot,
        color: newPageColor,
        done: false,
        repeating: false,
        pending: true,
        proposal: null,
      }
    : null;
  const grid = {
    days,
    items,
    handlers,
    drag,
    selectedId: selected,
    draft: draftItem,
    colorOfDrag: (subject: DragSubject) =>
      subject.kind === "new"
        ? newPageColor
        : subject.kind === "page"
          ? colorOf(subject.page)
          : subject.item.color,
    now,
    lunar: place.lunar,
    beginNew: begin,
    createAt: (event: MouseEvent, start: number, allDay: boolean) => {
      if (event.defaultPrevented) return;
      startDraft(allDay ? allDaySlot(dayOf(start), 1) : timedSlot(start, 60));
    },
    showDay,
  };

  const details = ((): ReactNode => {
    if (draft)
      return (
        <CalendarDraftForm
          scope={scope}
          draft={draft}
          destinations={destinations}
          destination={destination}
          onTitleChange={(title) => setDraft({ ...draft, title })}
          onDestinationChange={(id) => changePlace({ destination: id })}
          onCreate={(open) => void createPage(draft, open)}
          onPlace={(row) => {
            close();
            placeWaiting(row.page, row.value_revision ?? null, draft.slot);
          }}
        />
      );
    if (waiting) {
      const { page, missed = null, value_revision: revision = null } = waiting;
      const placeHere = (slot: ScheduleSlot, value?: DateValue) => {
        setArriving(page.page_id);
        placeWaiting(page, revision, slot, value);
        const day = dayOf(slotStart(slot));
        if (!days.includes(day)) changePlace({ day });
      };
      return (
        <PageDetails
          page={page}
          occurrence={missed}
          date={
            placeBy && revision !== null
              ? {
                  ...placeBy,
                  dayOnly,
                  value: null,
                  onChange: (value) => {
                    if (value) placeHere(value.slot, value);
                  },
                }
              : null
          }
          titleRef={titleRef}
          onToggleDone={
            missed
              ? () => {
                  close();
                  void actions.setDone({ pageId: page.page_id, key: missed.key }, true);
                }
              : null
          }
          onPlace={placeHere}
          onOpenPage={openPage}
          onClose={close}
        />
      );
    }
    if (!selectedItem) return null;
    if (selectedItem.kind === "event")
      return (
        <EventDetails
          item={selectedItem}
          calendarName={calendarOf(selectedItem.calendarId)?.name ?? null}
          onMakePage={() =>
            void createPage({ title: selectedItem.title, slot: selectedItem.slot }, true)
          }
        />
      );
    return (
      <PageDetails
        page={selectedItem.page}
        occurrence={selectedItem.kind === "occurrence" ? selectedItem : null}
        suggested={isSuggestedItem(selectedItem)}
        date={
          selectedItem.kind === "date"
            ? {
                propertyId: selectedItem.propertyId,
                name: placeBy?.name ?? markerName,
                dayOnly: isDayOnly(selectedItem.propertyId),
                value: dateOf(selectedItem),
                onChange: (value) => changeItemDate(selectedItem, value),
              }
            : null
        }
        titleRef={titleRef}
        onToggleDone={
          selectedItem.kind === "occurrence" && !isSuggestedItem(selectedItem)
            ? () => toggleDone(selectedItem)
            : null
        }
        onOpenPage={openPage}
        onClose={close}
      />
    );
  })();

  return (
    <div
      ref={rootRef}
      data-calendar-root
      tabIndex={-1}
      onKeyDown={onSurfaceKey}
      onPointerDownCapture={() => (refocusRef.current = null)}
      onKeyDownCapture={(event) => {
        refocusRef.current = null;
        enterDetails(event);
      }}
      onFocus={() => (heldFocusRef.current = true)}
      onBlur={() => (heldFocusRef.current = false)}
      className="@container/calendar relative flex h-full min-h-0 min-w-0 flex-1 bg-token-main-surface-primary outline-hidden"
    >
      {leading}
      <div className="flex min-w-0 flex-1 flex-col">
        <CalendarToolbar
          mode={mode}
          days={days}
          place={place}
          trayTitle={trayTitle}
          notice={
            error && !calendar ? (
              <button
                type="button"
                onClick={() => void refetch()}
                className="truncate hover:text-token-foreground"
              >
                {intl.formatMessage({
                  id: "schedule.calendar.loadFailed",
                  defaultMessage: "Couldn’t load. Try again",
                })}
              </button>
            ) : suggestions.length > 0 ? (
              <CalendarSuggestions
                count={suggestions.length}
                onAnswer={(accepted) => {
                  close();
                  void actions.answer(suggestions.map(occurrence), accepted);
                }}
              />
            ) : calendar?.truncated ? (
              <span className="truncate">
                {intl.formatMessage({
                  id: "schedule.calendar.truncated",
                  defaultMessage: "Too much to show it all",
                })}
              </span>
            ) : null
          }
          onStep={(by) => go({ day: stepDay(mode, place.day, by) })}
          onToday={() => go({ day: today() })}
          onMode={(next) => go({ mode: next })}
          onChange={changePlace}
          onNew={startNew}
          onToggleTray={toggleTray}
        />
        <NodexContextMenuRoot>
          <NodexContextMenuTrigger disabled={dragging}>
            <div
              data-calendar-grid
              className="flex min-h-0 flex-1 flex-col"
              onContextMenu={(event) => {
                const id = (event.target as HTMLElement).closest<HTMLElement>(
                  "[data-calendar-item]",
                )?.dataset.calendarItem;
                const item = items.find((candidate) => candidate.id === id) ?? null;
                if (
                  !item ||
                  item.kind === "event" ||
                  (item.kind === "occurrence" && item.pending)
                ) {
                  // Nothing here to act on, so no menu either.
                  event.preventDefault();
                  event.stopPropagation();
                  return;
                }
                close();
                setMenuFor(item);
              }}
            >
              {mode === "month" ? (
                <MonthGrid {...grid} month={place.day} />
              ) : (
                <TimeGrid {...grid} scrollRef={scrollRef} runs={runs} onOpenRun={openRun} />
              )}
            </div>
          </NodexContextMenuTrigger>
          <NodexContextMenuPortal>
            <NodexContextMenuContent>
              {menuFor && menuFor.kind !== "event" ? (
                <ItemMenu
                  item={menuFor}
                  onOpen={() => openPage(menuFor.page.page_id, menuFor.page.title)}
                  onToggleDone={() => toggleDone(menuFor)}
                  onMoveBy={(minutes) => moveItem(menuFor, shifted(menuFor.slot, minutes))}
                  onAccept={
                    isSuggestedItem(menuFor)
                      ? () => void actions.answer([occurrence(menuFor)], true)
                      : null
                  }
                  onRemove={() => removeItem(menuFor)}
                />
              ) : null}
            </NodexContextMenuContent>
          </NodexContextMenuPortal>
        </NodexContextMenuRoot>
      </div>
      {place.tray === false ? null : (
        <CalendarTray
          ref={trayRef}
          scope={scope}
          title={trayTitle}
          dayOnly={dayOnly}
          shown={place.tray}
          keep={(page) => shows(page, false)}
          drag={drag}
          selectedId={selected}
          handlers={handlers}
          onOpen={(row) => {
            if (wasDragged()) return;
            const id = trayItemId(row.page);
            setDraft(null);
            setWaiting(selected === id ? null : row);
            setSelected(selected === id ? null : id);
          }}
          onClose={toggleTray}
        />
      )}
      <NodexPopover
        open={details !== null && !dragging}
        onOpenChange={(open, { reason, event }) => {
          if (open) return;
          // Something inside took Escape for itself, such as a menu of the Page's editor.
          if (reason === "escape" && event.defaultPrevented) return;
          const pressed = event.target instanceof Element ? event.target : null;
          // Pressing another item opens that one, which it does itself.
          if (reason === "outside" && pressed?.closest("[data-calendar-item]")) return;
          if (reason === "outside" && draft?.title.trim()) {
            // What was typed is worth keeping; Escape is how to drop it.
            void createPage(draft, false);
            return;
          }
          if (reason === "escape") closeToItem();
          else close();
        }}
      >
        <NodexPopoverContent
          ref={detailsRef}
          anchor={anchor}
          side="right"
          align="start"
          sideOffset={6}
          initialFocus={draft !== null}
          finalFocus={false}
          onKeyDownCapture={(event) => {
            escapedRef.current = event.key === "Escape" && !event.nativeEvent.isComposing;
          }}
          onBlur={(event) => {
            // The Page's editor keeps Escape to itself and only lets go of the keys.
            if (!escapedRef.current || event.relatedTarget !== null) return;
            if (event.currentTarget.contains(event.target)) queueMicrotask(closeToItem);
          }}
          style={{ maxHeight: "min(32rem, var(--available-height))" }}
          className={cn(
            "overflow-hidden p-0",
            draft || selectedItem?.kind === "event" ? "w-80" : "w-[25rem]",
          )}
        >
          {details}
        </NodexPopoverContent>
      </NodexPopover>
      <CalendarHint within={rootRef} quiet={dragging || details !== null} />
      <DragLabel drag={drag} labelRef={labelRef} />
    </div>
  );
}

function ItemMenu({
  item,
  onOpen,
  onToggleDone,
  onMoveBy,
  onAccept,
  onRemove,
}: {
  readonly item: Exclude<CalendarItem, EventItem>;
  readonly onOpen: () => void;
  readonly onToggleDone: () => void;
  readonly onMoveBy: (minutes: number) => void;
  /** Takes a suggested time as it is. `null` for a time that is already planned. */
  readonly onAccept: (() => void) | null;
  readonly onRemove: () => void;
}) {
  const intl = useIntl();
  const day = dayOf(slotStart(item.slot));
  const present = today();
  const until = (target: number) => (target - day) * DAY_MINUTES;
  return (
    <>
      <NodexContextMenuItem onSelect={onOpen}>
        {intl.formatMessage({ id: "schedule.calendar.openPage", defaultMessage: "Open Page" })}
      </NodexContextMenuItem>
      {onAccept ? (
        <NodexContextMenuItem onSelect={onAccept}>
          {intl.formatMessage({ id: "schedule.suggestion.accept", defaultMessage: "Accept" })}
        </NodexContextMenuItem>
      ) : item.kind === "occurrence" ? (
        <NodexContextMenuItem onSelect={onToggleDone}>
          {item.done
            ? intl.formatMessage({ id: "schedule.calendar.reopen", defaultMessage: "Not done yet" })
            : intl.formatMessage({ id: "schedule.calendar.done", defaultMessage: "Mark done" })}
        </NodexContextMenuItem>
      ) : null}
      <NodexDropdownSeparator />
      {[
        {
          target: present,
          label: intl.formatMessage({
            id: "schedule.calendar.moveToday",
            defaultMessage: "Move to today",
          }),
        },
        {
          target: present + 1,
          label: intl.formatMessage({
            id: "schedule.calendar.moveTomorrow",
            defaultMessage: "Move to tomorrow",
          }),
        },
        {
          target: Math.max(day, present) + 7,
          label: intl.formatMessage({
            id: "schedule.calendar.moveNextWeek",
            defaultMessage: "Move a week later",
          }),
        },
      ]
        .filter(({ target }) => target !== day)
        .map(({ target, label }) => (
          <NodexContextMenuItem key={label} onSelect={() => onMoveBy(until(target))}>
            {label}
          </NodexContextMenuItem>
        ))}
      <NodexDropdownSeparator />
      <NodexContextMenuItem onSelect={onRemove}>
        {onAccept
          ? intl.formatMessage({ id: "schedule.suggestion.decline", defaultMessage: "Decline" })
          : item.kind === "date"
            ? intl.formatMessage({
                id: "schedule.calendar.clearDate",
                defaultMessage: "Clear date",
              })
            : item.kind === "occurrence" && item.repeating
              ? intl.formatMessage({ id: "schedule.editor.skip", defaultMessage: "Skip this one" })
              : intl.formatMessage({
                  id: "schedule.calendar.unschedule",
                  defaultMessage: "Take off the calendar",
                })}
      </NodexContextMenuItem>
    </>
  );
}
