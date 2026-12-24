import { useState } from "react";
import { BoardIcon, CalendarIcon, ChevronDownIcon, PageIcon } from "@/components/shared/icons";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSelectedIcon,
} from "@/components/ui/dropdown";
import { useIntl } from "@/lib/i18n";
import { StatusIcon } from "@/lib/status-presentation";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { cn } from "@/lib/utils";
import type { CalendarScope, ScheduleSlot } from "../../../../shared/page-schedule";
import { formatSlot } from "../schedule-format";
import type { NewPageDestination } from "../schedule-history";
import { useUnscheduledPages } from "../schedule-runtime";
import { DetailsHeader } from "./calendar-details";
import type { WaitingPage } from "./calendar-tray";

/** A place a new Page can go, by the name people know it. */
export interface CalendarDestination extends NewPageDestination {
  readonly id: string;
  readonly name: string;
  readonly databaseId: string | null;
}

/** A Page being written at a time that was just drawn. */
export interface CalendarDraft {
  readonly slot: ScheduleSlot;
  readonly title: string;
}

const MAX_SUGGESTIONS = 4;

/** Names the time that was just drawn: a new Page, or one that was still waiting for a time. */
export function CalendarDraftForm({
  scope,
  draft: { slot, title },
  destinations,
  destination,
  onTitleChange,
  onDestinationChange,
  onCreate,
  onPlace,
}: {
  readonly scope: CalendarScope;
  readonly draft: CalendarDraft;
  readonly destinations: readonly CalendarDestination[];
  readonly destination: CalendarDestination | null;
  readonly onTitleChange: (title: string) => void;
  readonly onDestinationChange: (id: string) => void;
  readonly onCreate: (open: boolean) => void;
  readonly onPlace: (row: WaitingPage) => void;
}) {
  const intl = useIntl();
  const [choice, setChoice] = useState(-1);
  const query = useDebouncedValue(title.trim(), 100);
  const { waiting } = useUnscheduledPages(scope, query, query.length > 0);
  const suggestions = query && title.trim() ? (waiting?.items.slice(0, MAX_SUGGESTIONS) ?? []) : [];
  const chosen = suggestions[choice] ?? null;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (chosen) onPlace(chosen);
        else if (title.trim()) onCreate(false);
      }}
      className="flex flex-col"
    >
      <DetailsHeader
        mark={<CalendarIcon className="size-3.5" />}
        trailing={
          destinations.length > 1 ? (
            <NodexDropdownMenu
              align="end"
              contentMaxHeight="list"
              triggerButton={
                <button
                  type="button"
                  className="flex min-w-0 items-center gap-1 rounded-md px-1.5 py-1 outline-hidden hover:bg-token-foreground/5 hover:text-token-foreground focus-visible:ring-2 focus-visible:ring-token-focus-border"
                >
                  <span className="truncate">{destination?.name}</span>
                  <ChevronDownIcon className="size-3 shrink-0" />
                </button>
              }
            >
              {destinations.map((item) => (
                <NodexDropdownItem
                  key={item.id}
                  leftSlot={item.dataSourceId ? <BoardIcon /> : <PageIcon />}
                  rightSlot={
                    item.id === destination?.id ? <NodexDropdownSelectedIcon /> : undefined
                  }
                  onSelect={() => onDestinationChange(item.id)}
                >
                  {item.name}
                </NodexDropdownItem>
              ))}
            </NodexDropdownMenu>
          ) : null
        }
      >
        <span className="block truncate tabular-nums">{formatSlot(intl, slot)}</span>
      </DetailsHeader>
      <input
        autoFocus
        value={title}
        onChange={(event) => {
          onTitleChange(event.target.value);
          setChoice(-1);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            if (suggestions.length === 0) return;
            event.preventDefault();
            const count = suggestions.length + 1;
            const by = event.key === "ArrowDown" ? 1 : -1;
            setChoice(((choice + 1 + by + count) % count) - 1);
          }
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && title.trim()) {
            event.preventDefault();
            onCreate(true);
          }
        }}
        aria-label={intl.formatMessage({
          id: "schedule.calendar.draftTitle",
          defaultMessage: "Page title",
        })}
        placeholder={intl.formatMessage({
          id: "schedule.calendar.newPage",
          defaultMessage: "New Page",
        })}
        className="h-9 w-full bg-transparent px-3.5 pb-1.5 font-content text-lg font-semibold outline-hidden placeholder:text-token-description-foreground"
      />
      {suggestions.length > 0 ? (
        <ul className="border-t-[0.5px] border-token-border p-1">
          {suggestions.map((row, index) => (
            <li key={row.page.page_id}>
              <button
                type="button"
                tabIndex={-1}
                onPointerEnter={() => setChoice(index)}
                onClick={() => onPlace(row)}
                className={cn(
                  "flex h-7 w-full items-center gap-2 rounded-lg px-2 text-left text-sm",
                  index === choice && "bg-token-list-hover-background",
                )}
              >
                <StatusIcon statusId={row.page.status} className="size-3.5" />
                <span className="min-w-0 flex-1 truncate">{row.page.title}</span>
                {row.page.page_key ? (
                  <span className="shrink-0 text-xs text-token-description-foreground">
                    {row.page.page_key}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </form>
  );
}
