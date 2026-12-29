/** The steps Zoom in and Zoom out move along, in percent. */
export const BROWSER_PAGE_ZOOM_STEPS = [
  25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500,
] as const;

export const DEFAULT_BROWSER_PAGE_ZOOM = 100;

/** One step in or out, back to normal, or a percentage. */
export type BrowserPageZoom = "in" | "out" | "reset" | number;

/** What a page shown at `current` percent is shown at next. */
export function resolveBrowserPageZoom(current: number, zoom: BrowserPageZoom): number {
  if (zoom === "in") return BROWSER_PAGE_ZOOM_STEPS.find((step) => step > current) ?? current;
  if (zoom === "out") return BROWSER_PAGE_ZOOM_STEPS.findLast((step) => step < current) ?? current;
  return zoom === "reset" ? DEFAULT_BROWSER_PAGE_ZOOM : zoom;
}
