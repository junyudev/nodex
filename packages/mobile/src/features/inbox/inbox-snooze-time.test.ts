import { expect, it } from "vitest";

import { formatInboxSnoozeTime, offeredInboxSnoozes } from "./inbox-snooze-time";

const local = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute);
const clock = (date: Date) =>
  new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date);

it("offers the desktop's options, and its defaults before they arrive", () => {
  const now = local(4, 14);
  expect(offeredInboxSnoozes(["2d", "today 20:30", "90m"], now)).toEqual([
    { label: "In 90 minutes", snoozedUntil: local(4, 15, 30).toISOString() },
    {
      label: `This evening, ${clock(local(4, 20, 30))}`,
      snoozedUntil: local(4, 20, 30).toISOString(),
    },
    { label: "In 2 days", snoozedUntil: local(6, 14).toISOString() },
  ]);
  expect(offeredInboxSnoozes(undefined, now)[0]?.label).toBe("In 1 hour");
});

it("names a return time by its day", () => {
  const tomorrow = local(5, 9);
  expect(formatInboxSnoozeTime(tomorrow.toISOString(), local(4, 23))).toBe(
    `Tomorrow, ${clock(tomorrow)}`,
  );
});
