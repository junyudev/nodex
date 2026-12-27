import type { ReactNode } from "react";
import {
  CheckmarkIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PanelRightHiddenIcon,
  PanelRightVisibleIcon,
  PlusIcon,
  SidebarViewOptionsIcon,
} from "@/components/shared/icons";
import { NodexIconButton } from "@/components/ui/button";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSelectedIcon,
} from "@/components/ui/dropdown";
import { NodexSegmentedControl } from "@/components/ui/segmented-control";
import { useIntl, type IntlShape } from "@/lib/i18n";
import { DAY_MINUTES, dayText, instantOf } from "../../../../shared/page-schedule";
import { readsLunarDays } from "../lunar-day";
import { formatDayRange, today } from "../schedule-format";
import type { CalendarMode } from "./calendar-model";
import type { CalendarPlace } from "./calendar-place";
import { setNightHours, useNightHours } from "./night-hours";

const dayDate = (day: number): Date => instantOf(day * DAY_MINUTES);

/** The days on screen, said the way people say them: a day, a span or a month. */
export const formatDays = (
  intl: IntlShape,
  mode: CalendarMode,
  day: number,
  days: readonly number[],
): string => {
  if (mode === "month") return intl.formatDate(dayDate(day), { year: "numeric", month: "long" });
  const year =
    dayText(days[0]!).slice(0, 4) === dayText(today()).slice(0, 4) &&
    dayText(days.at(-1)!).slice(0, 4) === dayText(today()).slice(0, 4)
      ? {}
      : ({ year: "numeric" } as const);
  if (mode === "day")
    return intl.formatDate(dayDate(day), {
      ...year,
      month: "long",
      day: "numeric",
      weekday: "long",
    });
  return formatDayRange(intl, days[0]!, days.at(-1)!, { ...year, month: "long" });
};

export function CalendarToolbar({
  mode,
  days,
  place,
  trayTitle,
  notice,
  onStep,
  onToday,
  onMode,
  onChange,
  onNew,
  onToggleTray,
}: {
  readonly mode: CalendarMode;
  readonly days: readonly number[];
  readonly place: CalendarPlace;
  readonly trayTitle: string;
  /** What went wrong with the read behind the days, if anything did. */
  readonly notice: ReactNode;
  readonly onStep: (by: number) => void;
  readonly onToday: () => void;
  readonly onMode: (mode: CalendarMode) => void;
  readonly onChange: (change: Partial<CalendarPlace>) => void;
  readonly onNew: () => void;
  readonly onToggleTray: () => void;
}) {
  const intl = useIntl();
  const night = useNightHours();
  const modes = [
    {
      value: "day",
      label: intl.formatMessage({ id: "schedule.calendar.modeDay", defaultMessage: "Day" }),
    },
    {
      value: "three",
      label: intl.formatMessage({ id: "schedule.calendar.modeThree", defaultMessage: "3 days" }),
    },
    {
      value: "week",
      label: intl.formatMessage({ id: "schedule.calendar.modeWeek", defaultMessage: "Week" }),
    },
    {
      value: "month",
      label: intl.formatMessage({ id: "schedule.calendar.modeMonth", defaultMessage: "Month" }),
    },
  ] as const satisfies readonly { readonly value: CalendarMode; readonly label: string }[];
  const modesLabel = intl.formatMessage({
    id: "schedule.calendar.modes",
    defaultMessage: "Days shown",
  });
  const options = [
    {
      id: "weekends",
      label: intl.formatMessage({ id: "schedule.calendar.weekends", defaultMessage: "Weekends" }),
      shown: place.weekends,
      toggle: () => onChange({ weekends: !place.weekends }),
    },
    {
      id: "finished",
      label: intl.formatMessage({
        id: "schedule.calendar.finished",
        defaultMessage: "Finished work",
      }),
      shown: place.finished,
      toggle: () => onChange({ finished: !place.finished }),
    },
    ...(mode === "month"
      ? []
      : [
          {
            id: "night",
            label: intl.formatMessage({
              id: "schedule.calendar.night",
              defaultMessage: "Night hours",
            }),
            shown: !night.folded,
            toggle: () => setNightHours({ folded: !night.folded }),
          },
        ]),
    ...(readsLunarDays(intl.locale)
      ? [
          {
            id: "lunar",
            label: intl.formatMessage({
              id: "schedule.calendar.lunar",
              defaultMessage: "Lunar dates",
            }),
            shown: place.lunar,
            toggle: () => onChange({ lunar: !place.lunar }),
          },
        ]
      : []),
  ];
  return (
    <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-1 px-3">
      <h2 className="mr-1 min-w-0 truncate text-base font-medium text-token-foreground tabular-nums">
        {formatDays(intl, mode, place.day, days)}
      </h2>
      <NodexIconButton
        icon={PreviousIcon}
        size="sm"
        ariaLabel={intl.formatMessage({
          id: "schedule.calendar.previous",
          defaultMessage: "Earlier",
        })}
        onClick={() => onStep(-1)}
      />
      <button
        type="button"
        onClick={onToday}
        className="h-7 shrink-0 rounded-md px-2 text-sm text-token-text-secondary outline-hidden hover:bg-token-foreground/5 hover:text-token-foreground focus-visible:ring-2 focus-visible:ring-token-focus-border"
      >
        {intl.formatMessage({ id: "schedule.format.today", defaultMessage: "Today" })}
      </button>
      <NodexIconButton
        icon={ChevronRightIcon}
        size="sm"
        ariaLabel={intl.formatMessage({ id: "schedule.calendar.next", defaultMessage: "Later" })}
        onClick={() => onStep(1)}
      />
      {notice ? (
        // Beside the days where there is room, and a line of its own where there is not.
        <span className="order-last flex w-full min-w-0 pb-1.5 text-xs text-token-description-foreground @3xl/calendar:order-none @3xl/calendar:w-auto @3xl/calendar:flex-1 @3xl/calendar:justify-center @3xl/calendar:px-2 @3xl/calendar:pb-0">
          {notice}
        </span>
      ) : null}
      <div className="ml-auto hidden @2xl/calendar:block">
        <NodexSegmentedControl
          size="sm"
          ariaLabel={modesLabel}
          value={mode}
          onChange={onMode}
          options={modes}
        />
      </div>
      <div className="ml-auto @2xl/calendar:hidden">
        <NodexDropdownMenu
          align="end"
          contentWidth="xs"
          triggerButton={
            <button
              type="button"
              aria-label={modesLabel}
              className="flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-sm text-token-text-secondary outline-hidden hover:bg-token-foreground/5 hover:text-token-foreground"
            >
              {modes.find((item) => item.value === mode)?.label}
              <ChevronDownIcon className="size-3" />
            </button>
          }
        >
          {modes.map((item) => (
            <NodexDropdownItem
              key={item.value}
              onSelect={() => onMode(item.value)}
              rightSlot={item.value === mode ? <NodexDropdownSelectedIcon /> : undefined}
            >
              {item.label}
            </NodexDropdownItem>
          ))}
        </NodexDropdownMenu>
      </div>
      <NodexDropdownMenu
        align="end"
        contentWidth="sm"
        triggerButton={
          <NodexIconButton
            icon={SidebarViewOptionsIcon}
            size="sm"
            ariaLabel={intl.formatMessage({
              id: "schedule.calendar.options",
              defaultMessage: "What to show",
            })}
          />
        }
      >
        {options.map((option) => (
          <NodexDropdownItem
            key={option.id}
            closeOnClick={false}
            role="menuitemcheckbox"
            aria-checked={option.shown}
            onSelect={option.toggle}
            rightSlot={option.shown ? <CheckmarkIcon className="icon-2xs" /> : undefined}
          >
            {option.label}
          </NodexDropdownItem>
        ))}
      </NodexDropdownMenu>
      <NodexIconButton
        icon={place.tray === false ? PanelRightHiddenIcon : PanelRightVisibleIcon}
        size="sm"
        ariaLabel={trayTitle}
        onClick={onToggleTray}
      />
      <NodexIconButton
        icon={PlusIcon}
        size="sm"
        ariaLabel={intl.formatMessage({
          id: "schedule.calendar.newPage",
          defaultMessage: "New Page",
        })}
        onClick={onNew}
      />
    </div>
  );
}

function PreviousIcon({ className }: { readonly className?: string }) {
  return <ChevronRightIcon className={`${className ?? ""} rotate-180`} />;
}
