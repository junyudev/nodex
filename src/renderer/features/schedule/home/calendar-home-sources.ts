import type { CalendarDatabase, CalendarSubscription } from "../../../../shared/page-schedule";
import { useCalendarPlace } from "../calendar/calendar-place";
import { useCalendarSources } from "../schedule-runtime";
import { sourceColors } from "./calendar-colors";

/** The calendar of everything a person has, wherever it is shown. */
export const CALENDAR_HOME = "library";

/** What a person can leave out of the calendar besides its sources. */
export const DUE_DATES = "due";
export const AGENT_WORK = "agents";

export const OUTSIDE_DATABASES = "space";

const NO_DATABASES: readonly CalendarDatabase[] = [];
const NO_SUBSCRIPTIONS: readonly CalendarSubscription[] = [];

/** Where everything on the calendar comes from, each source with the colour it is drawn in. */
export function useCalendarHomeSources() {
  const [place, changePlace] = useCalendarPlace(CALENDAR_HOME);
  const { sources, storeEpoch } = useCalendarSources();
  const databases = sources?.databases ?? NO_DATABASES;
  const subscriptions = sources?.subscriptions ?? NO_SUBSCRIPTIONS;
  const planned = databases.filter((database) => database.planned);
  const colors = sourceColors([
    ...planned.map((database) => database.database_id),
    ...subscriptions.map((subscription) => subscription.subscription_id),
  ]);
  const setHidden = (hidden: readonly string[]) => changePlace({ hidden });
  return {
    place,
    changePlace,
    storeEpoch,
    databases,
    planned,
    subscriptions,
    outside: sources?.outside ?? false,
    colorOf: (id: string | null): string | null => (id ? (colors.get(id) ?? null) : null),
    shows: (id: string): boolean => !place.hidden.includes(id),
    toggle: (id: string) =>
      setHidden(
        place.hidden.includes(id)
          ? place.hidden.filter((item) => item !== id)
          : [...place.hidden, id],
      ),
    /** Leaves one source on screen, or brings the others back when it already stands alone. */
    solo: (id: string) => {
      const others = [
        ...planned.map((database) => database.database_id),
        ...subscriptions.map((subscription) => subscription.subscription_id),
        ...(sources?.outside ? [OUTSIDE_DATABASES] : []),
      ].filter((item) => item !== id);
      const alone = others.every((item) => place.hidden.includes(item));
      const kept = place.hidden.filter((item) => item !== id && !others.includes(item));
      setHidden(alone ? kept : [...kept, ...others]);
    },
  };
}
