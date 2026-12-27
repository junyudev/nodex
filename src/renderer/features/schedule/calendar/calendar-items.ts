import type { Calendar, CalendarPage } from "../../../../shared/page-schedule";
import { isPendingEntry } from "../schedule-overlay";
import type { CalendarItem, EventItem } from "./calendar-model";

/** What a calendar read shows, ready to draw. */
export const calendarItems = (
  calendar: Calendar,
  {
    colorOf,
    datesAreMarkers,
    keep,
  }: {
    readonly colorOf: (page: CalendarPage) => string | null;
    /** Dates sit beside the plan as flags, rather than being what the calendar places Pages by. */
    readonly datesAreMarkers: boolean;
    readonly keep: (page: CalendarPage, done: boolean, marker: boolean) => boolean;
  },
): readonly CalendarItem[] => {
  const pages = new Map(calendar.pages.map((page) => [page.page_id, page]));
  return calendar.entries.flatMap((entry): CalendarItem[] => {
    const page = pages.get(entry.page_id);
    if (!page) return [];
    const { placement } = entry;
    const closed = page.status === "done" || page.status === "canceled";
    const base = { title: page.title, slot: entry.slot, color: colorOf(page), page };
    if (placement.kind === "occurrence") {
      if (!keep(page, placement.done || closed, false)) return [];
      return [
        {
          ...base,
          kind: "occurrence",
          id: `${page.page_id}:${placement.key}`,
          key: placement.key,
          repeating: placement.repeating,
          done: placement.done || closed,
          pending: isPendingEntry(entry),
          proposal: placement.proposal ?? null,
        },
      ];
    }
    // A finished Page has met its date, so a flag would only add noise.
    if (datesAreMarkers && closed) return [];
    if (!keep(page, closed, datesAreMarkers)) return [];
    return [
      {
        ...base,
        kind: "date",
        id: `${page.page_id}/${placement.property_id}`,
        propertyId: placement.property_id,
        revision: placement.revision,
        ranged: placement.ranged,
        marker: datesAreMarkers,
        done: closed,
      },
    ];
  });
};

/** The events of subscribed calendars, for the calendars that are shown. */
export const eventItems = (
  calendar: Calendar,
  calendarOf: (subscriptionId: string) => { readonly color: string | null } | null,
): readonly EventItem[] =>
  calendar.events.flatMap((event): EventItem[] => {
    const source = calendarOf(event.subscription_id);
    if (!source) return [];
    return [
      {
        kind: "event",
        id: `event:${event.event_id}`,
        title: event.title,
        slot: event.slot,
        color: source.color,
        done: false,
        calendarId: event.subscription_id,
        location: event.location ?? null,
        url: event.url ?? null,
        notes: event.notes ?? null,
      },
    ];
  });
