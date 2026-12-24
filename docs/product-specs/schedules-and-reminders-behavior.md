# Schedules and Reminders Behavior

A Page's schedule says when somebody works on it. It belongs to the Page, not to a Database or a
View, so it is the same everywhere the Page appears, and everybody who can edit the Page can edit it.
[Calendar Behavior](calendar-behavior.md) covers the surfaces that draw schedules.
[ADR 0098](../adr/0098-a-page-is-on-the-calendar-when-it-has-a-time.md) records why schedules work
this way.

## Times

A Page has any number of times. A time is whole days, or a start with a length in minutes. A time
without a zone follows the clock of whoever reads it. Timed plans made in a shared Space keep the
zone they were made in, so every Member sees the same moment. **Time zone** in the editor pins a
schedule to a zone or lets it follow the reader again.

A Page whose Schedule is empty shows no time. The first time it gets starts at the next half hour
for today, and at 9:00 for another day, and lasts an hour. Turning **Time** off keeps the day.

The Schedule row on a Page shows the time a person means when they ask when the Page is: the first
open one that has not ended, else the latest open one. Its editor sets that time, repeats, reminders
and the zone, lists further times, and adds another. Opened from Calendar, it is about the chosen time
alone, since the others stand around it.

## Repeats

A schedule repeats daily, weekly on chosen weekdays, monthly by date or by weekday, or yearly, at any
interval, with an optional last day. A repeat keeps its clock time through daylight saving changes. A
Page that is Done or Canceled keeps what happened and stops repeating.

Changing one occurrence changes only that one, and then offers **Every one after too**, which ends
the repeat before it and starts the changed one there. Finished occurrences keep their times.

Editing the schedule on the Page edits the repeat itself.

## Finishing

Finishing the only open time of a Page that tracks Status moves the Page to Done. Finishing one time
of several, or one occurrence of a repeat, records that time as finished and leaves the Page where it
is. Undoing either restores what it changed. Reopening an occurrence of a finished Page returns the
Page to Todo.

Skipping an occurrence removes it and keeps the repeat. Every schedule change can be undone until
somebody changes the Page's schedule again.

## Suggested times

An Agent can suggest times for Pages. A suggestion says who made it and may carry a short reason. It
never reminds, never holds back work and does not count as the Page's time until a person accepts it.

- The Schedule row shows a suggestion as a dashed chip, and its editor lists every suggestion with
  **Accept** and **Decline**.
- A calendar draws it with a dashed outline. Moving, resizing or finishing it accepts it as changed.
- A suggestion may replace one open time. Accepting it moves that time.
- Setting the schedule again discards the suggestions that were waiting, and one whose time has
  passed is no longer offered.

## Automatic work

A Page set to **Start automatically** waits for its schedule. Until its time begins it is not ready
work, and its Turn says it is scheduled. Taking the time away or moving it into the past lets it start.
A schedule never turns **Start automatically** on, and a suggested time never starts or holds back
work. Work an Agent should do on a recurring basis is an [Automation](automations-behavior.md).

## Reminders and notifications

A reminder fires a chosen time before each occurrence, at most ten per Page. A whole-day occurrence
counts from 9:00. Finished Pages, finished or skipped occurrences and suggestions do not remind.

The notification offers **Snooze** and opens the Page. A Space delivers one reminder for an occurrence
however many Projects show the Page. A computer that was asleep or closed delivers reminders from the
last 24 hours once, when it is back.

Native notification authorization is checked before presentation. A reminder blocked by system
permission keeps its lease for a retry, and a reminder is marked delivered only after the system
accepted it. A notification the system refuses is tried again after 30 seconds and then at growing
intervals of up to an hour, until its 24 hours are over. Snoozing belongs to the Page and the occurrence and ends when either is gone.

Desktop notification suppression, payload and activation rules live in
[Desktop Notification Behavior](desktop-notification-behavior.md). Scheduler, lease, catch-up and
durability rules live in [Reliability](../RELIABILITY.md).

## In Databases

**Schedule** is a built-in field of every Database, like Owner and Assignee. Views can show, sort and
filter by it. It is not a grouping. Filters compare days in the reader's zone.

## For Agents and the command line

`read_calendar` reads a period of the person's calendar, or a View's, and the Pages waiting for a time.
`schedule_pages` suggests times by default; `set` writes them and `clear` takes them away, for when the
person asked. `create_pages` accepts a schedule for a new Page. The command line has the same reads and
writes; see [CLI](../CLI.md#calendar).
