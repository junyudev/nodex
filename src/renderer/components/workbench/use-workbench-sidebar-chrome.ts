import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { WORKBENCH_SURFACE_GUTTER_PX } from "@/lib/workbench-shell-geometry";
import {
  CODEX_SIDEBAR_WIDTH_DEFAULT_PX,
  clampCodexSidebarWidth,
  shouldCollapseCodexSidebarResizeWidth,
} from "@/lib/codex-sidebar-auto-reveal";
import { useCodexSidebarMotionState } from "@/lib/codex-sidebar-motion";
import { useDistinctState } from "@/lib/use-distinct-state";
import {
  WORKBENCH_SIDEBAR_PEEK_SURFACE_ATTRIBUTE,
  createWorkbenchSidebarPeekController,
  type WorkbenchSidebarPeekController,
} from "@/lib/workbench-sidebar-peek";
import type { WorkbenchPrimaryDestination } from "../../../shared/workbench-layout";
import type { SidebarResizePhase, SidebarResizeSurface } from "./workbench-session-sidebar";

interface WorkbenchSidebarChromeInput {
  /** The route shows a contextual sidebar; Settings and plugin apps do not, so nothing peeks. */
  readonly routeHostsSidebar: boolean;
  readonly persistedCollapsed?: boolean;
  readonly persistedWidth?: number;
  readonly reducedMotion: boolean | null;
  readonly workbenchRootRef: RefObject<HTMLDivElement | null>;
  readonly onCollapsedChange?: (collapsed: boolean) => void;
  readonly onWidthChange?: (width: number) => void;
}

/**
 * Owns transient sidebar geometry, persisted-state synchronization, and the
 * collapsed-sidebar hover peek. Pointer tracking lives in the peek controller,
 * outside React state, so editor gestures do not cause Workbench re-renders.
 */
export function useWorkbenchSidebarChrome({
  routeHostsSidebar,
  persistedCollapsed,
  persistedWidth,
  reducedMotion,
  workbenchRootRef,
  onCollapsedChange,
  onWidthChange,
}: WorkbenchSidebarChromeInput) {
  const [localSidebarCollapsed, setLocalSidebarCollapsed] = useState(false);
  const [localSidebarWidth, setLocalSidebarWidth] = useState(CODEX_SIDEBAR_WIDTH_DEFAULT_PX);
  const [peekArea, setPeekArea] = useDistinctState<WorkbenchPrimaryDestination | null>(null);
  const [floatingSidebarResizing, setFloatingSidebarResizing] = useDistinctState(false);
  const [sidebarClickInFlight, setSidebarClickInFlight] = useState(false);
  const [sidebarDragWidth, setSidebarDragWidth] = useState<number | null>(null);
  const peekControllerRef = useRef<WorkbenchSidebarPeekController | null>(null);
  // The floating surface keeps its last destination through its exit animation.
  const [peekDestination, setPeekDestination] = useState<WorkbenchPrimaryDestination | null>(null);
  const peekAvailabilityRef = useRef({ hosted: false, collapsed: false, animating: false });
  const pendingSidebarPersistedOpenRef = useRef<boolean | null>(null);

  const sidebarCollapsed = persistedCollapsed ?? localSidebarCollapsed;
  const storedSidebarWidth = persistedWidth ?? localSidebarWidth;
  const sidebarWidth = sidebarDragWidth ?? storedSidebarWidth;
  const motion = useCodexSidebarMotionState({
    initialOpen: !sidebarCollapsed,
    targetWidth: sidebarWidth,
    reducedMotion,
  });
  const sidebarOpen = motion.logicalOpen;
  const sidebarLogicalCollapsed = !sidebarOpen;
  const sidebarAnimating = motion.animating;

  const applySidebarCollapsed = useCallback(
    (collapsed: boolean) => {
      if (onCollapsedChange) {
        onCollapsedChange(collapsed);
        return;
      }
      setLocalSidebarCollapsed(collapsed);
    },
    [onCollapsedChange],
  );

  const setSidebarCollapsed = useCallback(
    (
      collapsed: boolean,
      options: {
        animate?: boolean;
      } = {},
    ) => {
      const nextOpen = !collapsed;
      motion.setOpen(nextOpen, { animate: options.animate });
      peekControllerRef.current?.close();
      pendingSidebarPersistedOpenRef.current = nextOpen;
      applySidebarCollapsed(collapsed);
    },
    [applySidebarCollapsed, motion],
  );

  const applySidebarWidth = useCallback(
    (
      width: number,
      phase: SidebarResizePhase = "end",
      surface: SidebarResizeSurface = "inline",
    ) => {
      if (surface === "inline" && shouldCollapseCodexSidebarResizeWidth(width)) {
        setSidebarDragWidth(null);
        setSidebarCollapsed(true);
        return;
      }

      const requestedWidth =
        surface === "floating" && phase !== "reset" ? width + WORKBENCH_SURFACE_GUTTER_PX : width;
      const nextWidth = clampCodexSidebarWidth(requestedWidth);
      motion.setTargetWidth(nextWidth);
      if (phase === "live") {
        setSidebarDragWidth(nextWidth);
        return;
      }

      setSidebarDragWidth(null);
      if (onWidthChange) {
        onWidthChange(nextWidth);
        return;
      }
      setLocalSidebarWidth(nextWidth);
    },
    [motion, onWidthChange, setSidebarCollapsed],
  );

  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed(motion.getOpen());
  }, [motion, setSidebarCollapsed]);

  const showRealSidebarFromFloatingPanel = useCallback(() => {
    setSidebarCollapsed(false, { animate: false });
  }, [setSidebarCollapsed]);

  useEffect(() => {
    const persistedOpen = !sidebarCollapsed;
    const pendingPersistedOpen = pendingSidebarPersistedOpenRef.current;
    if (pendingPersistedOpen !== null) {
      if (persistedOpen === pendingPersistedOpen) {
        pendingSidebarPersistedOpenRef.current = null;
        return;
      }
      if (motion.getOpen() === pendingPersistedOpen) return;
    }

    if (motion.getOpen() === persistedOpen) return;
    motion.setOpen(persistedOpen);
  }, [motion, sidebarCollapsed]);

  const getWindowZoom = useCallback(() => {
    const root = workbenchRootRef.current;
    if (!root) return 1;
    const raw = window.getComputedStyle(root).getPropertyValue("--codex-window-zoom");
    const value = Number.parseFloat(raw);
    return Number.isFinite(value) && value > 0 ? value : 1;
  }, [workbenchRootRef]);

  useEffect(() => {
    const controller = createWorkbenchSidebarPeekController({
      document,
      isEnabled: () => {
        const { hosted, collapsed, animating } = peekAvailabilityRef.current;
        return hosted && collapsed && !animating;
      },
      onPeekChange: (area) => {
        setPeekArea(area);
        if (area !== null) setPeekDestination(area);
      },
    });
    peekControllerRef.current = controller;
    // Focus a press left behind, such as on the button whose menu just closed, is not someone at
    // work; the first key pressed there makes it so without moving focus.
    const syncFocusWithin = () => {
      const focused = document.activeElement;
      const surface = focused?.closest(`[${WORKBENCH_SIDEBAR_PEEK_SURFACE_ATTRIBUTE}]`) ?? null;
      controller.setFocusWithin(surface !== null && focused?.matches(":focus-visible") === true);
    };
    document.addEventListener("focusin", syncFocusWithin);
    document.addEventListener("focusout", syncFocusWithin);
    document.addEventListener("keydown", syncFocusWithin);
    return () => {
      document.removeEventListener("focusin", syncFocusWithin);
      document.removeEventListener("focusout", syncFocusWithin);
      document.removeEventListener("keydown", syncFocusWithin);
      controller.dispose();
      peekControllerRef.current = null;
    };
  }, [setPeekArea]);

  useEffect(() => {
    peekAvailabilityRef.current = {
      hosted: routeHostsSidebar,
      collapsed: sidebarLogicalCollapsed,
      animating: sidebarAnimating,
    };
    peekControllerRef.current?.reconcile();
  }, [routeHostsSidebar, sidebarAnimating, sidebarLogicalCollapsed]);

  const setPeekHeld = useCallback((held: boolean) => {
    peekControllerRef.current?.setHeld(held);
  }, []);

  return {
    applySidebarWidth,
    floatingSidebarResizing,
    getWindowZoom,
    motion,
    peekArea,
    peekDestination,
    setFloatingSidebarResizing,
    setPeekHeld,
    setSidebarCollapsed,
    setSidebarClickInFlight,
    showRealSidebarFromFloatingPanel,
    sidebarAnimating,
    sidebarClickInFlight,
    sidebarCollapsed,
    sidebarLogicalCollapsed,
    sidebarOpen,
    sidebarWidth,
    toggleSidebarCollapsed,
  };
}
