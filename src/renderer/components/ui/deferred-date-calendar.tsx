import { lazy, Suspense, type ComponentProps } from "react";
import type { NodexDateCalendar } from "./date-calendar";

let modulePromise: Promise<typeof import("./date-calendar")> | undefined;

/** Warms the deferred calendar before an interaction that is likely to open it. */
export const preloadDateCalendar = () => {
  modulePromise ??= import("./date-calendar");
  return modulePromise;
};

const LazyDateCalendar = lazy(async () => ({
  default: (await preloadDateCalendar()).NodexDateCalendar,
}));

/** The month a date is picked from, holding its place until it has loaded. */
export function DeferredDateCalendar(props: ComponentProps<typeof NodexDateCalendar>) {
  return (
    <Suspense fallback={<div aria-hidden="true" className="h-60 w-full" />}>
      <LazyDateCalendar {...props} />
    </Suspense>
  );
}
