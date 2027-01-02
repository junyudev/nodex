import {
  DEFAULT_MINI_ANCHOR,
  DEFAULT_MINI_SETTINGS,
  miniVisibility,
  EMPTY_MINI_COVERAGE,
  type MiniGeometry,
  type MiniCoverage,
  type MiniHideReason,
  type MiniPresentationEvent,
  type MiniVisibility,
} from "../../shared/mini";

interface MiniPresence {
  readonly visibility: MiniVisibility;
  readonly coverage: MiniCoverage;
  readonly previewsDocked: boolean;
  readonly previewDockRequested: boolean;
  /** Mini has to say how a window save stands, wherever else it would be off screen. */
  readonly announcing: boolean;
}

export interface MiniPresentationState extends MiniPresence {
  readonly geometry: MiniGeometry;
  readonly event: MiniPresentationEvent;
}

export type MiniPresentationAction =
  | { readonly kind: "presence"; readonly update: Partial<MiniPresence> }
  | { readonly kind: "geometry"; readonly geometry: MiniGeometry }
  | { readonly kind: "shortcut" }
  | { readonly kind: "focus" }
  | { readonly kind: "release"; readonly generation: number }
  | { readonly kind: "open-settled"; readonly opened: boolean; readonly hasKeyboard: boolean }
  | { readonly kind: "blur"; readonly dialogOpen: boolean }
  | { readonly kind: "renderer-lost" };

export function initialMiniPresentation(
  visibility = miniVisibility(DEFAULT_MINI_SETTINGS),
): MiniPresentationState {
  return {
    visibility,
    coverage: EMPTY_MINI_COVERAGE,
    previewsDocked: false,
    previewDockRequested: false,
    announcing: false,
    geometry: { anchor: DEFAULT_MINI_ANCHOR, dock: { x: 0, y: 0 } },
    event: { kind: "hidden", generation: 0, reason: "idle" },
  };
}

function show(
  state: MiniPresentationState,
  kind: "focused" | "resting" | "notice",
): MiniPresentationState {
  if (kind === state.event.kind) return state;
  return { ...state, event: { kind, generation: state.event.generation + 1, ...state.geometry } };
}

function hide(state: MiniPresentationState, reason: MiniHideReason): MiniPresentationState {
  if (state.event.kind === "hidden") return state;
  return { ...state, event: { kind: "hidden", generation: state.event.generation + 1, reason } };
}

function settle(state: MiniPresentationState, reason: MiniHideReason): MiniPresentationState {
  if (state.visibility !== "on-demand" && (state.previewsDocked || state.previewDockRequested)) {
    return show(state, "resting");
  }
  const shouldRest =
    state.visibility === "always" || (state.visibility === "active" && state.coverage.showing);
  if (shouldRest) return show(state, "resting");
  return state.announcing ? show(state, "notice") : hide(state, reason);
}

/**
 * Whether Mini stands in for the chats and Page Turns it covers: while it rests on screen, and while
 * it rests `When active` off screen, since their news is what brings it on screen. A notice of its
 * own changes neither. A focused Mini has the person typing, and a Mini put away is not there to
 * tell them, so the usual notifications apply.
 */
export const miniStandsIn = ({ event, visibility }: MiniPresentationState): boolean =>
  event.kind === "resting" || (event.kind !== "focused" && visibility === "active");

export function transitionMiniPresentation(
  state: MiniPresentationState,
  action: MiniPresentationAction,
): MiniPresentationState {
  switch (action.kind) {
    case "focus":
      return show(state, "focused");
    case "shortcut":
      return state.event.kind === "focused" ? settle(state, "toggled") : show(state, "focused");
    case "release":
      if (state.event.kind !== "focused" || state.event.generation !== action.generation)
        return state;
      return settle(state, "dismissed");
    case "open-settled":
      if (state.event.kind !== "focused" || action.hasKeyboard) return state;
      return settle(state, action.opened ? "finished" : "blurred");
    case "blur":
      return state.event.kind === "focused" && !action.dialogOpen
        ? settle(state, "blurred")
        : state;
    case "presence": {
      const next = { ...state, ...action.update };
      if (next.visibility === "on-demand" && state.visibility !== "on-demand") {
        const put = { ...next, previewDockRequested: false };
        return next.announcing ? show(put, "notice") : hide(put, "idle");
      }
      return next.event.kind === "focused" ? next : settle(next, "idle");
    }
    case "geometry": {
      const { geometry } = action;
      const previous = state.geometry;
      if (
        geometry.dock.x === previous.dock.x &&
        geometry.dock.y === previous.dock.y &&
        geometry.anchor.vertical === previous.anchor.vertical &&
        geometry.anchor.horizontal === previous.anchor.horizontal
      )
        return state;
      const event = state.event.kind === "hidden" ? state.event : { ...state.event, ...geometry };
      return { ...state, geometry, event };
    }
    case "renderer-lost":
      return hide({ ...state, coverage: EMPTY_MINI_COVERAGE }, "finished");
  }
}
