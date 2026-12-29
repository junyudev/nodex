import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { appScope, scopedAtom, scopedAtomFamily, useScopeHandle } from "@/lib/maitai";
import { createScrollSettler } from "@/lib/scroll-settler";
import type { WorkbenchPrimaryDestination } from "../../../shared/workbench-layout";

interface SidebarScrollPosition {
  readonly top: number;
  /** The current item whose row the sidebar has already brought into view. */
  readonly shown: string | null;
}

/**
 * Where each sidebar was last scrolled to in this window. A sidebar unmounts whenever it hides,
 * and its pinned and peeking placements are separate mounts, so the position outlives them all.
 */
const sidebarScrollPositionFamily = scopedAtomFamily({
  scope: appScope,
  debugLabel: "sidebar-scroll-position",
  key: (destination: WorkbenchPrimaryDestination) => destination,
  create: () =>
    scopedAtom<SidebarScrollPosition>(
      appScope,
      { top: 0, shown: null },
      { debugLabel: "scroll-position" },
    ),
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
 * Whether the reader's last press landed in the list the pointer still rests on. Moving the list
 * then would put another row under a second click.
 */
function trackPressInside(scrollArea: HTMLElement): {
  readonly isPressing: () => boolean;
  readonly stop: () => void;
} {
  const listeners = new AbortController();
  const { signal } = listeners;
  let pressing = false;
  const clear = () => {
    pressing = false;
  };
  scrollArea.addEventListener(
    "pointerdown",
    () => {
      pressing = true;
    },
    { capture: true, signal },
  );
  scrollArea.addEventListener("pointerleave", clear, { signal });
  window.addEventListener("keydown", clear, { capture: true, signal });
  return { isPressing: () => pressing, stop: () => listeners.abort() };
}

/**
 * The scroll behavior every contextual sidebar shares: it returns to where this destination was
 * last scrolled, before its first paint, and fades the edges that have more content past them.
 *
 * `current` identifies what the sidebar marks with `aria-current`. When that changes, by the
 * keyboard, a palette or anything else outside the list, its row comes into view once. After
 * that the reader's own position wins. `showCurrent` does the same ahead of a render.
 */
export function useSidebarScrollChrome(
  destination: WorkbenchPrimaryDestination,
  current: string | null,
) {
  const app = useScopeHandle(appScope);
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const motionRef = useRef<{
    /** Whether the list still rests short of the position it is returning to. */
    readonly isShort: () => boolean;
    readonly showCurrent: (current: string | null) => void;
  } | null>(null);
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
    if (scrollArea && !motionRef.current?.isShort()) {
      const { scrollTop } = scrollArea;
      app.set(sidebarScrollPositionFamily(destination), (position) => ({
        ...position,
        top: scrollTop,
      }));
    }
    syncScrollChrome();
  }, [app, destination, syncScrollChrome]);

  useLayoutEffect(() => {
    const scrollArea = scrollAreaRef.current;
    if (!scrollArea) return undefined;

    const position = sidebarScrollPositionFamily(destination);
    const settler = createScrollSettler(scrollArea);
    const press = trackPressInside(scrollArea);
    const { top, shown } = app.get(position);
    let requested = shown;
    motionRef.current = {
      isShort: settler.isShort,
      showCurrent: (next) => {
        if (next === requested) return;
        requested = next;
        if (next === null || press.isPressing()) {
          settler.stopRevealing();
          app.set(position, (last) => ({ ...last, shown: next }));
          return;
        }
        settler.reveal(
          // Customize marks a section and the item open in it; the item comes last.
          () =>
            [...scrollArea.querySelectorAll<HTMLElement>('[aria-current="page"]')].at(-1) ?? null,
          (inView) =>
            app.set(position, (last) => ({
              top: inView ? scrollArea.scrollTop : last.top,
              shown: next,
            })),
        );
        syncScrollChrome();
      },
    };
    settler.restore(top);
    syncScrollChrome();
    const stopObserving = observeScrollContent(scrollArea, () => {
      settler.advance();
      syncScrollChrome();
    });
    return () => {
      stopObserving();
      press.stop();
      settler.dispose();
      motionRef.current = null;
    };
  }, [app, destination, syncScrollChrome]);

  const showCurrent = useCallback(
    (next: string | null) => motionRef.current?.showCurrent(next),
    [],
  );
  useLayoutEffect(() => showCurrent(current), [current, showCurrent]);

  return {
    scrollAreaRef,
    scrollChromeStyle: getSidebarScrollChromeStyle(state),
    scrolledContentUnderHeader: state.scrolledContentUnderHeader,
    hasContentBelow: state.hasContentBelow,
    onScroll,
    showCurrent,
  };
}
