import {
  isWorkbenchPrimaryDestination,
  type WorkbenchPrimaryDestination,
} from "../../shared/workbench-layout";

/**
 * Hover peek for a collapsed contextual sidebar.
 *
 * While the sidebar is collapsed, the navigation rail is its handle: reaching it
 * shows the sidebar at once, and tolerance for a stray pointer lives on the way
 * out, never on the way in. Empty rail peeks the routed destination's sidebar
 * and a destination peeks its own; once a peek shows, moving onto another
 * destination switches it, while empty rail and the rail's other controls keep
 * what is showing. Those other controls never open a peek, and pressing one
 * closes it to make way for what the control opens.
 *
 * A pointer that overshoots the rail through the window's left edge has still
 * reached it, so the peek opens or stays until the pointer returns elsewhere or
 * the window loses focus.
 *
 * The peek stays open while the pointer is on the rail or the surface, while it
 * travels from the peeked destination toward the surface (a safe triangle aimed
 * at the surface's near edge, which also delays switching to a destination
 * crossed on the way), while a menu, card or dialog opened from it is open,
 * while the keyboard is at work inside, and during a drag that started inside.
 * Leaving all of those closes it after a short grace period. Escape and explicit
 * closes end it at once and keep it closed until the pointer leaves the rail and
 * the surface or reaches a destination.
 */

/** Marks a rail destination; its value is the destination whose sidebar it peeks. */
export const WORKBENCH_SIDEBAR_PEEK_DESTINATION_ATTRIBUTE = "data-workbench-destination";
/** Marks the rail; its value is the routed destination, which empty rail peeks. */
export const WORKBENCH_SIDEBAR_PEEK_ZONE_ATTRIBUTE = "data-workbench-sidebar-peek-zone";
export const WORKBENCH_SIDEBAR_PEEK_SURFACE_ATTRIBUTE = "data-workbench-sidebar-peek-surface";

export const WORKBENCH_SIDEBAR_PEEK_SWITCH_DELAY_MS = 300;
export const WORKBENCH_SIDEBAR_PEEK_CLOSE_DELAY_MS = 180;
export const WORKBENCH_SIDEBAR_PEEK_AIM_TIMEOUT_MS = 1_000;
const SAFE_TRIANGLE_EDGE_SLOP_PX = 8;

const DESTINATION_SELECTOR = `[${WORKBENCH_SIDEBAR_PEEK_DESTINATION_ATTRIBUTE}]`;
const ZONE_SELECTOR = `[${WORKBENCH_SIDEBAR_PEEK_ZONE_ATTRIBUTE}]`;
const SURFACE_SELECTOR = `[${WORKBENCH_SIDEBAR_PEEK_SURFACE_ATTRIBUTE}]`;
const ZONE_CONTROL_SELECTOR = "button, a[href], [role='button']";

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Rect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface SafeTriangle {
  readonly start: Point;
  readonly endA: Point;
  readonly endB: Point;
}

/** Triangle from the pointer to the destination's near vertical edge, padded vertically. */
export function buildSafeTriangle(pointer: Point, destination: Rect): SafeTriangle | null {
  if (destination.width <= 0 || destination.height <= 0) return null;
  const edgeX = pointer.x <= destination.left ? destination.left : destination.right;
  return {
    start: pointer,
    endA: { x: edgeX, y: destination.top - SAFE_TRIANGLE_EDGE_SLOP_PX },
    endB: { x: edgeX, y: destination.bottom + SAFE_TRIANGLE_EDGE_SLOP_PX },
  };
}

function edgeSign(point: Point, from: Point, to: Point): number {
  return (point.x - to.x) * (from.y - to.y) - (from.x - to.x) * (point.y - to.y);
}

export function isPointInSafeTriangle(point: Point, triangle: SafeTriangle): boolean {
  const a = edgeSign(point, triangle.start, triangle.endA);
  const b = edgeSign(point, triangle.endA, triangle.endB);
  const c = edgeSign(point, triangle.endB, triangle.start);
  const hasNegative = a < 0 || b < 0 || c < 0;
  const hasPositive = a > 0 || b > 0 || c > 0;
  return !(hasNegative && hasPositive);
}

interface PeekTimers {
  readonly setTimeout: (callback: () => void, delayMs: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
}

export interface WorkbenchSidebarPeekControllerOptions {
  readonly document: Document;
  /** Peek is available only while the contextual sidebar is collapsed and settled. */
  readonly isEnabled: () => boolean;
  readonly onPeekChange: (destination: WorkbenchPrimaryDestination | null) => void;
  readonly timers?: PeekTimers;
}

export interface WorkbenchSidebarPeekController {
  /** Re-evaluate after an external input (enabled state, hold, focus) changes. */
  readonly reconcile: () => void;
  /** Something opened from the surface, such as a menu, a card or a dialog, is open. */
  readonly setHeld: (held: boolean) => void;
  /** Visible focus, from the keyboard or in a text field, is inside the surface. */
  readonly setFocusWithin: (focused: boolean) => void;
  readonly close: () => void;
  readonly dispose: () => void;
}

function readDestination(
  element: Element | null,
  attribute: string,
): WorkbenchPrimaryDestination | null {
  const value = element?.getAttribute(attribute);
  return isWorkbenchPrimaryDestination(value) ? value : null;
}

export function createWorkbenchSidebarPeekController({
  document,
  isEnabled,
  onPeekChange,
  timers = {
    setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
    clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
}: WorkbenchSidebarPeekControllerOptions): WorkbenchSidebarPeekController {
  let current: WorkbenchPrimaryDestination | null = null;
  // The destination under the pointer.
  let hovered: WorkbenchPrimaryDestination | null = null;
  // The routed destination while a hovering pointer is on empty rail.
  let railZone: WorkbenchPrimaryDestination | null = null;
  let pointerOnRail = false;
  // The pointer is on a rail control that is not a destination.
  let pointerOnRailControl = false;
  // The pointer left the window through the rail's edge and has not returned.
  let pointerBeyondRail = false;
  let pointerInSurface = false;
  let dragging = false;
  let held = false;
  let focusWithin = false;
  let suppressed = false;
  let lastPointer: Point | null = null;
  let switchTimer: unknown = null;
  let closeTimer: unknown = null;
  let aimTimer: unknown = null;
  let releaseAim: (() => void) | null = null;

  const clearSwitchTimer = () => {
    if (switchTimer !== null) timers.clearTimeout(switchTimer);
    switchTimer = null;
  };
  const clearCloseTimer = () => {
    if (closeTimer !== null) timers.clearTimeout(closeTimer);
    closeTimer = null;
  };
  const dropAim = () => {
    if (aimTimer !== null) timers.clearTimeout(aimTimer);
    aimTimer = null;
    releaseAim?.();
    releaseAim = null;
  };

  const publish = (next: WorkbenchPrimaryDestination | null) => {
    if (current === next) return;
    current = next;
    onPeekChange(next);
  };

  const closeNow = () => {
    clearSwitchTimer();
    clearCloseTimer();
    dropAim();
    pointerInSurface = false;
    publish(null);
  };

  const open = (destination: WorkbenchPrimaryDestination) => {
    clearSwitchTimer();
    dropAim();
    publish(destination);
  };

  // Empty rail opens the routed destination but never switches an open peek.
  const target = () => hovered ?? (current === null ? railZone : null);

  const keptAlive = () =>
    pointerInSurface || pointerOnRail || dragging || held || focusWithin || releaseAim !== null;

  const reconcile = () => {
    if (!isEnabled() || suppressed) {
      closeNow();
      return;
    }
    if (current !== null && (held || focusWithin)) {
      clearSwitchTimer();
      clearCloseTimer();
      return;
    }
    const next = target();
    if (next !== null) {
      clearCloseTimer();
      if (next === current) {
        clearSwitchTimer();
        return;
      }
      if (releaseAim === null) {
        open(next);
        return;
      }
      if (switchTimer === null) {
        switchTimer = timers.setTimeout(() => {
          switchTimer = null;
          if (target() === next) open(next);
        }, WORKBENCH_SIDEBAR_PEEK_SWITCH_DELAY_MS);
      }
      return;
    }
    clearSwitchTimer();
    if (current === null) return;
    if (keptAlive()) {
      clearCloseTimer();
      return;
    }
    if (closeTimer === null) {
      closeTimer = timers.setTimeout(() => {
        closeTimer = null;
        if (target() === null && !keptAlive()) publish(null);
      }, WORKBENCH_SIDEBAR_PEEK_CLOSE_DELAY_MS);
    }
  };

  const restartAimTimeout = () => {
    if (aimTimer !== null) timers.clearTimeout(aimTimer);
    aimTimer = timers.setTimeout(() => {
      aimTimer = null;
      releaseAim?.();
      releaseAim = null;
      reconcile();
    }, WORKBENCH_SIDEBAR_PEEK_AIM_TIMEOUT_MS);
  };

  /** Keep the peek while the pointer heads from `origin` toward the surface. */
  const aimAtSurface = (origin: Point, source: Element | null) => {
    const surface = document.querySelector(SURFACE_SELECTOR);
    if (!surface) return;
    const triangle = buildSafeTriangle(origin, surface.getBoundingClientRect());
    if (!triangle) return;
    dropAim();
    const onMove = (event: PointerEvent) => {
      const path = event.composedPath();
      if (path.includes(surface) || (source !== null && path.includes(source))) {
        dropAim();
        return;
      }
      if (isPointInSafeTriangle({ x: event.clientX, y: event.clientY }, triangle)) {
        restartAimTimeout();
        return;
      }
      dropAim();
      reconcile();
    };
    document.addEventListener("pointermove", onMove, true);
    releaseAim = () => document.removeEventListener("pointermove", onMove, true);
    restartAimTimeout();
  };

  const handlePointerMove = (event: PointerEvent) => {
    const coarse = event.pointerType === "touch" || event.buttons > 0;
    if (coarse) dropAim();
    const element = event.target instanceof Element ? event.target : null;
    const point = { x: event.clientX, y: event.clientY };
    lastPointer = point;
    pointerInSurface = element?.closest(SURFACE_SELECTOR) != null;
    const zone = element?.closest(ZONE_SELECTOR) ?? null;
    const destination = zone === null ? null : (element?.closest(DESTINATION_SELECTOR) ?? null);
    const control = zone === null ? null : (element?.closest(ZONE_CONTROL_SELECTOR) ?? null);
    pointerBeyondRail = false;
    pointerOnRail = zone !== null;
    pointerOnRailControl =
      destination === null && control !== null && zone?.contains(control) === true;
    const nextHovered = coarse
      ? null
      : readDestination(destination, WORKBENCH_SIDEBAR_PEEK_DESTINATION_ATTRIBUTE);
    railZone =
      coarse || zone === null || destination !== null || pointerOnRailControl
        ? null
        : readDestination(zone, WORKBENCH_SIDEBAR_PEEK_ZONE_ATTRIBUTE);
    if (nextHovered !== hovered) {
      clearSwitchTimer();
      if (nextHovered !== null) suppressed = false;
    }
    hovered = nextHovered;
    if (!pointerInSurface && zone === null) suppressed = false;
    reconcile();
  };

  const handlePointerOut = (event: PointerEvent) => {
    if (event.pointerType !== "mouse" || event.buttons > 0 || current === null) return;
    const destination =
      event.target instanceof Element ? event.target.closest(DESTINATION_SELECTOR) : null;
    if (
      destination === null ||
      readDestination(destination, WORKBENCH_SIDEBAR_PEEK_DESTINATION_ATTRIBUTE) !== current
    ) {
      return;
    }
    if (event.relatedTarget instanceof Node && destination.contains(event.relatedTarget)) return;
    aimAtSurface(lastPointer ?? { x: event.clientX, y: event.clientY }, destination);
  };

  /** The rail when the pointer left the window through the edge the rail lines. */
  const railLeftBehind = (event: PointerEvent): Element | null => {
    const rail = document.querySelector(ZONE_SELECTOR);
    if (!rail) return null;
    // The event reports either where the pointer went or the last place it was seen inside.
    const { left, top, right, bottom } = rail.getBoundingClientRect();
    const { clientX: x, clientY: y } = event;
    if (x > right || y < top || y > bottom) return null;
    return x - left < Math.min(y - top, bottom - y) ? rail : null;
  };

  // Leaving the web contents (including onto a native menu) only ends hover; an
  // open layer of the sidebar or the keyboard inside still keeps the peek.
  const handleDocumentLeave = (event: PointerEvent) => {
    const hovering = event.pointerType !== "touch" && event.buttons === 0;
    const rail = hovering && document.hasFocus() ? railLeftBehind(event) : null;
    pointerBeyondRail = rail !== null;
    hovered = null;
    railZone =
      rail === null || pointerOnRailControl
        ? null
        : readDestination(rail, WORKBENCH_SIDEBAR_PEEK_ZONE_ATTRIBUTE);
    pointerOnRail = rail !== null;
    pointerOnRailControl = false;
    pointerInSurface = false;
    dropAim();
    reconcile();
  };

  const handleWindowBlur = () => {
    if (!pointerBeyondRail) return;
    pointerBeyondRail = false;
    pointerOnRail = false;
    railZone = null;
    reconcile();
  };

  const closeUntilPointerLeaves = () => {
    suppressed = true;
    closeNow();
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || current === null || held || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    closeUntilPointerLeaves();
  };

  const handlePointerDown = () => {
    dropAim();
    if (pointerOnRailControl) closeUntilPointerLeaves();
  };
  const handleDragStart = (event: DragEvent) => {
    dragging = event.target instanceof Element && event.target.closest(SURFACE_SELECTOR) != null;
  };
  const handleDragEnd = () => {
    dragging = false;
    reconcile();
  };

  document.addEventListener("pointermove", handlePointerMove, { passive: true });
  document.addEventListener("pointerover", handlePointerMove, { passive: true });
  document.addEventListener("pointerout", handlePointerOut, { passive: true });
  document.documentElement.addEventListener("pointerleave", handleDocumentLeave);
  document.defaultView?.addEventListener("blur", handleWindowBlur);
  document.addEventListener("keydown", handleKeyDown);
  document.addEventListener("pointerdown", handlePointerDown, true);
  document.addEventListener("dragstart", handleDragStart);
  document.addEventListener("dragend", handleDragEnd);
  document.addEventListener("drop", handleDragEnd);

  return {
    reconcile,
    setHeld: (next) => {
      if (held === next) return;
      held = next;
      // A layer can close with the pointer outside the surface (for example after
      // choosing an item); give it the same aimed path back as a rail destination.
      if (!next && current !== null && lastPointer !== null && !pointerInSurface) {
        aimAtSurface(lastPointer, null);
      }
      reconcile();
    },
    setFocusWithin: (next) => {
      if (focusWithin === next) return;
      focusWithin = next;
      reconcile();
    },
    close: closeUntilPointerLeaves,
    dispose: () => {
      clearSwitchTimer();
      clearCloseTimer();
      dropAim();
      document.removeEventListener("pointermove", handlePointerMove);
      document.removeEventListener("pointerover", handlePointerMove);
      document.removeEventListener("pointerout", handlePointerOut);
      document.documentElement.removeEventListener("pointerleave", handleDocumentLeave);
      document.defaultView?.removeEventListener("blur", handleWindowBlur);
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("dragstart", handleDragStart);
      document.removeEventListener("dragend", handleDragEnd);
      document.removeEventListener("drop", handleDragEnd);
    },
  };
}
