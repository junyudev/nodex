import { useSyncExternalStore } from "react";
import { wallTime } from "../../../../shared/page-schedule";

const minute = (): number => Math.floor(wallTime(new Date()));

const subscribe = (listener: () => void) => {
  let timer = 0;
  const wait = () => {
    timer = window.setTimeout(
      () => {
        listener();
        wait();
      },
      60_000 - (Date.now() % 60_000) + 20,
    );
  };
  wait();
  // A computer that slept wakes up at another time.
  window.addEventListener("focus", listener);
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener("focus", listener);
  };
};

/** The present minute on this computer's clock, in wall-clock minutes. */
export const useCurrentMinute = (): number => useSyncExternalStore(subscribe, minute);
