# Calendar Behavior

A calendar draws Pages at their times and lets a person plan by moving them. Two places show one:

- **Calendar**, beside the Space in the rail (`G` `C`), shows one person's Pages from every Database.
- A Database View with the **Calendar** layout shows that View's Pages.

[Schedules and Reminders Behavior](schedules-and-reminders-behavior.md) owns what a schedule is.

## What a calendar shows

- **Pages** at each of their times. Color comes from the Database in Calendar and from **Color by** in
  a View. A finished time is quiet and struck through, and can be hidden.
- **Due dates** as a flag among the whole days, without a length.
- **Suggested times** with a dashed outline.
- **Agent work** as a thin rail at the edge of each day: what ran, what runs now and what waits for a
  person. In the day view the rail widens into a column that names the Pages. Planned automatic starts
  are hollow.
- **Subscribed calendars**, read-only.

Calendar shows the Pages assigned to the reader, and the Pages they own that no other person is
assigned to, so an Agent's work stays on the calendar of whoever it works for. In a shared Space
**Everyone’s work** adds the rest. Its sidebar has a month to jump with and one row for each
source, which turns that source on or off. A View shows the Pages its filter admits, placed by their
schedule or by a Date Property chosen in **Place by**; moving a Page there writes that Property.

## Days

Day, three days, week and month are one calendar at different spans. Without a choice the calendar
shows as many days as it has room for. It opens on today at the working hours, and keeps its place
while the window is open. Weekends can be hidden. A person who reads Chinese can also show lunar dates.

A time is as tall as it is long, and its words fill it: the marks before a title run with the title, so
every line has the whole width, and a time too short for the usual text says it in smaller text.

### Night hours

The hours a person sleeps through fold into a strip at each end of the day, so the day itself fits on
screen. Until someone says otherwise that is before 07:00 and after 22:00.

- Pressing either strip opens both. Pressing the night beside the hours folds both again. **Night hours**
  under what to show does the same.
- While the night is open, each end of the day has a handle beside its hour. Dragging it moves that end by
  whole hours, and letting go folds the night at its new length. A day stays at least four hours long. An
  end dragged to midnight leaves nothing to fold there.
- Whatever lies in a strip is still drawn in it, two rows deep, and opens and moves like anywhere else.
  A time that reaches out of the night is cut off at its edge.
- A drag that rests on a strip opens the night until it ends, so the exact hour can be chosen. Dropped on
  a strip before that, work already in those hours keeps its time, and other work goes next to the day.

The night belongs to the person, not to a calendar: it is the same in every calendar and Space on this
device.

A period reads at most 400 days and 5,000 occurrences; a calendar that shows more than it could read
says so.

## Planning

**To schedule** lists the Pages without a time, in the order they need one. In Calendar these are the
reader's Pages in Todo or In Progress: Triage is not agreed work yet, and In Review waits for someone
else. In a View they are all of that View's open Pages.

- Drag a Page from the list, or anything on the calendar, to a time, to the whole-day row, to a day of
  a month or to a day in the sidebar's month. Drag it back to the list to take its time away. Holding
  Option places another time and keeps the first. Where the list lies over the days for want of room,
  it makes way while a Page is dragged out of it.
- Drag an edge to change when it starts or ends. Times snap to 15 minutes.
- Drag a due date to another day. A time after the Page's due date carries its flag and the details say
  so; nothing prevents it.
- Drag over an empty stretch, or double-click, to create a Page there. A typed title is kept when the
  person clicks away; Escape discards it. A new Page goes to the Database used last, and its row names
  the Database so another can be picked.
- Moving, resizing or skipping one occurrence of a repeat changes that one and offers
  **Every one after too**.

Every change to a time shows at once and can be undone with ⌘Z, one after another, across Pages. An
undo gives way when someone else changed that time since. Taking a time away also offers **Undo** where
it happened. Such an offer holds for the last change only and leaves with the next one. A change Core
refuses returns to where it was and says why.

The keys stay with an item that moves, and with the calendar when the item is gone, so the next key
means the same place.

Selecting an item opens its Page beside it, as a card that is about the work rather than the date: the
title, the Properties that have a value, and the body, all edited in place like the Page itself. Its time
takes one line, with a second for a repeat, reminders or a missed due date. Choosing the time opens what
can be changed about it. The circle marks that time done, a suggested time is answered at the foot of
the card, and **Open** shows the whole Page. The card grows with the body and then scrolls. A Page
that is given a time from its card keeps the card open at its new place.

Suggested times can also be answered together from the strip above the days.
[Keyboard Shortcuts](../KEYBOARD_SHORTCUTS.md#calendar) lists the keys.

## Subscribed calendars

**Subscribe to a calendar** takes the address of an iCalendar feed, which most calendar services offer
as a private or secret address. A subscription belongs to one person: nobody else in the Space sees its
name, its address or its events. It has a name and a color, is read again every 30 minutes
while Nodex is open, and can be refreshed at once.

Nodex reads the feed and never writes to it. An event opens its details, its original where it has one,
and **Make a Page for it**, which creates a Page with the event's title and time. A Page made this way
does not follow the event afterwards.

A subscription that cannot be read keeps the events it had, says what is wrong in the sidebar, and
offers the way to fix it: a new address, or another try. An address that cannot be reached is tried again
by itself, and is reported once its events are a day old.
