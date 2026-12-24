import { useState, type Ref } from "react";
import { Close16Icon, SearchIcon } from "@/components/shared/icons";
import { NodexIconButton } from "@/components/ui/button";
import { useIntl } from "@/lib/i18n";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { StatusIcon } from "@/lib/status-presentation";
import { cn } from "@/lib/utils";
import {
  dayNumber,
  type CalendarPage,
  type CalendarScope,
  type UnscheduledPages,
} from "../../../../shared/page-schedule";
import { formatDue, formatPassed, today } from "../schedule-format";
import { useUnscheduledPages } from "../schedule-runtime";
import { calendarZone, useDragFact, type CalendarDragState } from "./use-calendar-drag";
import type { CalendarItemHandlers } from "./calendar-item";

const ESTIMATE_LABEL: Readonly<Record<string, string>> = {
  xs: "XS",
  s: "S",
  m: "M",
  l: "L",
  xl: "XL",
};

/** An open Page without a place on the calendar. */
export type WaitingPage = UnscheduledPages["items"][number];

export const trayItemId = (page: CalendarPage): string => `tray:${page.page_id}`;

function WaitingRow({
  row,
  dayOnly,
  faded,
  selected,
  handlers,
  onOpen,
}: {
  readonly row: WaitingPage;
  readonly dayOnly: boolean;
  readonly faded: boolean;
  readonly selected: boolean;
  readonly handlers: Pick<CalendarItemHandlers, "begin">;
  readonly onOpen: (row: WaitingPage) => void;
}) {
  const intl = useIntl();
  const { page, missed } = row;
  const due = page.due_date ? dayNumber(page.due_date) : null;
  return (
    <button
      type="button"
      data-calendar-item={trayItemId(page)}
      data-database-view-page-id={page.page_id}
      onPointerDown={(event) =>
        handlers.begin(event, {
          kind: "page",
          page,
          dateRevision: row.value_revision ?? null,
          dayOnly,
        })
      }
      onClick={() => onOpen(row)}
      className={cn(
        "block w-full touch-none rounded-lg px-2 py-1.5 text-left outline-hidden select-none",
        "hover:bg-token-list-hover-background focus-visible:ring-2 focus-visible:ring-token-focus-border",
        selected && "bg-token-foreground/10",
        faded && "opacity-40",
      )}
    >
      <span className="line-clamp-2 text-sm/5 text-token-foreground">
        <StatusIcon statusId={page.status} className="mr-1.5 inline-block size-3.5 align-[-2px]" />
        {page.title}
      </span>
      <span className="flex min-w-0 gap-2 text-xs/4 text-token-description-foreground tabular-nums">
        {page.page_key ? <span className="shrink-0">{page.page_key}</span> : null}
        {page.estimate ? (
          <span className="shrink-0">{ESTIMATE_LABEL[page.estimate] ?? page.estimate}</span>
        ) : null}
        {missed ? (
          <span className="truncate text-warning">
            {intl.formatMessage(
              { id: "schedule.calendar.missed", defaultMessage: "Missed {time}" },
              { time: formatPassed(intl, missed.slot) },
            )}
          </span>
        ) : due !== null ? (
          <span className={cn("truncate", due <= today() + 1 && "text-danger")}>
            {formatDue(intl, due)}
          </span>
        ) : null}
      </span>
    </button>
  );
}

/**
 * Open Pages without a place on the calendar. Dragging one out plans it; dragging something in
 * takes its time away.
 */
export function CalendarTray({
  ref,
  scope,
  title,
  dayOnly,
  shown,
  keep,
  drag,
  selectedId,
  handlers,
  onOpen,
  onClose,
}: {
  readonly ref: Ref<HTMLElement>;
  readonly scope: CalendarScope;
  readonly title: string;
  /** Whether this calendar places Pages by a date that has no time. */
  readonly dayOnly: boolean;
  /** `null` leaves it to the room there is: beside the days, or put away. */
  readonly shown: true | null;
  readonly keep: (page: CalendarPage) => boolean;
  readonly drag: CalendarDragState;
  readonly selectedId: string | null;
  readonly handlers: Pick<CalendarItemHandlers, "begin">;
  readonly onOpen: (row: WaitingPage) => void;
  readonly onClose: () => void;
}) {
  const intl = useIntl();
  const [search, setSearch] = useState("");
  const query = useDebouncedValue(search.trim(), 120);
  const { waiting, error, refetch } = useUnscheduledPages(scope, query, true);
  const rows = waiting?.items.filter((row) => keep(row.page)) ?? [];
  const hidden = waiting ? waiting.items.length - rows.length : 0;
  const receiving = useDragFact(
    drag,
    (current) => current?.target?.kind === "tray" && current.subject.kind === "move",
  );
  const dragged = useDragFact(drag, (current) =>
    current?.subject.kind === "page" ? current.subject.page.page_id : null,
  );
  return (
    <aside
      ref={ref}
      {...calendarZone("tray")}
      aria-label={title}
      className={cn(
        "w-62 shrink-0 flex-col border-l-[0.5px] border-token-border",
        shown
          ? "flex @max-4xl/calendar:absolute @max-4xl/calendar:inset-y-0 @max-4xl/calendar:right-0 @max-4xl/calendar:z-40 @max-4xl/calendar:bg-token-main-surface-primary @max-4xl/calendar:shadow-xl"
          : "hidden @4xl/calendar:flex",
        receiving && "bg-token-foreground/5",
        "transition-opacity duration-150",
        // Lying over the days, it makes way for a Page on its way to one of them.
        dragged !== null && "@max-4xl/calendar:pointer-events-none @max-4xl/calendar:opacity-0",
      )}
    >
      <div className="flex h-10 shrink-0 items-center gap-1.5 pr-2 pl-4 text-sm">
        <span className="truncate font-medium text-token-foreground">{title}</span>
        {waiting ? (
          <span className="text-token-description-foreground tabular-nums">
            {waiting.total - hidden}
          </span>
        ) : null}
        <NodexIconButton
          icon={Close16Icon}
          size="xs"
          className="ml-auto"
          ariaLabel={intl.formatMessage({
            id: "schedule.calendar.hideTray",
            defaultMessage: "Hide unscheduled Pages",
          })}
          onClick={onClose}
        />
      </div>
      <label className="mx-2 mb-1 flex h-7 shrink-0 items-center gap-1.5 rounded-lg bg-token-foreground/5 px-2 text-token-description-foreground">
        <SearchIcon className="size-3.5 shrink-0" />
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={intl.formatMessage({
            id: "schedule.calendar.searchTray",
            defaultMessage: "Search Pages",
          })}
          className="min-w-0 flex-1 bg-transparent text-xs text-token-foreground outline-hidden placeholder:text-token-description-foreground [&::-webkit-search-cancel-button]:hidden"
        />
      </label>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-[calc(var(--right-panel-composer-overlay-reserve,0px)+8px)]">
        {receiving ? (
          <p className="px-2 py-6 text-center text-xs text-token-description-foreground">
            {intl.formatMessage({
              id: "schedule.calendar.dropToClear",
              defaultMessage: "Drop here to take it off the calendar",
            })}
          </p>
        ) : error && !waiting ? (
          <button
            type="button"
            onClick={() => void refetch()}
            className="w-full px-2 py-6 text-center text-xs text-token-description-foreground hover:text-token-foreground"
          >
            {intl.formatMessage({
              id: "schedule.calendar.loadFailed",
              defaultMessage: "Couldn’t load. Try again",
            })}
          </button>
        ) : waiting && rows.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-balance text-token-description-foreground">
            {query
              ? intl.formatMessage({
                  id: "schedule.calendar.noMatches",
                  defaultMessage: "No unscheduled Page matches",
                })
              : intl.formatMessage({
                  id: "schedule.calendar.trayEmpty",
                  defaultMessage:
                    "Everything has a place. Drag something here to take its time away.",
                })}
          </p>
        ) : (
          rows.map((row) => (
            <WaitingRow
              key={row.page.page_id}
              row={row}
              dayOnly={dayOnly}
              faded={row.page.page_id === dragged}
              selected={selectedId === trayItemId(row.page)}
              handlers={handlers}
              onOpen={onOpen}
            />
          ))
        )}
      </div>
    </aside>
  );
}
