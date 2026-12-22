# Schedules and Reminders Behavior

## Availability

A Page carries its own schedule: a start and end, all day or timed, with optional
recurrence, reminders and a schedule timezone. People edit it from the Page's
schedule popover. Scheduling belongs to the Page, so it works in every Database
View layout and outside any View; Nodex has no Calendar layout.

Collection Pages support schedules, recurrence, and reminders. Their occurrences
have no workflow Status. Mark done is available for Pages in Data Sources that
track work.

Switching a schedule to all day covers whole local days, starting on its first
day, with an exclusive end. Switching back to timed starts at 9:00 on that day and
lasts one hour.

## Recurrence

Recurrence supports daily, weekly, monthly, and yearly frequency, positive
intervals, weekly weekdays, an optional inclusive end date, exceptions, and a
schedule timezone. Expansion preserves local wall-clock intent through daylight
saving transitions.

Editing the schedule on a Page changes the whole series. Completing or skipping
one occurrence leaves the rest of the series in place.

Core also accepts an edit to one occurrence, which must name its scope:

- `Only this occurrence` detaches one standalone Page and records an exception
  in the original series.
- `This and future` ends the original series before the selected occurrence and
  creates a new series from that occurrence. For the first occurrence it is the
  same as `All occurrences`.
- `All occurrences` updates the current series. Moving a bounded series shifts its
  inclusive end date by the same number of days, so the series keeps its length.

No Nodex surface offers a scoped edit today.

Complete, skip, and scoped update are idempotent commands with a caller-retained
operation identity. Retrying the same intent returns its first result; reusing
the identity for different intent is a typed collision. Commands that clone or
split preallocate the new Page identity and commit title, body, values,
schedule, exception, projection, and receipt atomically.

## Reminders and notifications

Reminder offsets are evaluated from current schedule authority and Page content.
The scheduler deduplicates a Page occurrence across Project presentation routes
and chooses an active Project context for delivery. Startup/resume catch-
up does not send the same logical reminder twice. Native notification authorization
is checked before presentation. A reminder blocked by system permission retains its
lease retry instead of being marked delivered. A reminder is marked delivered only
after Electron confirms native scheduling; native failure or closing before that
confirmation retains the retry.

Notification activation opens the exact Page. Snooze belongs to the requesting
Project and Page and validates their current identity and lifecycle. It expires
when that delivery context is no longer valid. A stale schedule index or stale Page materialization
fails closed rather than resurfacing legacy content.

Desktop notification suppression, payload, and activation rules live in
[Desktop Notification Behavior](desktop-notification-behavior.md). Scheduler,
lease, catch-up, and durability rules live in [Reliability](../RELIABILITY.md).
