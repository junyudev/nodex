# ADR 0098: A Page is on the calendar when it has a time

- Status: Accepted
- Date: 2026-12-24
- Owners: Nodex maintainers
- Supersedes in part: the Calendar clause of
  [ADR 0041](0041-database-view-layout-and-personal-preference.md) and the sentence in
  [ADR 0082](0082-automations-replace-scheduled-tasks.md) that keeps a Page's schedule from starting
  Agent work

## Context

A Page could carry one start and end with a repeat rule and exceptions, but nothing drew it. Nobody
could see their week in Nodex, move work around in it, or see what their Agents were doing beside
it. The storage made that hard to add: a repeating schedule was one interval plus a table of
exceptions, a moved occurrence became a separate Page, finishing one was a workflow transition on a
copy, and a rule kept its time as an instant, so its clock time drifted when the zone changed.

A calendar also raises questions a list does not. Is a due date an event? Is somebody else's meeting
a Page? What does an Agent's work look like, and may a time start it?

## Decision

- **A Page is the only thing a person schedules.** There is no event entity. Giving a Page a time
  puts it on the calendar, and the calendar is a way of seeing Pages, so everything that works on a
  Page works there.
- **A schedule is rules plus records.** A rule repeats a time and names each occurrence by the day
  the rule puts it on. A record replaces what a rule makes under the same name, or stands on its own.
  A one-off time, a second sitting, a moved occurrence, a finished one, a skipped one and a suggested
  time are all records. Finishing an occurrence never copies or changes the Page, and a finished
  occurrence keeps its time when the rules change.
- **Times are wall-clock times with an optional zone.** Without a zone a time follows the clock of
  whoever reads it, which is what a personal plan means. A plan made in a shared Space keeps the zone
  it was made in, so everybody sees the same moment. Repeats run on the schedule's own clock.
- **Completing work and completing a sitting are different.** The only open time of a Page that
  tracks Status finishes the Page. Anything else finishes that occurrence.
- **A schedule belongs to the Page.** Members who can edit the Page edit it, and a person's calendar
  shows the Pages assigned to them or left with them as Owner. There is no second access model.
- **A due date is not a schedule.** It is a day the Page must be finished by. The calendar shows it as
  a mark and warns when the plan runs past it.
- **An Agent suggests a time; a person decides.** A suggestion is a record that nothing else reads
  until it is accepted. An Agent sets a time directly only when the person asked for that.
- **A time can hold automatic work back, and nothing more.** A Page a person already allowed to start
  automatically waits until its time begins. A schedule never grants that permission, so standing
  Agent work still belongs to Automations.
- **Calendar is a layout again, and a place.** A Database View may show its Pages on a calendar, placed
  by their schedule or by any Date Property. The Calendar Scene shows one person's Pages from every
  Database. Both draw the same surface.
- **Other calendars are read, not merged.** A Member may subscribe to an iCalendar feed. Its events are
  drawn beside the Pages, never become Pages by themselves, never reach an Agent unless the person's own
  calendar is read, and nothing is written back.
- **There is one Date type.** A Date value is a day, optionally with a time and an end. A separate type
  for a day with a time made people choose before they knew, and could not say when something ends.

## Consequences

Core expands every occurrence, in the reader's zone, inside a bounded period. The renderer never
evaluates a rule, so the calendar, the Page, the CLI and Agents cannot disagree about when something
happens. The renderer shows an edit before Core commits it by applying it to the occurrences it was
given.

`Schedule` is one built-in field of every Data Source, beside Owner and Assignee. Views sort and filter
by it like by any other field.

Writing to other calendars needs an account connection, conflict handling and an answer to who owns an
event that both sides changed. Subscriptions leave that open: they are a source of events, and an
account connection would be another.

## Alternatives considered

- **An event entity beside Pages.** It would need its own content, comments, access, search and Agent
  tools, and every "turn this into a task" would be a conversion between two things that mean the same.
- **Two Date Properties as the schedule.** It is what a layout by Date Property already offers. It cannot
  repeat, hold several sittings, remind or be finished one at a time, and every Database would name its
  Properties differently.
- **Storing every occurrence.** An endless repeat has no last row, and editing a rule would rewrite
  history to tell apart what a person changed from what the rule made.
