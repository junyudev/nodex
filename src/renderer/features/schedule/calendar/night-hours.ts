import { useSyncExternalStore } from "react";
import { createValueStore } from "@/lib/value-store";
import { DEFAULT_DAY, isDayHours, nightOf, type DayHours } from "./day-axis";

const STORAGE_KEY = "nodex-calendar-night-v1";

/** When a person's night is, and whether calendars fold it away. */
export interface NightHours extends DayHours {
  readonly folded: boolean;
}

const UNTOUCHED: NightHours = { ...DEFAULT_DAY, folded: true };

const decode = (text: string | null): NightHours => {
  try {
    const { morning, evening, folded } = JSON.parse(text ?? "null") as NightHours;
    return isDayHours({ morning, evening })
      ? { morning, evening, folded: folded !== false }
      : UNTOUCHED;
  } catch {
    return UNTOUCHED;
  }
};

const load = (): NightHours => {
  try {
    return decode(localStorage.getItem(STORAGE_KEY));
  } catch {
    // localStorage may be unavailable in restricted renderer contexts.
    return UNTOUCHED;
  }
};

const store = createValueStore<NightHours>(load());

const save = (next: NightHours): void => {
  store.set(next);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // It still holds in this window.
  }
};

const subscribe = (listener: () => void): (() => void) => {
  const unsubscribe = store.subscribe(listener);
  const follow = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) store.set(decode(event.newValue));
  };
  window.addEventListener("storage", follow);
  return () => {
    unsubscribe();
    window.removeEventListener("storage", follow);
  };
};

/** The night belongs to the person, so it is the same in every calendar, Space and window. */
export const useNightHours = (): NightHours => useSyncExternalStore(subscribe, store.get);

export const setNightHours = (change: Partial<NightHours>): void => {
  const next = { ...store.get(), ...change };
  // Folding a night that has no hours means wanting one.
  save(next.folded && nightOf(next).length === 0 ? { ...DEFAULT_DAY, folded: true } : next);
};
