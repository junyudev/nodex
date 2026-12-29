import { normalizeWorkbenchWindowZoom } from "../../shared/workbench-window-chrome";

/**
 * The zoom the View menu gives the whole window. An embedded page does not take part in it: the
 * page counts this many of its own pixels for each CSS pixel of the app.
 */
export function readWindowZoomFactor(): number {
  return normalizeWorkbenchWindowZoom(window.api?.getWindowZoomFactor?.() ?? 1);
}
