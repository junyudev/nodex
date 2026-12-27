import { useState } from "react";
import { ChevronRightIcon } from "@/components/shared/icons";
import { NodexIconButton } from "@/components/ui/button";
import { useIntl } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  DAY_MINUTES,
  dayText,
  instantOf,
  slotEnd,
  slotStart,
  type Calendar,
  type CalendarScope,
} from "../../../../shared/page-schedule";
import { addMonths, dayOf, firstDayOfMonth, startOfWeek } from "../calendar/calendar-model";
import { calendarZone } from "../calendar/use-calendar-drag";
import { firstWeekday, today } from "../schedule-format";
import { useCalendar } from "../schedule-runtime";

const WEEKS = 6;

const busyDays = (calendar: Calendar | null): ReadonlySet<number> => {
  const days = new Set<number>();
  for (const { slot, placement } of calendar?.entries ?? []) {
    if (placement.kind !== "occurrence" || placement.done) continue;
    for (let day = dayOf(slotStart(slot)); day <= dayOf(slotEnd(slot) - 1); day += 1) days.add(day);
  }
  return days;
};

/** A month at a glance: where the calendar is, which days hold something, and a way to any day. */
export function MiniMonth({
  scope,
  shown,
  onChoose,
}: {
  readonly scope: CalendarScope;
  /** The days the calendar beside this is showing. */
  readonly shown: readonly number[];
  readonly onChoose: (day: number) => void;
}) {
  const intl = useIntl();
  const anchor = shown[Math.floor(shown.length / 2)] ?? today();
  const [browsed, setBrowsed] = useState<{ readonly from: number; readonly month: number } | null>(
    null,
  );
  // Looking around lasts until the calendar itself moves.
  const month = browsed?.from === anchor ? browsed.month : firstDayOfMonth(anchor);
  const first = startOfWeek(month, firstWeekday(intl.locale));
  const days = Array.from({ length: WEEKS * 7 }, (_, index) => first + index);
  const { calendar } = useCalendar(scope, dayText(first), dayText(first + WEEKS * 7 - 1));
  const busy = busyDays(calendar);
  const present = today();
  const visible = new Set(shown);
  const date = (day: number) => instantOf(day * DAY_MINUTES);
  const step = (by: number) => setBrowsed({ from: anchor, month: addMonths(month, by) });
  return (
    <div className="px-row-x select-none">
      <div className="flex h-7 items-center pr-0.5 pl-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-token-foreground">
          {intl.formatDate(date(month), { year: "numeric", month: "long" })}
        </span>
        <NodexIconButton
          icon={PreviousIcon}
          size="sm"
          ariaLabel={intl.formatMessage({
            id: "schedule.home.previousMonth",
            defaultMessage: "Previous month",
          })}
          onClick={() => step(-1)}
        />
        <NodexIconButton
          icon={ChevronRightIcon}
          size="sm"
          ariaLabel={intl.formatMessage({
            id: "schedule.home.nextMonth",
            defaultMessage: "Next month",
          })}
          onClick={() => step(1)}
        />
      </div>
      <div className="grid grid-cols-7 text-center text-[11px]/6 text-token-text-tertiary">
        {days.slice(0, 7).map((day) => (
          <span key={day}>{intl.formatDate(date(day), { weekday: "narrow" })}</span>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {days.map((day) => {
          const isToday = day === present;
          const inside = firstDayOfMonth(day) === month;
          return (
            <button
              key={day}
              type="button"
              {...calendarZone("day", [day])}
              aria-label={intl.formatDate(date(day), { dateStyle: "full" })}
              aria-current={isToday ? "date" : undefined}
              onClick={() => onChoose(day)}
              className={cn(
                "group/day relative flex data-[calendar-over=true]:rounded-lg data-[calendar-over=true]:bg-(--color-background-info-soft) h-7 items-center justify-center text-xs tabular-nums outline-hidden",
                visible.has(day) && "bg-token-foreground/5",
                visible.has(day) &&
                  (!visible.has(day - 1) || (day - first) % 7 === 0) &&
                  "rounded-l-lg",
                visible.has(day) &&
                  (!visible.has(day + 1) || (day - first) % 7 === 6) &&
                  "rounded-r-lg",
                inside ? "text-token-foreground" : "text-token-text-tertiary",
              )}
            >
              <span
                className={cn(
                  "flex size-6 items-center justify-center rounded-full group-focus-visible/day:ring-2 group-focus-visible/day:ring-token-focus-border",
                  isToday
                    ? "bg-info-solid font-medium text-(--app-color-text-on-accent)"
                    : "group-hover/day:bg-token-foreground/10",
                )}
              >
                {intl.formatDate(date(day), { day: "numeric" }).replace("日", "")}
              </span>
              {busy.has(day) && !isToday ? (
                <span className="absolute bottom-0.5 size-[3px] rounded-full bg-token-foreground/35" />
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function PreviousIcon({ className }: { readonly className?: string }) {
  return <ChevronRightIcon className={`${className ?? ""} rotate-180`} />;
}
