import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { appScope, scopedAtom, scopedAtomFamily, useScopeHandle } from "@/lib/maitai";
import { restoreScrollTop, type ScrollRestoration } from "@/lib/scroll-restoration";
import type { WorkbenchPrimaryDestination } from "../../../shared/workbench-layout";

/**
 * Where each sidebar was last scrolled to in this window. A sidebar unmounts whenever it hides,
 * and its pinned and peeking placements are separate mounts, so the position outlives them all.
 */
const sidebarScrollTopFamily = scopedAtomFamily({
  scope: appScope,
  debugLabel: "sidebar-scroll-top",
  key: (destination: WorkbenchPrimaryDestination) => destination,
  create: () => scopedAtom(appScope, 0, { debugLabel: "scroll-top" }),
});

interface SidebarScrollChromeState {
  scrolledContentUnderHeader: boolean;
  hasContentBelow: boolean;
}

const INITIAL_SIDEBAR_SCROLL_CHROME_STATE: SidebarScrollChromeState = {
  scrolledContentUnderHeader: false,
  hasContentBelow: false,
};

function getSidebarScrollChromeStyle({
  scrolledContentUnderHeader,
  hasContentBelow,
}: SidebarScrollChromeState): CSSProperties {
  return {
    "--sidebar-footer-height": "0px",
    "--sidebar-scroll-footer-edge-offset": hasContentBelow ? "0px" : "calc(var(--spacing) * 10)",
    "--sidebar-scroll-header-fade-distance": scrolledContentUnderHeader
      ? "calc(var(--spacing) * 4)"
      : "1px",
    "--sidebar-scroll-header-fade-start": scrolledContentUnderHeader ? "var(--spacing)" : "0px",
  } as CSSProperties;
}

/** Follows the scroller's height and its content's, including rows that mount later. */
function observeScrollContent(scrollArea: HTMLElement, onChange: () => void): () => void {
  if (typeof ResizeObserver === "undefined") {
    window.addEventListener("resize", onChange);
    return () => window.removeEventListener("resize", onChange);
  }

  const resizeObserver = new ResizeObserver(onChange);
  const observeChildren = () => {
    for (const child of scrollArea.children) resizeObserver.observe(child);
  };
  resizeObserver.observe(scrollArea);
  observeChildren();
  const childObserver = new MutationObserver(() => {
    observeChildren();
    onChange();
  });
  childObserver.observe(scrollArea, { childList: true });
  return () => {
    childObserver.disconnect();
    resizeObserver.disconnect();
  };
}

/**
 * The scroll behavior every contextual sidebar shares: it returns to where this destination was
 * last scrolled, before its first paint, and fades the edges that have more content past them.
 */
export function useSidebarScrollChrome(destination: WorkbenchPrimaryDestination) {
  const app = useScopeHandle(appScope);
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const restorationRef = useRef<ScrollRestoration | null>(null);
  const [state, setState] = useState(INITIAL_SIDEBAR_SCROLL_CHROME_STATE);

  const syncScrollChrome = useCallback(() => {
    const scrollArea = scrollAreaRef.current;
    if (!scrollArea) return;

    const nextState = {
      scrolledContentUnderHeader: scrollArea.scrollTop > 0,
      hasContentBelow: scrollArea.scrollHeight - scrollArea.clientHeight - scrollArea.scrollTop > 1,
    };
    setState((currentState) =>
      currentState.scrolledContentUnderHeader === nextState.scrolledContentUnderHeader &&
      currentState.hasContentBelow === nextState.hasContentBelow
        ? currentState
        : nextState,
    );
  }, []);

  const onScroll = useCallback(() => {
    const scrollArea = scrollAreaRef.current;
    if (scrollArea && !restorationRef.current?.isWaiting()) {
      app.set(sidebarScrollTopFamily(destination), scrollArea.scrollTop);
    }
    syncScrollChrome();
  }, [app, destination, syncScrollChrome]);

  useLayoutEffect(() => {
    const scrollArea = scrollAreaRef.current;
    if (!scrollArea) return undefined;

    const restoration = restoreScrollTop(scrollArea, app.get(sidebarScrollTopFamily(destination)));
    restorationRef.current = restoration;
    syncScrollChrome();
    const stopObserving = observeScrollContent(scrollArea, () => {
      restoration.advance();
      syncScrollChrome();
    });
    return () => {
      stopObserving();
      restoration.dispose();
      restorationRef.current = null;
    };
  }, [app, destination, syncScrollChrome]);

  return {
    scrollAreaRef,
    scrollChromeStyle: getSidebarScrollChromeStyle(state),
    scrolledContentUnderHeader: state.scrolledContentUnderHeader,
    hasContentBelow: state.hasContentBelow,
    onScroll,
  };
}
