import { useCallback, useSyncExternalStore } from "react";
import { createViewportMemory } from "@/lib/viewport-memory";
import { today } from "../schedule-format";
import type { CalendarMode } from "./calendar-model";

/** How one calendar was left: what it shows, and the day it is at in this window. */
export interface CalendarPlace {
  /** `null` until a person picks one: the calendar then shows as many days as it has room for. */
  readonly mode: CalendarMode | null;
  readonly day: number;
  /** `null` shows the waiting Pages where there is room beside the days. */
  readonly tray: boolean | null;
  readonly weekends: boolean;
  readonly finished: boolean;
  /** Each day in the traditional Chinese calendar as well. */
  readonly lunar: boolean;
  /** Other people's work beside one's own, where a Space has other people. */
  readonly everyone: boolean;
  /** Layers a person turned off, named by whoever offers them. */
  readonly hidden: readonly string[];
  /** Where new Pages went last, when there is a choice. */
  readonly destination: string | null;
}

const MODES: ReadonlySet<unknown> = new Set(["day", "three", "week", "month"]);

const decode = (value: unknown): Omit<CalendarPlace, "day"> | null => {
  if (typeof value !== "object" || value === null) return null;
  const { mode, tray, weekends, finished, lunar, everyone, hidden, destination } = value as Record<
    string,
    unknown
  >;
  return {
    mode: MODES.has(mode) ? (mode as CalendarMode) : null,
    tray: typeof tray === "boolean" ? tray : null,
    weekends: weekends !== false,
    finished: finished !== false,
    lunar: lunar === true,
    everyone: everyone === true,
    hidden: Array.isArray(hidden) ? hidden.filter((item) => typeof item === "string") : [],
    destination: typeof destination === "string" ? destination : null,
  };
};

const UNTOUCHED: Omit<CalendarPlace, "day"> = {
  mode: null,
  tray: null,
  weekends: true,
  finished: true,
  lunar: false,
  everyone: false,
  hidden: [],
  destination: null,
};

const memory = createViewportMemory({ storageKey: "nodex-calendar-places-v1", decode });
const places = new Map<string, CalendarPlace>();
const listeners = new Set<() => void>();

const placeOf = (key: string): CalendarPlace => {
  const known = places.get(key);
  if (known) return known;
  const place: CalendarPlace = {
    ...(memory.load(key) ?? UNTOUCHED),
    // A new window opens on today; within one window a calendar stays where it was.
    day: today(),
  };
  places.set(key, place);
  return place;
};

export function useCalendarPlace(key: string) {
  const place = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => placeOf(key),
  );
  const update = useCallback(
    (change: Partial<CalendarPlace>) => {
      const next = { ...placeOf(key), ...change };
      places.set(key, next);
      const { day: _day, ...kept } = next;
      memory.save(key, kept);
      for (const listener of listeners) listener();
    },
    [key],
  );
  return [place, update] as const;
}
