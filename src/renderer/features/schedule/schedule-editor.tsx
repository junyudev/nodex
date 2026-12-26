import { useState, type ReactNode } from "react";
import {
  BellIcon,
  CheckmarkIcon,
  ClockIcon,
  GlobeIcon,
  PlusIcon,
  RepeatIcon,
} from "@/components/shared/icons";
import { DeferredDateCalendar } from "@/components/ui/deferred-date-calendar";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSelectedIcon,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import { NodexMenuRowContent, nodexMenuRowClassName } from "@/components/ui/menu-row";
import { NodexCompactFramedInput } from "@/components/ui/input";
import { MenuSwitchRow } from "@/components/ui/menu-switch-row";
import { NodexPopover, NodexPopoverContent, NodexPopoverTrigger } from "@/components/ui/popover";
import { useIntl } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  allDaySlot,
  DAY_MINUTES,
  dayNumber,
  dayText,
  instantOf,
  isAllDaySlot,
  slotEnd,
  slotStart,
  timedSlot,
  wallTime,
  type PageSchedule,
  type ScheduleFrequency,
  type ScheduleOccurrence,
  type ScheduleRepeat,
  type ScheduleSlot,
} from "../../../shared/page-schedule";
import { useScheduleActions } from "./schedule-actions";
import {
  defaultStart,
  formatDuration,
  formatReminder,
  formatReminders,
  formatRepeat,
  formatSlot,
  formatWeekday,
  isEveryWorkday,
  orderedWeekdays,
  repeatWeekdays,
  today,
} from "./schedule-format";
import { readerZone } from "./schedule-runtime";
import { isSuggested, SuggestionList } from "./schedule-suggestions";
import { TimeField } from "./time-field";

const TIMED_REMINDERS = [0, 5, 10, 30, 60, 1440];
/** Nine on the day, nine the day before, nine a week before. */
const ALL_DAY_REMINDERS = [0, 1440, 7 * 1440];
const DEFAULT_MINUTES = 60;

const dayOf = (wall: number): number => Math.floor(wall / DAY_MINUTES);

function EditorRow({
  icon,
  label,
  value,
  children,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly value: string;
  readonly children: ReactNode;
}) {
  return (
    <NodexDropdownMenu
      side="right"
      align="start"
      contentClassName="min-w-48"
      contentMaxHeight="list"
      triggerButton={
        <button
          type="button"
          className={cn(
            nodexMenuRowClassName,
            "group w-full hover:bg-token-list-hover-background focus-visible:bg-token-list-hover-background",
          )}
        >
          <NodexMenuRowContent leading={icon} labelClassName="flex items-center gap-3">
            <span className="shrink-0">{label}</span>
            <span className="min-w-0 flex-1 truncate text-right text-token-description-foreground">
              {value}
            </span>
          </NodexMenuRowContent>
        </button>
      }
    >
      {children}
    </NodexDropdownMenu>
  );
}

const choiceSlot = (selected: boolean) => (selected ? <NodexDropdownSelectedIcon /> : undefined);

function RepeatRow({
  repeat,
  start,
  onChange,
}: {
  readonly repeat: ScheduleRepeat | null;
  readonly start: string;
  readonly onChange: (repeat: ScheduleRepeat | null) => void;
}) {
  const intl = useIntl();
  const label = intl.formatMessage({ id: "schedule.editor.repeat", defaultMessage: "Repeat" });
  const [customizing, setCustomizing] = useState(false);
  const every = (frequency: ScheduleFrequency): ScheduleRepeat => ({ frequency, interval: 1 });
  const presets: readonly ScheduleRepeat[] = [
    every("daily"),
    { ...every("weekly"), weekdays: [1, 2, 3, 4, 5] },
    every("weekly"),
    every("monthly"),
    every("yearly"),
  ];
  const same = (left: ScheduleRepeat, right: ScheduleRepeat) =>
    left.frequency === right.frequency &&
    left.interval === right.interval &&
    isEveryWorkday(left) === isEveryWorkday(right) &&
    (left.frequency !== "weekly" ||
      isEveryWorkday(left) ||
      repeatWeekdays(left, start).join() === repeatWeekdays(right, start).join());
  const preset = repeat && presets.find((item) => same(repeat, item));
  return (
    <>
      <EditorRow
        icon={<RepeatIcon />}
        label={label}
        value={
          repeat
            ? // The day it ends stands right below while the rule is open.
              formatRepeat(intl, customizing ? { ...repeat, until: null } : repeat, start)
            : intl.formatMessage({ id: "schedule.editor.never", defaultMessage: "Never" })
        }
      >
        <NodexDropdownItem onSelect={() => onChange(null)} rightSlot={choiceSlot(!repeat)}>
          {intl.formatMessage({ id: "schedule.editor.never", defaultMessage: "Never" })}
        </NodexDropdownItem>
        <NodexDropdownSeparator />
        {presets.map((item) => (
          <NodexDropdownItem
            key={formatRepeat(intl, item, start)}
            onSelect={() => {
              setCustomizing(false);
              onChange({ ...item, ...(repeat?.until ? { until: repeat.until } : {}) });
            }}
            rightSlot={choiceSlot(item === preset)}
          >
            {formatRepeat(intl, item, start)}
          </NodexDropdownItem>
        ))}
        <NodexDropdownSeparator />
        <NodexDropdownItem
          onSelect={() => {
            setCustomizing(true);
            if (!repeat) onChange(every("weekly"));
          }}
          rightSlot={choiceSlot(repeat !== null && !preset)}
        >
          {intl.formatMessage({ id: "schedule.editor.customRepeat", defaultMessage: "Custom…" })}
        </NodexDropdownItem>
      </EditorRow>
      {repeat && customizing ? (
        <RepeatDetail repeat={repeat} start={start} onChange={onChange} />
      ) : null}
    </>
  );
}

/** How often, on which weekdays, and until when, for a repeat no preset names. */
function RepeatDetail({
  repeat,
  start,
  onChange,
}: {
  readonly repeat: ScheduleRepeat;
  readonly start: string;
  readonly onChange: (repeat: ScheduleRepeat) => void;
}) {
  const intl = useIntl();
  const [interval, setInterval] = useState<string | null>(null);
  const weekdays = repeatWeekdays(repeat, start);
  const commitInterval = () => {
    const next = Number(interval);
    setInterval(null);
    if (!Number.isInteger(next) || next < 1 || next > 999 || next === repeat.interval) return;
    onChange({ ...repeat, interval: next });
  };
  return (
    <div className="flex flex-col gap-1.5 pt-0.5 pr-2 pb-1.5 pl-8">
      <label className="flex items-center gap-1.5 text-sm text-token-description-foreground">
        {intl.formatMessage(
          {
            id: "schedule.editor.every",
            defaultMessage:
              "Every <input></input> {frequency, select, daily {{interval, plural, one {day} other {days}}} weekly {{interval, plural, one {week} other {weeks}}} monthly {{interval, plural, one {month} other {months}}} other {{interval, plural, one {year} other {years}}}}",
          },
          {
            interval: repeat.interval,
            frequency: repeat.frequency,
            input: () => (
              <NodexCompactFramedInput
                key="interval"
                inputMode="numeric"
                value={interval ?? String(repeat.interval)}
                aria-label={intl.formatMessage({
                  id: "schedule.editor.interval",
                  defaultMessage: "Repeat interval",
                })}
                onChange={(event) => setInterval(event.target.value)}
                onBlur={commitInterval}
                onKeyDown={(event) => {
                  if (event.key === "Enter") commitInterval();
                }}
                className="h-6 w-9 text-center tabular-nums"
              />
            ),
          },
        )}
      </label>
      {repeat.frequency === "weekly" ? (
        <div className="flex gap-0.5">
          {orderedWeekdays(intl.locale).map((weekday) => {
            const chosen = weekdays.includes(weekday);
            return (
              <button
                key={weekday}
                type="button"
                aria-pressed={chosen}
                aria-label={formatWeekday(intl, weekday, "long")}
                onClick={() => {
                  const next = chosen
                    ? weekdays.filter((item) => item !== weekday)
                    : [...weekdays, weekday];
                  if (next.length > 0)
                    onChange({ ...repeat, weekdays: next.sort((left, right) => left - right) });
                }}
                className={cn(
                  "flex size-6 items-center justify-center rounded-full text-xs outline-hidden focus-visible:ring-2 focus-visible:ring-token-focus-border",
                  chosen
                    ? "bg-token-foreground/10 font-medium text-token-foreground"
                    : "text-token-description-foreground hover:bg-token-foreground/5",
                )}
              >
                {formatWeekday(intl, weekday, "narrow")}
              </button>
            );
          })}
        </div>
      ) : null}
      <UntilField
        until={repeat.until ?? null}
        from={dayNumber(start.slice(0, 10))}
        onChange={(until) => {
          const { until: _, ...endless } = repeat;
          onChange(until ? { ...endless, until } : endless);
        }}
      />
    </div>
  );
}

/** The last day a repeat may fall on, or none. */
function UntilField({
  until,
  from,
  onChange,
}: {
  readonly until: string | null;
  readonly from: number;
  readonly onChange: (until: string | null) => void;
}) {
  const intl = useIntl();
  const dateOf = (day: number) => instantOf(day * DAY_MINUTES);
  const last = until === null ? null : dateOf(dayNumber(until));
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(last ?? dateOf(from));
  const label = intl.formatMessage({ id: "schedule.editor.until", defaultMessage: "Until" });
  const noEnd = intl.formatMessage({ id: "schedule.editor.noEnd", defaultMessage: "No end" });
  const choose = (next: string | null) => {
    setOpen(false);
    onChange(next);
  };
  return (
    <div className="flex items-center gap-1.5 text-sm text-token-description-foreground">
      {label}
      <NodexPopover open={open} onOpenChange={setOpen}>
        <NodexPopoverTrigger>
          <button
            type="button"
            aria-label={label}
            className="h-6 rounded-md bg-token-foreground/5 px-2 text-token-foreground tabular-nums outline-hidden hover:bg-token-foreground/10 focus-visible:ring-2 focus-visible:ring-token-focus-border"
          >
            {last
              ? intl.formatDate(last, { year: "numeric", month: "short", day: "numeric" })
              : noEnd}
          </button>
        </NodexPopoverTrigger>
        <NodexPopoverContent side="right" align="center" className="w-64 p-0 pt-1">
          <DeferredDateCalendar
            {...(last ? { selected: last } : {})}
            minDate={dateOf(from)}
            month={month}
            onMonthChange={setMonth}
            onToday={() => setMonth(new Date())}
            onSelect={(_, day) => choose(dayText(dayOf(wallTime(day))))}
          />
          {until ? (
            <div className="flex border-t-[0.5px] border-token-foreground/8 p-1">
              <FooterButton onClick={() => choose(null)}>{noEnd}</FooterButton>
            </div>
          ) : null}
        </NodexPopoverContent>
      </NodexPopover>
    </div>
  );
}

function ReminderRow({
  reminders,
  allDay,
  onChange,
}: {
  readonly reminders: readonly number[];
  readonly allDay: boolean;
  readonly onChange: (reminders: number[]) => void;
}) {
  const intl = useIntl();
  const choices = [...new Set([...(allDay ? ALL_DAY_REMINDERS : TIMED_REMINDERS), ...reminders])];
  return (
    <EditorRow
      icon={<BellIcon />}
      label={intl.formatMessage({ id: "schedule.editor.reminder", defaultMessage: "Reminder" })}
      value={
        reminders.length === 0
          ? intl.formatMessage({ id: "schedule.editor.none", defaultMessage: "None" })
          : formatReminders(intl, reminders, allDay)
      }
    >
      {choices
        .sort((left, right) => left - right)
        .map((minutes) => (
          <NodexDropdownItem
            key={minutes}
            closeOnClick={false}
            rightSlot={choiceSlot(reminders.includes(minutes))}
            onSelect={() =>
              onChange(
                reminders.includes(minutes)
                  ? reminders.filter((item) => item !== minutes)
                  : [...reminders, minutes].sort((left, right) => left - right),
              )
            }
          >
            {formatReminder(intl, minutes, allDay)}
          </NodexDropdownItem>
        ))}
    </EditorRow>
  );
}

const zoneCity = (zone: string): string => zone.split("/").at(-1)!.replaceAll("_", " ");

function ZoneRow({
  zone,
  onChange,
}: {
  readonly zone: string | null;
  readonly onChange: (zone: string | null) => void;
}) {
  const intl = useIntl();
  const [query, setQuery] = useState("");
  const own = readerZone();
  const follows = intl.formatMessage({
    id: "schedule.editor.followsClock",
    defaultMessage: "Follows my clock",
  });
  const words = query.trim().toLowerCase().replaceAll(" ", "_");
  const zones = words
    ? Intl.supportedValuesOf("timeZone")
        .filter((item) => item.toLowerCase().includes(words))
        .slice(0, 40)
    : [...new Set([...(zone ? [zone] : []), own])];
  return (
    <NodexDropdownMenu
      side="right"
      align="start"
      contentClassName="w-64"
      contentMaxHeight="list"
      search={{
        query,
        onQueryChange: setQuery,
        placeholder: intl.formatMessage({
          id: "schedule.editor.searchZones",
          defaultMessage: "Search cities",
        }),
      }}
      triggerButton={
        <button
          type="button"
          className={cn(
            nodexMenuRowClassName,
            "group w-full hover:bg-token-list-hover-background focus-visible:bg-token-list-hover-background",
          )}
        >
          <NodexMenuRowContent leading={<GlobeIcon />} labelClassName="flex items-center gap-3">
            <span className="shrink-0">
              {intl.formatMessage({ id: "schedule.editor.zone", defaultMessage: "Time zone" })}
            </span>
            <span className="min-w-0 flex-1 truncate text-right text-token-description-foreground">
              {zone ? zoneCity(zone) : follows}
            </span>
          </NodexMenuRowContent>
        </button>
      }
    >
      {words ? null : (
        <NodexDropdownItem onSelect={() => onChange(null)} rightSlot={choiceSlot(zone === null)}>
          {follows}
        </NodexDropdownItem>
      )}
      {zones.map((item) => (
        <NodexDropdownItem
          key={item}
          onSelect={() => onChange(item)}
          rightSlot={choiceSlot(zone === item)}
          subText={item.includes("/") ? item.split("/")[0]!.replaceAll("_", " ") : undefined}
        >
          {zoneCity(item)}
        </NodexDropdownItem>
      ))}
    </NodexDropdownMenu>
  );
}

/** The other times of the same Page: earlier sittings, planned ones, and what a repeat makes next. */
function OccurrenceList({
  occurrences,
  selected,
  onSelect,
  onDone,
}: {
  readonly occurrences: readonly ScheduleOccurrence[];
  readonly selected: string | null;
  readonly onSelect: (key: string) => void;
  readonly onDone: (occurrence: ScheduleOccurrence) => void;
}) {
  const intl = useIntl();
  return (
    <ul className="max-h-36 overflow-y-auto">
      {occurrences.map((occurrence) => (
        <li
          key={occurrence.key}
          className={cn(
            "flex h-7 items-center gap-2 rounded-lg px-2",
            occurrence.key === selected
              ? "bg-token-foreground/10"
              : "hover:bg-token-list-hover-background",
          )}
        >
          <DoneMark
            done={occurrence.done}
            label={formatSlot(intl, occurrence.slot)}
            onToggle={() => onDone(occurrence)}
          />
          <button
            type="button"
            aria-current={occurrence.key === selected || undefined}
            onClick={() => onSelect(occurrence.key)}
            className={cn(
              "h-full min-w-0 flex-1 truncate text-left text-sm outline-hidden focus-visible:underline",
              occurrence.done ? "text-token-description-foreground" : "text-token-foreground",
            )}
          >
            {formatSlot(intl, occurrence.slot)}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Settles one occurrence without leaving the place it is shown. */
export function DoneMark({
  done,
  label,
  onToggle,
  className,
}: {
  readonly done: boolean;
  readonly label: string;
  readonly onToggle: () => void;
  readonly className?: string;
}) {
  const intl = useIntl();
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={done}
      aria-label={intl.formatMessage(
        { id: "schedule.editor.markDone", defaultMessage: "Done: {label}" },
        { label },
      )}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className={cn(
        "flex size-3.5 shrink-0 items-center justify-center rounded-full border border-current opacity-60 outline-hidden hover:opacity-100 focus-visible:ring-2 focus-visible:ring-token-focus-border",
        done && "opacity-100",
        className,
      )}
    >
      {done ? <CheckmarkIcon className="size-2.5" /> : null}
    </button>
  );
}

function EndpointField({
  label,
  day,
  active,
  onActivate,
  children,
}: {
  readonly label: string;
  readonly day: number;
  readonly active: boolean;
  readonly onActivate: () => void;
  readonly children: ReactNode;
}) {
  const intl = useIntl();
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        "flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-token-foreground/5 px-2",
        active && "ring-1 ring-token-focus-border ring-inset",
      )}
    >
      <button
        type="button"
        aria-pressed={active}
        onClick={onActivate}
        className="min-w-0 shrink-0 text-sm text-token-foreground outline-hidden focus-visible:underline"
      >
        {intl.formatDate(instantOf(day * DAY_MINUTES), { month: "short", day: "numeric" })}
      </button>
      {children}
    </div>
  );
}

/**
 * Everything one Page's schedule can say, edited in place: each choice is saved as it is made.
 * `opened` is about one occurrence, the calendar block that was pressed, whose other times stand in
 * the calendar around it. It may lie further back in a repeat than the times the schedule lists.
 */
export function ScheduleEditor({
  pageId,
  schedule,
  opened,
  onPlace,
  onClose,
}: {
  readonly pageId: string;
  readonly schedule: PageSchedule | null;
  readonly opened?: ScheduleOccurrence;
  /** Takes the chosen time instead, for a Page that is only waiting for one. */
  readonly onPlace?: (slot: ScheduleSlot) => void;
  readonly onClose: () => void;
}) {
  const intl = useIntl();
  const actions = useScheduleActions();
  const [selectedKey, setSelectedKey] = useState<string | null>(opened?.key ?? null);
  const [adding, setAdding] = useState(false);
  const listed = schedule?.occurrences.filter((item) => !isSuggested(item)) ?? [];
  const planned =
    opened && schedule && !listed.some((item) => item.key === opened.key)
      ? [...listed, opened].sort((left, right) => slotStart(left.slot) - slotStart(right.slot))
      : listed;
  const occurrence = adding
    ? null
    : (planned.find((item) => item.key === selectedKey) ?? schedule?.current ?? null);
  const slot = occurrence?.slot ?? null;
  const allDay = slot ? isAllDaySlot(slot) : true;
  const start = slot ? slotStart(slot) : null;
  const end = slot ? slotEnd(slot) : null;
  const firstDay = start === null ? null : dayOf(start);
  // An all-day end is the day it lasts through; midnight ends the day before.
  const lastDay = end === null ? null : dayOf(end - 1);
  const [endpoint, setEndpoint] = useState<"start" | "end">("start");
  const [month, setMonth] = useState(() => instantOf((firstDay ?? today()) * DAY_MINUTES));

  const write = (next: ScheduleSlot) => {
    if (onPlace) {
      onPlace(next);
      return;
    }
    if (occurrence) {
      void actions.move({ pageId, ...occurrence }, next);
      return;
    }
    setAdding(false);
    void actions
      .apply(
        pageId,
        schedule?.current ? { kind: "add_occurrence", slot: next } : { kind: "set", slot: next },
      )
      .then(() => setSelectedKey(opened?.key ?? null));
  };

  const chooseDay = (day: number) => {
    if (!slot || start === null || end === null || firstDay === null || lastDay === null) {
      write(allDaySlot(day, 1));
      return;
    }
    if (endpoint === "end") {
      if (day < firstDay) return;
      if (allDay) write(allDaySlot(firstDay, day - firstDay + 1));
      else {
        const next = end + (day - lastDay) * DAY_MINUTES;
        if (next > start) write(timedSlot(start, next - start));
      }
      return;
    }
    write(
      allDay
        ? allDaySlot(day, slot.length)
        : timedSlot(start + (day - firstDay) * DAY_MINUTES, slot.length),
    );
  };

  const toggleAllDay = () => {
    if (firstDay === null || lastDay === null) return;
    write(
      allDay
        ? timedSlot(defaultStart(firstDay), DEFAULT_MINUTES)
        : allDaySlot(firstDay, lastDay - firstDay + 1),
    );
  };

  return (
    <div className="flex flex-col text-token-foreground">
      {opened ? null : (
        <SuggestionList
          pageId={pageId}
          occurrences={schedule?.occurrences.filter(isSuggested) ?? []}
        />
      )}
      <div className="flex items-center gap-1 px-2 pt-2">
        <EndpointField
          label={intl.formatMessage({ id: "schedule.editor.start", defaultMessage: "Start" })}
          day={firstDay ?? today()}
          active={slot !== null && endpoint === "start"}
          onActivate={() => setEndpoint("start")}
        >
          {allDay || start === null ? null : (
            <TimeField
              className="flex-1"
              label={intl.formatMessage({
                id: "schedule.editor.startTime",
                defaultMessage: "Start time",
              })}
              value={start}
              onChange={(next) => write(timedSlot(next, slot!.length))}
            />
          )}
        </EndpointField>
        <EndpointField
          label={intl.formatMessage({ id: "schedule.editor.end", defaultMessage: "End" })}
          day={lastDay ?? today()}
          active={slot !== null && endpoint === "end"}
          onActivate={() => setEndpoint("end")}
        >
          {allDay || start === null || end === null ? null : (
            <TimeField
              className="flex-1"
              label={intl.formatMessage({
                id: "schedule.editor.endTime",
                defaultMessage: "End time",
              })}
              value={end}
              after={start}
              onChange={(next) => write(timedSlot(start, next - start))}
            />
          )}
        </EndpointField>
      </div>
      <DeferredDateCalendar
        selected={firstDay === null ? undefined : instantOf(firstDay * DAY_MINUTES)}
        rangeEnd={lastDay === null ? undefined : instantOf(lastDay * DAY_MINUTES)}
        month={month}
        onMonthChange={setMonth}
        onToday={() => {
          setMonth(new Date());
          chooseDay(today());
        }}
        onSelect={(_, day) => chooseDay(dayOf(wallTime(day)))}
      />
      <div className="h-px bg-token-foreground/8" />
      <div className="p-1">
        <MenuSwitchRow
          icon={<ClockIcon />}
          label={intl.formatMessage({ id: "schedule.editor.time", defaultMessage: "Time" })}
          checked={!allDay}
          disabled={!slot}
          onToggle={toggleAllDay}
          value={
            !slot
              ? null
              : allDay
                ? slot.length === 1
                  ? intl.formatMessage({
                      id: "schedule.editor.allDay",
                      defaultMessage: "All day",
                    })
                  : intl.formatMessage(
                      {
                        id: "schedule.editor.days",
                        defaultMessage: "{count, plural, one {# day} other {# days}}",
                      },
                      { count: slot.length },
                    )
                : formatDuration(intl, slot.length)
          }
        />
        {occurrence && schedule ? (
          <>
            <RepeatRow
              repeat={schedule.repeat ?? null}
              start={occurrence.slot.start}
              onChange={(repeat) =>
                void actions.apply(pageId, { kind: "set_repeat", key: occurrence.key, repeat })
              }
            />
            <ReminderRow
              reminders={schedule.reminders}
              allDay={allDay}
              onChange={(reminders) =>
                void actions.apply(pageId, { kind: "set_reminders", reminders })
              }
            />
            {allDay ? null : (
              <ZoneRow
                zone={schedule.zone ?? null}
                onChange={(zone) => void actions.apply(pageId, { kind: "set_zone", zone })}
              />
            )}
          </>
        ) : null}
      </div>
      {!opened && planned.length > 1 ? (
        <>
          <div className="h-px bg-token-foreground/8" />
          <div className="p-1">
            <OccurrenceList
              occurrences={planned}
              selected={occurrence?.key ?? null}
              onSelect={(key) => {
                setAdding(false);
                setSelectedKey(key);
                const next = planned.find((item) => item.key === key);
                if (next) setMonth(instantOf(slotStart(next.slot)));
              }}
              onDone={(item) => void actions.setDone({ pageId, key: item.key }, !item.done)}
            />
          </div>
        </>
      ) : null}
      {schedule?.current ? (
        <>
          <div className="h-px bg-token-foreground/8" />
          <div className="flex items-center p-1">
            <FooterButton onClick={() => setAdding(true)} pressed={adding}>
              <PlusIcon className="icon-2xs" />
              {adding
                ? intl.formatMessage({
                    id: "schedule.editor.pickDay",
                    defaultMessage: "Pick a day",
                  })
                : intl.formatMessage({
                    id: "schedule.editor.anotherTime",
                    defaultMessage: "Another time",
                  })}
            </FooterButton>
            <span className="flex-1" />
            {occurrence?.repeating ? (
              <FooterButton onClick={() => void actions.remove({ pageId, ...occurrence })}>
                {intl.formatMessage({
                  id: "schedule.editor.skip",
                  defaultMessage: "Skip this one",
                })}
              </FooterButton>
            ) : null}
            <FooterButton
              onClick={() => {
                onClose();
                if (occurrence && !occurrence.repeating && planned.length > 1)
                  void actions.remove({ pageId, ...occurrence });
                else void actions.clear(pageId);
              }}
            >
              {intl.formatMessage({ id: "schedule.editor.clear", defaultMessage: "Clear" })}
            </FooterButton>
          </div>
        </>
      ) : null}
    </div>
  );
}

function FooterButton({
  pressed = false,
  onClick,
  children,
}: {
  readonly pressed?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed || undefined}
      onClick={onClick}
      className={cn(
        "flex h-7 items-center gap-1.5 rounded-lg px-2 text-sm text-token-description-foreground outline-hidden hover:bg-token-list-hover-background hover:text-token-foreground focus-visible:ring-2 focus-visible:ring-token-focus-border",
        pressed && "bg-token-foreground/10 text-token-foreground",
      )}
    >
      {children}
    </button>
  );
}
