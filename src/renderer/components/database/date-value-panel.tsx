import { useRef, useState, type ReactNode } from "react";
import { CalendarIcon, ClockIcon } from "@/components/shared/icons";
import { ArrowRightIcon } from "@/components/shared/icons/plugin-detail-icons";
import { DeferredDateCalendar } from "@/components/ui/deferred-date-calendar";
import { MenuSwitchRow } from "@/components/ui/menu-switch-row";
import { nodexMenuRowClassName } from "@/components/ui/menu-row";
import { defaultStart, today } from "@/features/schedule/schedule-format";
import { TimeField } from "@/features/schedule/time-field";
import { useIntl } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  endingAt,
  endingOn,
  firstDay,
  lastDay,
  parseDay,
  startingAt,
  startingOn,
  withEnd,
  withTime,
  type DateValue,
} from "../../../shared/date-value";
import {
  DAY_MINUTES,
  dayText,
  instantOf,
  isAllDaySlot,
  slotEnd,
  slotStart,
  wallTime,
} from "../../../shared/page-schedule";

const isDayDraft = (element: Element | null): element is HTMLElement =>
  element instanceof HTMLElement && element.dataset.propertyDateDraft === "true";

/** One end of a date: a day typed as `YYYY-MM-DD`, and its time where it has one. */
function EndpointRow({
  icon,
  label,
  day,
  revision,
  active,
  autoFocus = false,
  disabled,
  onActivate,
  onCommit,
  onCancel,
  children,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly day: number | null;
  /** What the day was read from. A draft does not outlive it. */
  readonly revision: string;
  readonly active: boolean;
  readonly autoFocus?: boolean;
  readonly disabled: boolean;
  readonly onActivate: () => void;
  /** Takes the typed day, or `null` when the field was emptied; answers with what is wrong. */
  readonly onCommit: (day: number | null) => string | null;
  readonly onCancel: () => void;
  readonly children?: ReactNode;
}) {
  const intl = useIntl();
  const committed = day === null ? "" : dayText(day);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draftRevision, setDraftRevision] = useState(revision);
  if (draftRevision !== revision) {
    setDraftRevision(revision);
    setDraft(null);
    setError(null);
  }
  const forget = () => {
    setDraft(null);
    setError(null);
  };

  const commit = () => {
    if (draft === null || draft === committed) {
      forget();
      return;
    }
    const typed = draft.trim();
    const next = typed ? parseDay(typed) : null;
    const problem =
      typed && next === null
        ? intl.formatMessage({
            id: "components.datePropertyEditor.invalidDate",
            defaultMessage: "Enter a valid date as YYYY-MM-DD",
          })
        : onCommit(next);
    setError(problem);
    if (!problem) setDraft(null);
  };

  return (
    <div>
      <div
        className={cn(
          "flex h-8 items-center gap-1.5 rounded-lg bg-token-foreground/5 px-2",
          active && "ring-1 ring-token-focus-border ring-inset",
        )}
      >
        <span className="shrink-0 text-token-description-foreground [&_svg]:size-3.5">{icon}</span>
        <input
          autoFocus={autoFocus}
          data-property-date-draft="true"
          aria-label={label}
          aria-invalid={error !== null}
          value={draft ?? committed}
          disabled={disabled}
          placeholder="YYYY-MM-DD"
          onFocus={onActivate}
          onChange={(event) => {
            delete event.currentTarget.dataset.replaced;
            setDraft(event.target.value);
          }}
          onBlur={(event) => {
            // Picking from the calendar replaces what was typed; everything else keeps it.
            if (event.currentTarget.dataset.replaced === "true") {
              delete event.currentTarget.dataset.replaced;
              forget();
            } else commit();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit();
            if (event.key !== "Escape") return;
            event.preventDefault();
            forget();
            onCancel();
          }}
          className="h-full min-w-0 flex-1 bg-transparent text-sm text-token-foreground tabular-nums outline-hidden placeholder:text-token-description-foreground"
        />
        {children}
      </div>
      {error ? (
        <p role="alert" className="px-1 pt-1 text-xs text-token-error-foreground">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Everything a Date Property can say, edited in place: each choice is written as it is made. A
 * date is a day until it is given a time, and has no end until it is given one.
 */
export function DateValuePanel({
  label,
  value,
  revision,
  dayOnly,
  disabled = false,
  autoFocus = false,
  onChange,
  onClose,
}: {
  readonly label: string;
  readonly value: DateValue | null;
  /** Names the stored value `value` was read from, so a newer one replaces what is being typed. */
  readonly revision: string;
  /** The date is always one whole day, such as a due date. */
  readonly dayOnly: boolean;
  readonly disabled?: boolean;
  readonly autoFocus?: boolean;
  readonly onChange: (value: DateValue | null) => void;
  readonly onClose: () => void;
}) {
  const intl = useIntl();
  const first = value && firstDay(value);
  const last = value && lastDay(value);
  const timed = value !== null && !isAllDaySlot(value.slot);
  const ended = value?.ended ?? false;
  const source = `${revision}:${value?.slot.start}:${value?.slot.length}:${ended}`;
  const [endpoint, setEndpoint] = useState<"start" | "end">("start");
  const choosingEnd = ended && endpoint === "end";
  const [month, setMonth] = useState(() => instantOf((first ?? today()) * DAY_MINUTES));
  const [shownSource, setShownSource] = useState(source);
  if (shownSource !== source) {
    setShownSource(source);
    const shown = choosingEnd ? last : first;
    if (shown !== null) setMonth(instantOf(shown * DAY_MINUTES));
  }
  const panelRef = useRef<HTMLDivElement>(null);

  const chooseDay = (day: number) => {
    if (disabled) return;
    const next = value && choosingEnd ? endingOn(value, day) : null;
    // A day before the start begins the date again there.
    onChange(next ?? startingOn(value, day));
    if (choosingEnd && !next) setEndpoint("start");
  };
  const replaceTypedDay = () => {
    const { activeElement } = document;
    if (isDayDraft(activeElement) && panelRef.current?.contains(activeElement))
      activeElement.dataset.replaced = "true";
  };

  return (
    <div ref={panelRef} className="flex flex-col">
      <div className="flex flex-col gap-1 px-2 pt-2">
        <EndpointRow
          icon={<CalendarIcon />}
          label={intl.formatMessage(
            { id: "components.datePropertyEditor.date", defaultMessage: "{label} date" },
            { label },
          )}
          day={first}
          revision={source}
          active={ended && !choosingEnd}
          autoFocus={autoFocus}
          disabled={disabled}
          onActivate={() => setEndpoint("start")}
          onCommit={(day) => {
            onChange(day === null ? null : startingOn(value, day));
            return null;
          }}
          onCancel={onClose}
        >
          {timed ? (
            <TimeField
              className="w-20 text-right"
              label={intl.formatMessage(
                { id: "components.datePropertyEditor.time", defaultMessage: "{label} time" },
                { label },
              )}
              value={slotStart(value.slot)}
              onFocus={() => setEndpoint("start")}
              onChange={(start) => onChange(startingAt(value, start))}
            />
          ) : null}
        </EndpointRow>
        {value && ended ? (
          <EndpointRow
            icon={<ArrowRightIcon />}
            label={intl.formatMessage(
              { id: "components.datePropertyEditor.endDate", defaultMessage: "{label} end date" },
              { label },
            )}
            day={last}
            revision={source}
            active={choosingEnd}
            disabled={disabled}
            onActivate={() => setEndpoint("end")}
            onCommit={(day) => {
              const next = day === null ? withEnd(value, false) : endingOn(value, day);
              if (!next)
                return intl.formatMessage({
                  id: "components.datePropertyEditor.endBeforeStart",
                  defaultMessage: "The end can’t be before the start",
                });
              onChange(next);
              return null;
            }}
            onCancel={onClose}
          >
            {timed ? (
              <TimeField
                className="w-20 text-right"
                label={intl.formatMessage(
                  {
                    id: "components.datePropertyEditor.endTime",
                    defaultMessage: "{label} end time",
                  },
                  { label },
                )}
                value={slotEnd(value.slot)}
                after={slotStart(value.slot)}
                onFocus={() => setEndpoint("end")}
                onChange={(end) => onChange(endingAt(value, end))}
              />
            ) : null}
          </EndpointRow>
        ) : null}
      </div>
      <div onPointerDownCapture={replaceTypedDay}>
        <DeferredDateCalendar
          selected={first === null ? undefined : instantOf(first * DAY_MINUTES)}
          rangeEnd={last === null ? undefined : instantOf(last * DAY_MINUTES)}
          disabled={disabled}
          month={month}
          onMonthChange={setMonth}
          onToday={() => {
            setMonth(new Date());
            chooseDay(today());
          }}
          onSelect={(_, day) => chooseDay(Math.floor(wallTime(day) / DAY_MINUTES))}
        />
      </div>
      <div className="h-px bg-token-foreground/8" />
      <div className="p-1">
        {dayOnly ? null : (
          <>
            <MenuSwitchRow
              icon={<ArrowRightIcon />}
              label={intl.formatMessage({
                id: "components.datePropertyEditor.end",
                defaultMessage: "End date",
              })}
              checked={ended}
              disabled={disabled || !value}
              onToggle={() => {
                if (!value) return;
                onChange(withEnd(value, !ended));
                setEndpoint(ended ? "start" : "end");
              }}
            />
            <MenuSwitchRow
              icon={<ClockIcon />}
              label={intl.formatMessage({
                id: "schedule.editor.time",
                defaultMessage: "Time",
              })}
              checked={timed}
              disabled={disabled || !value}
              onToggle={() => {
                if (value) onChange(withTime(value, timed ? null : defaultStart(first!)));
              }}
            />
          </>
        )}
        <button
          type="button"
          disabled={disabled || !value}
          onPointerDownCapture={replaceTypedDay}
          onClick={() => {
            onChange(null);
            onClose();
          }}
          className={cn(
            nodexMenuRowClassName,
            "w-full text-left text-token-description-foreground enabled:hover:bg-token-list-hover-background disabled:opacity-40",
          )}
        >
          {intl.formatMessage({
            id: "components.datePropertyEditor.clear",
            defaultMessage: "Clear",
          })}
        </button>
      </div>
    </div>
  );
}
