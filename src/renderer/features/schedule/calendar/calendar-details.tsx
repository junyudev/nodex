import { lazy, Suspense, useState, type ReactNode, type RefObject } from "react";
import { DateValuePanel } from "@/components/database/date-value-panel";
import { CalendarIcon, OpenExternalIcon, OpenInIcon } from "@/components/shared/icons";
import { NodexButton, NodexIconButton } from "@/components/ui/button";
import { preloadDateCalendar } from "@/components/ui/deferred-date-calendar";
import { NodexPopover, NodexPopoverContent, NodexPopoverTrigger } from "@/components/ui/popover";
import { useIntl } from "@/lib/i18n";
import type { DateValue } from "../../../../shared/date-value";
import {
  isAllDaySlot,
  type CalendarPage,
  type ScheduleOccurrence,
  type ScheduleSlot,
} from "../../../../shared/page-schedule";
import { DoneMark } from "../schedule-editor";
import { formatReminders, formatRepeat, formatSlot } from "../schedule-format";
import { PageScheduleEditorLoader } from "../schedule-property";
import { usePageSchedule } from "../schedule-runtime";
import { isSuggested, SuggestionAnswer } from "../schedule-suggestions";
import { itemColorStyle } from "./calendar-item";
import { isPastDue, type EventItem } from "./calendar-model";

const loadPageCard = () => import("@/components/board/page-card");
/** Readies the Page's editor, so the first card opens with its content. */
export const preloadPageCard = (): void => void loadPageCard();
const PageCard = lazy(() => loadPageCard().then((module) => ({ default: module.PageCard })));

/** The first line of anything that opens on a calendar: when it is, and where it belongs. */
export function DetailsHeader({
  mark,
  children,
  trailing,
}: {
  readonly mark: ReactNode;
  readonly children: ReactNode;
  readonly trailing?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 items-start gap-2 pt-2 pr-2 pb-0.5 pl-3.5 text-sm/5 text-token-text-secondary">
      <span className="flex h-6 w-3.5 shrink-0 items-center justify-center">{mark}</span>
      <div className="min-w-0 flex-1 py-0.5">{children}</div>
      {trailing ? (
        <div className="flex h-6 max-w-1/2 min-w-0 shrink-0 items-center gap-1 text-xs text-token-description-foreground">
          {trailing}
        </div>
      ) : null}
    </div>
  );
}

/** What else there is to know about a time, in the one line under it. */
function TimeNotes({ notes }: { readonly notes: readonly ReactNode[] }) {
  const said = notes.filter(Boolean);
  if (said.length === 0) return null;
  return (
    <span className="flex min-w-0 text-xs/4 text-token-description-foreground tabular-nums">
      <span className="truncate">
        {said.map((note, index) => (
          // The notes are a fixed list of facts, so their place is what they are.
          <span key={index}>
            {index > 0 ? " · " : null}
            {note}
          </span>
        ))}
      </span>
    </span>
  );
}

/**
 * What opens beside a Page's time: when it is in a line or two, then the Page itself. Pressing the
 * time opens everything there is to change about it.
 */
export function PageDetails({
  page,
  occurrence,
  suggested = false,
  date,
  titleRef,
  onToggleDone,
  onPlace,
  onOpenPage,
  onClose,
}: {
  readonly page: CalendarPage;
  readonly occurrence: ScheduleOccurrence | null;
  /** The occurrence is a suggestion, so the question is whether to take it. */
  readonly suggested?: boolean;
  /** The Date Property that places the Page here, instead of its schedule. */
  readonly date: {
    readonly propertyId: string;
    readonly name: string;
    readonly dayOnly: boolean;
    readonly value: DateValue | null;
    readonly onChange: (value: DateValue | null) => void;
  } | null;
  readonly titleRef: RefObject<HTMLDivElement | null>;
  readonly onToggleDone: (() => void) | null;
  /** Places a Page that has no time here yet, instead of changing the one it has. */
  readonly onPlace?: (slot: ScheduleSlot) => void;
  readonly onOpenPage: (pageId: string, title: string) => void;
  readonly onClose: () => void;
}) {
  const intl = useIntl();
  const [editing, setEditing] = useState(false);
  const schedule = usePageSchedule(page.page_id);
  const slot = date ? (date.value?.slot ?? null) : (occurrence?.slot ?? null);
  const late = occurrence !== null && !occurrence.done && isPastDue(page, occurrence.slot);
  const suggestion =
    suggested && occurrence
      ? (schedule?.occurrences.filter(isSuggested).find(({ key }) => key === occurrence.key) ??
        null)
      : null;
  const replaced =
    suggestion && schedule?.occurrences.find(({ key }) => key === suggestion.proposal.replaces);
  const repeating = occurrence?.repeating && !suggested;
  const time = slot
    ? formatSlot(intl, slot)
    : intl.formatMessage({ id: "schedule.calendar.setTime", defaultMessage: "Set a time" });
  const summary = (
    <>
      <span className="truncate tabular-nums">{time}</span>
      <TimeNotes
        notes={[
          date?.name,
          suggested
            ? intl.formatMessage({ id: "schedule.suggestion.title", defaultMessage: "Suggested" })
            : null,
          replaced
            ? intl.formatMessage(
                { id: "schedule.suggestion.insteadOf", defaultMessage: "Instead of {time}" },
                { time: formatSlot(intl, replaced.slot) },
              )
            : null,
          // Its line is held until the rule arrives, so nothing below it moves.
          repeating &&
            (schedule?.repeat ? formatRepeat(intl, schedule.repeat, slot!.start) : "\u00a0"),
          !date && slot && !suggested && schedule?.reminders.length
            ? formatReminders(intl, schedule.reminders, isAllDaySlot(slot))
            : null,
          late ? (
            <span className="text-danger">
              {intl.formatMessage({
                id: "schedule.calendar.afterDue",
                defaultMessage: "After its due date",
              })}
            </span>
          ) : null,
        ]}
      />
    </>
  );
  return (
    <>
      <DetailsHeader
        mark={
          onToggleDone && occurrence ? (
            <DoneMark done={occurrence.done} label={time} onToggle={onToggleDone} />
          ) : (
            <CalendarIcon className="size-3.5" />
          )
        }
        trailing={
          <>
            <span className="truncate">
              {[page.database_name, page.page_key].filter(Boolean).join(" · ")}
            </span>
            <NodexIconButton
              icon={OpenInIcon}
              size="xs"
              ariaLabel={intl.formatMessage({
                id: "schedule.calendar.openPage",
                defaultMessage: "Open Page",
              })}
              onClick={() => onOpenPage(page.page_id, page.title)}
            />
          </>
        }
      >
        {suggested ? (
          <span className="flex min-w-0 flex-col">{summary}</span>
        ) : (
          <NodexPopover open={editing} onOpenChange={setEditing}>
            <NodexPopoverTrigger>
              <button
                type="button"
                onPointerEnter={() => void preloadDateCalendar()}
                className="-mx-1.5 -my-0.5 flex max-w-[calc(100%+0.75rem)] min-w-0 flex-col rounded-md px-1.5 py-0.5 text-left outline-hidden hover:bg-token-foreground/5 hover:text-token-foreground focus-visible:ring-2 focus-visible:ring-token-focus-border data-popup-open:bg-token-foreground/5 data-popup-open:text-token-foreground"
              >
                {summary}
              </button>
            </NodexPopoverTrigger>
            <NodexPopoverContent align="start" className="w-[288px] p-0" initialFocus={false}>
              {date ? (
                <DateValuePanel
                  label={date.name}
                  value={date.value}
                  revision={page.page_id}
                  dayOnly={date.dayOnly}
                  onChange={date.onChange}
                  onClose={() => setEditing(false)}
                />
              ) : (
                <PageScheduleEditorLoader
                  pageId={page.page_id}
                  onClose={() => setEditing(false)}
                  {...(onPlace ? { onPlace } : {})}
                  {...(occurrence ? { opened: occurrence } : {})}
                />
              )}
            </NodexPopoverContent>
          </NodexPopover>
        )}
      </DetailsHeader>
      <Suspense fallback={<div className="h-40" />}>
        <PageCard
          key={page.page_id}
          pageId={page.page_id}
          title={page.title}
          titleRef={titleRef}
          hides={(propertyId) => propertyId === date?.propertyId}
          onOpenPage={onOpenPage}
        />
      </Suspense>
      {suggestion ? (
        <SuggestionAnswer pageId={page.page_id} occurrence={suggestion} onAnswer={onClose} />
      ) : null}
    </>
  );
}

/** Something from another calendar, which Nodex shows and never changes. */
export function EventDetails({
  item,
  calendarName,
  onMakePage,
}: {
  readonly item: EventItem;
  readonly calendarName: string | null;
  /** Gives the event a Page of its own, for its agenda and its notes. */
  readonly onMakePage: () => void;
}) {
  const intl = useIntl();
  return (
    <>
      <DetailsHeader
        mark={
          <span
            className="h-3.5 w-0.75 rounded-full bg-(--calendar-item)"
            style={itemColorStyle(item.color ?? "gray")}
          />
        }
        trailing={<span className="truncate pr-1.5">{calendarName}</span>}
      >
        <span className="block truncate tabular-nums">{formatSlot(intl, item.slot)}</span>
      </DetailsHeader>
      <div className="scrollbar-token flex min-h-0 flex-col gap-1 overflow-y-auto px-3.5 pt-0.5 pb-3">
        <p className="font-content text-lg/6.5 font-semibold wrap-anywhere text-token-foreground">
          {item.title}
        </p>
        {item.location ? (
          <p className="text-sm wrap-anywhere text-token-text-secondary">{item.location}</p>
        ) : null}
        {item.notes ? (
          <p className="mt-1 text-sm/5 wrap-anywhere whitespace-pre-line text-token-text-secondary">
            {item.notes}
          </p>
        ) : null}
        <div className="-ml-0.5 flex gap-1.5 pt-2">
          <NodexButton size="toolbar" variant="secondary" onClick={onMakePage}>
            {intl.formatMessage({
              id: "schedule.calendar.makePage",
              defaultMessage: "Make a Page for it",
            })}
          </NodexButton>
          {item.url ? (
            <NodexButton
              size="toolbar"
              variant="ghostSecondary"
              nativeButton={false}
              render={<a href={item.url} target="_blank" rel="noreferrer" />}
            >
              <OpenExternalIcon className="icon-2xs" />
              {intl.formatMessage({
                id: "schedule.calendar.openEvent",
                defaultMessage: "Open original",
              })}
            </NodexButton>
          ) : null}
        </div>
      </div>
    </>
  );
}
