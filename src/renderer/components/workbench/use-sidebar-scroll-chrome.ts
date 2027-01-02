import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import {
  appScope,
  scopedAtom,
  scopedAtomFamily,
  useScopedAtomValue,
  useScopeHandle,
  type ScopeHandle,
} from "@/lib/maitai";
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

interface SidebarRevealRequest {
  /** Flashes the row, so the eye finds it even when the list has no need to move. */
  readonly mark: boolean;
}

/** An ask to bring the current row back into view, held until that sidebar is on screen. */
const sidebarRevealRequestFamily = scopedAtomFamily({
  scope: appScope,
  debugLabel: "sidebar-reveal-request",
  key: (destination: WorkbenchPrimaryDestination) => destination,
  create: () =>
    scopedAtom<SidebarRevealRequest | null>(appScope, null, { debugLabel: "reveal-request" }),
});

/** Brings the current row of a sidebar into view again, wherever the reader has scrolled to. */
export function requestSidebarReveal(
  app: ScopeHandle,
  destination: WorkbenchPrimaryDestination,
  request: SidebarRevealRequest,
): void {
  app.set(sidebarRevealRequestFamily(destination), request);
}

const MARK_MS = 1_100;

/** A ring inside the row's own corners. It fades in place, so it is no motion to reduce. */
function markRow(row: HTMLElement): void {
  const ring = "inset 0 0 0 1.5px var(--color-token-focus-border)";
  row.animate(
    [
      { boxShadow: ring, offset: 0 },
      { boxShadow: ring, offset: 0.55 },
      { boxShadow: "inset 0 0 0 1.5px transparent", offset: 1 },
    ],
    { duration: MARK_MS, easing: "ease-out" },
  );
}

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
 *
 * `followCurrent` names the list that holds the row. A row the reader still has in view stays in
 * view when it moves to another list, unless the pointer is over the sidebar.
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
    /** The lists have rendered, with the current row in another of them when it `moved`. */
    readonly followCurrent: (moved: boolean) => void;
    readonly reveal: (request: SidebarRevealRequest) => void;
    /** Notes whether the reader left the current row in view. */
    readonly noteScroll: () => void;
  } | null>(null);
  // Kept out of the motion: the lists first report from inside, before the motion is set up.
  const placeRef = useRef<{ readonly current: string | null; readonly list: string | null } | null>(
    null,
  );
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
      motionRef.current?.noteScroll();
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
    // Until the reader scrolls it away. A row that has yet to mount is still awaited.
    let inReadersView = true;
    // Customize marks a section and the item open in it; the item comes last. A list folding away
    // is inert and still holds its old row.
    const findCurrentRow = () =>
      [
        ...scrollArea.querySelectorAll<HTMLElement>('[aria-current="page"]:not(:scope [inert] *)'),
      ].at(-1) ?? null;
    const noteScroll = () => {
      const row = findCurrentRow()?.getBoundingClientRect();
      if (!row) return;
      const area = scrollArea.getBoundingClientRect();
      inReadersView = row.bottom > area.top && row.top < area.bottom;
    };
    const revealCurrent = (mark: boolean) => {
      inReadersView = true;
      settler.reveal(findCurrentRow, (inView) => {
        app.set(position, (last) => ({
          top: inView ? scrollArea.scrollTop : last.top,
          shown: requested,
        }));
        const row = inView && mark ? findCurrentRow() : null;
        if (row) markRow(row);
      });
      syncScrollChrome();
    };
    motionRef.current = {
      isShort: settler.isShort,
      noteScroll,
      showCurrent: (next) => {
        if (next === requested) {
          // The row may have only now rendered, in the place of one the same height.
          settler.advance();
          return;
        }
        requested = next;
        if (next === null || press.isPressing()) {
          inReadersView = true;
          settler.stopRevealing();
          app.set(position, (last) => ({ ...last, shown: next }));
          return;
        }
        revealCurrent(false);
      },
      followCurrent: (moved) => {
        settler.advance();
        if (moved && inReadersView && !scrollArea.matches(":hover")) revealCurrent(false);
      },
      reveal: ({ mark }) => {
        if (mark || !press.isPressing()) revealCurrent(mark);
      },
    };
    settler.restore(top);
    noteScroll();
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
  const followCurrent = useCallback((next: string | null, list: string | null) => {
    const last = placeRef.current;
    placeRef.current = { current: next, list };
    motionRef.current?.followCurrent(
      list !== null && last !== null && last.current === next && last.list !== list,
    );
  }, []);

  const revealRequestAtom = sidebarRevealRequestFamily(destination);
  const revealRequest = useScopedAtomValue(revealRequestAtom);
  useLayoutEffect(() => {
    if (!revealRequest) return;
    app.set(revealRequestAtom, null);
    motionRef.current?.reveal(revealRequest);
  }, [app, revealRequest, revealRequestAtom]);

  return {
    scrollAreaRef,
    scrollChromeStyle: getSidebarScrollChromeStyle(state),
    scrolledContentUnderHeader: state.scrolledContentUnderHeader,
    hasContentBelow: state.hasContentBelow,
    onScroll,
    showCurrent,
    followCurrent,
  };
}
