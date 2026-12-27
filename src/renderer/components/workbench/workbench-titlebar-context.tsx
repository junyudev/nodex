import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { observeAnchoredSurface, readAnchoredSurfaceGeometry } from "@/lib/anchored-surface";

const WorkbenchTitlebarContext = createContext<HTMLElement | null>(null);

export function WorkbenchTitlebarProvider({
  host,
  active = true,
  children,
}: {
  readonly host: HTMLElement | null;
  readonly active?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <WorkbenchTitlebarContext.Provider value={active ? host : null}>
      {children}
    </WorkbenchTitlebarContext.Provider>
  );
}

const PANE_CHROME_SCOPE_ATTRIBUTES = [
  "data-app-shell-focus-area",
  "data-panel-group-leaf-id",
  "data-app-shell-panel-id",
] as const;

/** Keep native shortcut routing attached to the same pane after its chrome is portalled. */
function projectPaneScope(anchor: HTMLElement, chrome: HTMLElement) {
  for (const attribute of PANE_CHROME_SCOPE_ATTRIBUTES) {
    const value = anchor.closest(`[${attribute}]`)?.getAttribute(attribute);
    if (value === null || value === undefined) {
      chrome.removeAttribute(attribute);
      continue;
    }
    chrome.setAttribute(attribute, value);
  }
}

/** The column border every pane inside the main surface draws at its start. */
const PANE_COLUMN_SEAM_WIDTH_PX = 1;

/** Top-edge pane chrome occupies the window titlebar without reserving content height. */
export function WorkbenchPaneTitlebar({
  enabled,
  children,
}: {
  readonly enabled: boolean;
  readonly children: ReactNode;
}) {
  const host = useContext(WorkbenchTitlebarContext);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const chromeRef = useRef<HTMLDivElement | null>(null);
  const portalHost = enabled ? host : null;

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const chrome = chromeRef.current;
    if (!portalHost || !anchor || !chrome) return;

    const syncGeometry = () => {
      const hostBounds = portalHost.getBoundingClientRect();
      const anchorBounds = anchor.getBoundingClientRect();
      const scale = portalHost.clientWidth > 0 ? hostBounds.width / portalHost.clientWidth : 1;
      const zoom = Number.isFinite(scale) && scale > 0 ? scale : 1;
      const { opacity, visible } = readAnchoredSurfaceGeometry(anchor, portalHost);
      // A pane that starts inside the main surface carries its column seam through the titlebar.
      // The pane's 1px column border sits just before its content, so the chrome reaches back over
      // it and draws the seam on the same pixel column while its content keeps the pane's start.
      const mainSurface = anchor.closest("[data-app-shell-main-surface]");
      const startsInsideSurface =
        mainSurface !== null && anchorBounds.left - mainSurface.getBoundingClientRect().left > 1;
      const seam = startsInsideSurface ? PANE_COLUMN_SEAM_WIDTH_PX : 0;
      const clipStart = Math.max(0, visible.left - anchorBounds.left) / zoom;
      chrome.style.left = `${(anchorBounds.left - hostBounds.left) / zoom - seam}px`;
      chrome.style.width = `${anchorBounds.width / zoom + seam}px`;
      chrome.style.paddingInlineStart = `${seam}px`;
      chrome.style.clipPath = `inset(0px ${Math.max(0, anchorBounds.right - visible.right) / zoom}px 0px ${clipStart > 0 ? clipStart + seam : 0}px)`;
      chrome.style.opacity = String(opacity);
      chrome.style.visibility = visible.right > visible.left && opacity > 0 ? "visible" : "hidden";
      chrome.toggleAttribute("data-workbench-pane-titlebar-divider", startsInsideSurface);
      projectPaneScope(anchor, chrome);
    };
    syncGeometry();

    return observeAnchoredSurface(anchor, portalHost, syncGeometry, PANE_CHROME_SCOPE_ATTRIBUTES);
  }, [portalHost]);

  if (!portalHost) return children;

  return (
    <>
      <div
        ref={anchorRef}
        aria-hidden="true"
        data-workbench-pane-titlebar-anchor
        className="h-0 w-full min-w-0 shrink-0"
      />
      {createPortal(
        <div
          ref={chromeRef}
          data-workbench-pane-titlebar
          className="pointer-events-none absolute top-0 h-full min-w-0 bg-transparent before:absolute before:inset-y-0 before:start-0 before:hidden before:w-px before:bg-token-border before:content-[''] data-workbench-pane-titlebar-divider:before:block [&_a]:pointer-events-auto [&_button]:pointer-events-auto [&_input]:pointer-events-auto [&_select]:pointer-events-auto [&_textarea]:pointer-events-auto [&_[data-panel-tab-row]]:pointer-events-auto"
          style={{ visibility: "hidden" }}
        >
          {children}
        </div>,
        portalHost,
      )}
    </>
  );
}
