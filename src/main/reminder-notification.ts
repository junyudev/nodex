import {
  DAY_MINUTES,
  instantOf,
  isAllDaySlot,
  slotStart,
  wallTime,
  type ScheduleSlot,
} from "../shared/page-schedule";
import { getMainIntl } from "./i18n/main-intl";

/** When the reminded occurrence starts, as someone reading the notification now would say it. */
export function formatReminderBody(slot: ScheduleSlot, now: Date): string {
  const intl = getMainIntl();
  const start = slotStart(slot);
  const clock = wallTime(now);
  const days = Math.floor(start / DAY_MINUTES) - Math.floor(clock / DAY_MINUTES);
  const date = () =>
    intl.formatDate(instantOf(start), { weekday: "short", month: "short", day: "numeric" });
  if (isAllDaySlot(slot)) {
    if (days === 0)
      return intl.formatMessage({
        id: "main.notification.scheduledReminder.today",
        defaultMessage: "All day today",
      });
    if (days === 1)
      return intl.formatMessage({
        id: "main.notification.scheduledReminder.tomorrow",
        defaultMessage: "All day tomorrow",
      });
    return intl.formatMessage(
      { id: "main.notification.scheduledReminder.allDay", defaultMessage: "All day on {date}" },
      { date: date() },
    );
  }
  const minutes = start - clock;
  if (minutes === 0)
    return intl.formatMessage({
      id: "main.notification.scheduledReminder.now",
      defaultMessage: "Starts now",
    });
  if (minutes > 0 && minutes < 60)
    return intl.formatMessage(
      {
        id: "main.notification.scheduledReminder.minutes",
        defaultMessage: "Starts in {count, plural, one {# minute} other {# minutes}}",
      },
      { count: minutes },
    );
  const time = intl.formatTime(instantOf(start), { hour: "numeric", minute: "2-digit" });
  if (minutes < 0)
    return intl.formatMessage(
      { id: "main.notification.scheduledReminder.started", defaultMessage: "Started at {time}" },
      { time },
    );
  if (days === 0)
    return intl.formatMessage(
      { id: "main.notification.scheduledReminder.at", defaultMessage: "Starts at {time}" },
      { time },
    );
  return intl.formatMessage(
    {
      id: "main.notification.scheduledReminder.later",
      defaultMessage: "Starts {date} at {time}",
    },
    { date: date(), time },
  );
}
