import { useIntl } from "@/lib/i18n";
import { useLocalMember } from "@/lib/members-runtime";
import type { CalendarDestination } from "../calendar/calendar-draft";
import { CalendarView } from "../calendar/calendar-view";
import {
  AGENT_WORK,
  CALENDAR_HOME,
  DUE_DATES,
  OUTSIDE_DATABASES,
  useCalendarHomeSources,
} from "./calendar-home-sources";

/** Everything a person has at a time, from every Database, in one calendar. */
export function CalendarHome({
  onOpenPage,
}: {
  readonly onOpenPage: (pageId: string, title: string) => void;
}) {
  const intl = useIntl();
  const libraryId = useLocalMember().data?.library_id;
  const { place, storeEpoch, databases, subscriptions, colorOf, shows } = useCalendarHomeSources();
  const destinations: readonly CalendarDestination[] = [
    ...databases.map((database) => ({
      id: database.database_id,
      name: database.name,
      databaseId: database.database_id,
      dataSourceId: database.data_source_id,
      viewId: null,
    })),
    {
      id: OUTSIDE_DATABASES,
      name: intl.formatMessage({ id: "schedule.home.space", defaultMessage: "Space" }),
      databaseId: null,
      dataSourceId: null,
      viewId: null,
    },
  ];
  return (
    <CalendarView
      surfaceKey={CALENDAR_HOME}
      scope={{ kind: "library", assigned_to_me: !place.everyone }}
      historyScope={
        libraryId && storeEpoch
          ? { libraryId, routingContext: { kind: "library" }, storeEpoch }
          : null
      }
      placeBy={null}
      trayTitle={intl.formatMessage({
        id: "schedule.calendar.trayTitle",
        defaultMessage: "To schedule",
      })}
      colorOf={(page) => colorOf(page.database_id ?? null)}
      destinations={destinations}
      onOpenPage={onOpenPage}
      shows={(page, marker) =>
        shows(page.database_id ?? OUTSIDE_DATABASES) && (!marker || shows(DUE_DATES))
      }
      calendarOf={(id) => {
        const subscription = shows(id)
          ? subscriptions.find((item) => item.subscription_id === id)
          : undefined;
        return subscription ? { name: subscription.name, color: colorOf(id) } : null;
      }}
      agentWork={shows(AGENT_WORK)}
      markerName={intl.formatMessage({ id: "schedule.home.due", defaultMessage: "Due" })}
    />
  );
}
