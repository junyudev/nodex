import { placeInLayout } from "./browser-page-place";
import { resolveFocusedPanelTabCycleScope } from "./workbench-panel-shortcut-scope";

/** Something that acts where the keyboard is, as Find and Reload do. */
export interface FocusableSurface {
  /** What the surface shows its content in, or null while it shows none. */
  readonly root: () => Element | null;
}

const DIALOG = '[role="dialog"], [data-slot="codex-dialog-content"]';
const PRIMARY = "[data-workbench-primary-hidden]";

/** The dialog an element is in. Only what is inside a dialog can be used while it is open. */
export function dialogAround(element: Element | null): HTMLElement | null {
  return element?.closest<HTMLElement>(DIALOG) ?? null;
}

/** What shows one surface at a time: a dialog, a panel group or the primary part of the Scene. */
function paneAround(place: Element): Element | string | null {
  const dialog = dialogAround(place);
  if (dialog) return dialog;
  // The tab strip and the body of a group are apart from each other in the document.
  const group = resolveFocusedPanelTabCycleScope(place);
  return group ? `${group.panelId}:${group.leafId}` : place.closest(PRIMARY);
}

/**
 * The surface the keyboard is in, or was in before what is open now took it. That is the innermost
 * one around the focused element, such as an editor inside another, or else what the same pane
 * shows, such as the chat above its composer.
 */
export function findSurfaceInFocus<Surface extends FocusableSurface>(
  surfaces: readonly Surface[],
  focusTrail: readonly Element[],
): Surface | undefined {
  const shown = surfaces.flatMap((surface) => {
    const root = surface.root();
    return root ? [{ surface, root }] : [];
  });
  for (const focused of focusTrail) {
    const surface = findSurfaceAt(shown, placeInLayout(focused));
    if (surface) return surface;
  }
  return undefined;
}

function findSurfaceAt<Surface>(
  shown: readonly { readonly surface: Surface; readonly root: Element }[],
  place: Element,
): Surface | undefined {
  const around = shown.filter(({ root }) => root.contains(place));
  if (around.length > 0)
    return around.find(({ root }) => around.every((other) => other.root.contains(root)))?.surface;
  const pane = paneAround(place);
  if (pane === null) return undefined;
  const beside = shown.filter(({ root }) => paneAround(root) === pane);
  return beside.find(({ root }) =>
    beside.every((other) => !other.root.contains(root) || other.root === root),
  )?.surface;
}
