import type {
  WorkbenchLayoutSnapshot,
  WorkbenchLayoutSnapshotV6,
  WorkbenchLayoutSnapshotV7,
  WorkbenchHomeLocation,
  WorkbenchLocation,
  WorkbenchSceneLocation,
  WorkbenchStableLocation,
} from "../../shared/workbench-layout";
import { WorkbenchLayoutSnapshotSchema } from "../../shared/schemas/workbench-layout";
import { normalizeAutomationsPath } from "../../shared/automations-route";
import type { HomeScope } from "../../shared/home-scope";
import {
  getRestorableWorkbenchLocation,
  getWorkbenchHomeLocation,
  getWorkbenchSceneReturnLocation,
} from "../../shared/workbench-layout";
import {
  areWorkbenchScenesEquivalent,
  makeWorkbenchSceneKey,
  workbenchSceneRecordsHistory,
  type WorkbenchSceneOwner,
  type WorkbenchSceneSnapshot,
} from "../../shared/workbench-scene";
import type { WorkbenchFocusTarget } from "./workbench-focus-landing";

const MAX_WORKBENCH_LOCATION_HISTORY = 50;

export interface WorkbenchWindowNavigationSnapshot {
  readonly location: WorkbenchLocation;
  readonly homeLocation: WorkbenchHomeLocation;
  readonly scenesByOwnerKey: Readonly<Record<string, WorkbenchSceneSnapshot>>;
  /** What had focus when the window left this place. */
  readonly focus?: WorkbenchFocusTarget;
}

export interface WorkbenchLocationHistory {
  readonly backStack: readonly WorkbenchWindowNavigationSnapshot[];
  readonly forwardStack: readonly WorkbenchWindowNavigationSnapshot[];
}

export interface WorkbenchWindowState {
  readonly location: WorkbenchLocation;
  readonly homeLocation: WorkbenchHomeLocation;
  readonly homeScope: HomeScope;
  readonly lastHomeScope: HomeScope | null;
  readonly databaseSearchByProject: Readonly<Record<string, string>>;
  readonly scenesByOwnerKey: Readonly<Record<string, WorkbenchSceneSnapshot>>;
  readonly history: WorkbenchLocationHistory;
}

export interface WorkbenchSessionCatalogEntry {
  readonly id: string;
  readonly projectId: string | null;
}

export function createWorkbenchWindowState(
  input: WorkbenchLayoutSnapshot | WorkbenchLayoutSnapshotV7 | WorkbenchLayoutSnapshotV6,
): WorkbenchWindowState {
  const snapshot = WorkbenchLayoutSnapshotSchema.parse(input);
  return {
    location: snapshot.location,
    homeLocation: snapshot.homeLocation,
    homeScope: snapshot.homeScope,
    lastHomeScope: snapshot.lastHomeScope,
    databaseSearchByProject: snapshot.databaseSearchByProject,
    scenesByOwnerKey: snapshot.scenesByOwnerKey,
    history: {
      backStack: [],
      forwardStack: [],
    },
  };
}

export function areWorkbenchLocationsEqual(
  left: WorkbenchLocation,
  right: WorkbenchLocation,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function snapshotWorkbenchNavigation(
  state: WorkbenchWindowState,
): WorkbenchWindowNavigationSnapshot {
  return {
    location: state.location,
    homeLocation: state.homeLocation,
    scenesByOwnerKey: state.scenesByOwnerKey,
  };
}

function areWorkbenchNavigationSnapshotsEqual(
  left: WorkbenchWindowNavigationSnapshot,
  right: WorkbenchWindowNavigationSnapshot,
): boolean {
  return (
    areWorkbenchLocationsEqual(left.location, right.location) &&
    areWorkbenchLocationsEqual(left.homeLocation, right.homeLocation) &&
    left.scenesByOwnerKey === right.scenesByOwnerKey
  );
}

function recordWorkbenchNavigationTransition(
  previous: WorkbenchWindowState,
  next: WorkbenchWindowState,
): WorkbenchWindowState {
  const previousSnapshot = snapshotWorkbenchNavigation(previous);
  const lastSnapshot = previous.history.backStack[previous.history.backStack.length - 1] ?? null;
  const backStack =
    lastSnapshot && areWorkbenchNavigationSnapshotsEqual(lastSnapshot, previousSnapshot)
      ? previous.history.backStack
      : [...previous.history.backStack, previousSnapshot].slice(-MAX_WORKBENCH_LOCATION_HISTORY);

  return {
    ...next,
    history: {
      backStack,
      forwardStack: [],
    },
  };
}

export function navigateWorkbenchWindow(
  state: WorkbenchWindowState,
  destination: WorkbenchLocation,
  options: { readonly record?: boolean } = {},
): WorkbenchWindowState {
  const location =
    destination.kind === "automations"
      ? { ...destination, path: normalizeAutomationsPath(destination.path) }
      : destination;
  if (areWorkbenchLocationsEqual(state.location, location)) return state;
  const next = {
    ...state,
    location,
    homeLocation: getWorkbenchHomeLocation(location) ?? state.homeLocation,
  };
  if (options.record === false) {
    return next;
  }

  return recordWorkbenchNavigationTransition(state, next);
}

/**
 * Back and Forward restore the layouts of Scenes whose changes they record. A Scene that records
 * none, such as Customize, keeps its current tabs: history moves between its pages instead.
 */
function restoreRecordedScenes(
  restored: WorkbenchWindowState["scenesByOwnerKey"],
  current: WorkbenchWindowState["scenesByOwnerKey"],
): WorkbenchWindowState["scenesByOwnerKey"] {
  let next = restored;
  for (const [key, scene] of Object.entries(current)) {
    if (workbenchSceneRecordsHistory(scene.owner) || next[key] === scene) continue;
    next = { ...next, [key]: scene };
  }
  return next;
}

export function navigateBackInWorkbenchWindow(state: WorkbenchWindowState): WorkbenchWindowState {
  const snapshot = state.history.backStack[state.history.backStack.length - 1] ?? null;
  if (!snapshot) return state;

  return {
    ...state,
    location: snapshot.location,
    homeLocation: snapshot.homeLocation,
    scenesByOwnerKey: restoreRecordedScenes(snapshot.scenesByOwnerKey, state.scenesByOwnerKey),
    history: {
      backStack: state.history.backStack.slice(0, -1),
      forwardStack: [snapshotWorkbenchNavigation(state), ...state.history.forwardStack].slice(
        0,
        MAX_WORKBENCH_LOCATION_HISTORY,
      ),
    },
  };
}

export function navigateForwardInWorkbenchWindow(
  state: WorkbenchWindowState,
): WorkbenchWindowState {
  const snapshot = state.history.forwardStack[0] ?? null;
  if (!snapshot) return state;

  return {
    ...state,
    location: snapshot.location,
    homeLocation: snapshot.homeLocation,
    scenesByOwnerKey: restoreRecordedScenes(snapshot.scenesByOwnerKey, state.scenesByOwnerKey),
    history: {
      backStack: [...state.history.backStack, snapshotWorkbenchNavigation(state)].slice(
        -MAX_WORKBENCH_LOCATION_HISTORY,
      ),
      forwardStack: state.history.forwardStack.slice(1),
    },
  };
}

function projectContextFromLocation(location: WorkbenchLocation): string | null {
  const sceneLocation = getWorkbenchSceneReturnLocation(location);
  if (sceneLocation.kind === "project" || sceneLocation.kind === "customize")
    return sceneLocation.projectId;
  if (sceneLocation.kind === "session") {
    return sceneLocation.projectContextId;
  }
  return null;
}

export function selectWorkbenchSession(
  state: WorkbenchWindowState,
  input: WorkbenchSessionCatalogEntry,
): WorkbenchWindowState {
  const projectContextId = input.projectId ?? projectContextFromLocation(state.location);
  return navigateWorkbenchWindow(state, {
    kind: "session",
    sessionId: input.id,
    projectContextId,
  });
}

/**
 * Automations presents a run or Heartbeat chat in place: the route keeps the Automations
 * destination and carries the chat's Session as its Scene.
 */
export function presentWorkbenchAutomationSession(
  state: WorkbenchWindowState,
  input: { readonly path: string; readonly session: WorkbenchSessionCatalogEntry },
): WorkbenchWindowState {
  const projectContextId = input.session.projectId ?? projectContextFromLocation(state.location);
  return navigateWorkbenchWindow(state, {
    kind: "automations",
    path: input.path,
    returnTo: { kind: "session", sessionId: input.session.id, projectContextId },
  });
}

export function selectWorkbenchProject(
  state: WorkbenchWindowState,
  projectId: string | null,
): WorkbenchWindowState {
  return navigateWorkbenchWindow(
    state,
    projectId ? { kind: "project", projectId } : { kind: "empty" },
  );
}

export function selectWorkbenchLibrary(state: WorkbenchWindowState): WorkbenchWindowState {
  return navigateWorkbenchWindow(state, { kind: "library" });
}

export function selectWorkbenchInbox(state: WorkbenchWindowState): WorkbenchWindowState {
  return navigateWorkbenchWindow(state, { kind: "inbox" });
}

export function selectWorkbenchHome(state: WorkbenchWindowState): WorkbenchWindowState {
  return navigateWorkbenchWindow(state, state.homeLocation);
}

export function openWorkbenchRoute(
  state: WorkbenchWindowState,
  route:
    | { readonly kind: "settings"; readonly path: string }
    | { readonly kind: "automations"; readonly path: string }
    | Omit<Extract<WorkbenchStableLocation, { kind: "plugin_app" }>, "returnTo">
    | { readonly kind: "insights"; readonly path: string }
    | { readonly kind: "settled"; readonly path: string }
    | {
        readonly kind: "pending-worktree";
        readonly clientThreadId: string;
        readonly expectedHostId?: string;
      },
): WorkbenchWindowState {
  if (route.kind === "settings") {
    const returnTo =
      state.location.kind === "settings" || state.location.kind === "pending-worktree"
        ? state.location.returnTo
        : state.location;
    return navigateWorkbenchWindow(state, { ...route, returnTo });
  }
  const returnTo = getWorkbenchSceneReturnLocation(state.location);
  return navigateWorkbenchWindow(state, {
    ...route,
    returnTo,
  });
}

/**
 * Returns to the Scene a route opened over. When that Scene is exactly the previous history
 * entry, closing steps back instead, so Back after leaving never reopens the route and Forward
 * can.
 */
export function closeWorkbenchRoute(state: WorkbenchWindowState): WorkbenchWindowState {
  if (!("returnTo" in state.location)) return state;
  const returned = navigateWorkbenchWindow(state, state.location.returnTo, { record: false });
  const previous = state.history.backStack[state.history.backStack.length - 1] ?? null;
  if (
    previous &&
    areWorkbenchNavigationSnapshotsEqual(previous, snapshotWorkbenchNavigation(returned))
  ) {
    return navigateBackInWorkbenchWindow(state);
  }
  return navigateWorkbenchWindow(state, state.location.returnTo);
}

export function setWorkbenchDatabaseSearch(
  state: WorkbenchWindowState,
  projectId: string,
  value: string,
): WorkbenchWindowState {
  if (state.databaseSearchByProject[projectId] === value) return state;
  return {
    ...state,
    databaseSearchByProject: {
      ...state.databaseSearchByProject,
      [projectId]: value,
    },
  };
}

/**
 * The Scene a window keeps when `next` is written over `previous`. A write that changes nothing
 * the Scene presents keeps the stored snapshot, so it publishes no state, records no history and
 * schedules no persistence. Focus and hover routinely ask for the state a Scene is already in.
 */
function settleWorkbenchScene(
  previous: WorkbenchSceneSnapshot | undefined,
  next: WorkbenchSceneSnapshot,
): WorkbenchSceneSnapshot {
  return previous && areWorkbenchScenesEquivalent(previous, next) ? previous : next;
}

export function updateWorkbenchScene(
  state: WorkbenchWindowState,
  owner: WorkbenchSceneOwner,
  update:
    | WorkbenchSceneSnapshot
    | ((previous: WorkbenchSceneSnapshot | undefined) => WorkbenchSceneSnapshot),
  options: { readonly recordHistory?: boolean } = {},
): WorkbenchWindowState {
  const sceneKey = makeWorkbenchSceneKey(owner);
  const previous = state.scenesByOwnerKey[sceneKey];
  const next = settleWorkbenchScene(
    previous,
    typeof update === "function" ? update(previous) : update,
  );
  if (makeWorkbenchSceneKey(next.owner) !== sceneKey || previous === next) {
    return state;
  }

  const nextState = {
    ...state,
    scenesByOwnerKey: {
      ...state.scenesByOwnerKey,
      [sceneKey]: next,
    },
  };
  return options.recordHistory === false || !workbenchSceneRecordsHistory(owner)
    ? nextState
    : recordWorkbenchNavigationTransition(state, nextState);
}

export function updateWorkbenchSceneAndNavigate(
  state: WorkbenchWindowState,
  owner: WorkbenchSceneOwner,
  update: (previous: WorkbenchSceneSnapshot | undefined) => WorkbenchSceneSnapshot,
  location: WorkbenchSceneLocation,
  options: { readonly record?: boolean } = {},
): WorkbenchWindowState {
  const sceneKey = makeWorkbenchSceneKey(owner);
  const previous = state.scenesByOwnerKey[sceneKey];
  const nextScene = settleWorkbenchScene(previous, update(previous));
  if (makeWorkbenchSceneKey(nextScene.owner) !== sceneKey) return state;
  const sceneChanged = previous !== nextScene;
  if (!sceneChanged && areWorkbenchLocationsEqual(state.location, location)) return state;
  const next = {
    ...state,
    location,
    homeLocation: getWorkbenchHomeLocation(location) ?? state.homeLocation,
    scenesByOwnerKey: sceneChanged
      ? { ...state.scenesByOwnerKey, [sceneKey]: nextScene }
      : state.scenesByOwnerKey,
  };
  return options.record === false ? next : recordWorkbenchNavigationTransition(state, next);
}

function repairLocationForMissingOwner(
  location: WorkbenchSceneLocation,
  owner: WorkbenchSceneOwner,
): WorkbenchSceneLocation;
function repairLocationForMissingOwner(
  location: WorkbenchStableLocation,
  owner: WorkbenchSceneOwner,
): WorkbenchStableLocation;
function repairLocationForMissingOwner(
  location: WorkbenchLocation,
  owner: WorkbenchSceneOwner,
): WorkbenchLocation;
function repairLocationForMissingOwner(
  location: WorkbenchLocation,
  owner: WorkbenchSceneOwner,
): WorkbenchLocation {
  if (location.kind === "settings") {
    const returnTo = repairLocationForMissingOwner(location.returnTo, owner);
    return returnTo === location.returnTo ? location : { ...location, returnTo };
  }
  if ("returnTo" in location) {
    const returnTo = repairLocationForMissingOwner(location.returnTo, owner);
    return returnTo === location.returnTo ? location : { ...location, returnTo };
  }
  const current = location;
  let next: WorkbenchSceneLocation = current;
  if (
    owner.kind === "session" &&
    current.kind === "session" &&
    current.sessionId === owner.sessionId
  ) {
    next = current.projectContextId
      ? { kind: "project", projectId: current.projectContextId }
      : { kind: "empty" };
  }
  if (
    owner.kind === "project" &&
    current.kind === "project" &&
    current.projectId === owner.projectId
  ) {
    next = { kind: "empty" };
  }
  if (
    owner.kind === "project" &&
    current.kind === "session" &&
    current.projectContextId === owner.projectId
  ) {
    next = { ...current, projectContextId: null };
  }
  if (
    owner.kind === "project" &&
    current.kind === "customize" &&
    current.projectId === owner.projectId
  ) {
    next = { ...current, projectId: null };
  }
  if (next === current) return location;
  return next;
}

function pruneWorkbenchNavigationSnapshot(
  snapshot: WorkbenchWindowNavigationSnapshot,
  owner: WorkbenchSceneOwner,
): WorkbenchWindowNavigationSnapshot {
  const location = repairLocationForMissingOwner(snapshot.location, owner);
  const homeLocation = getWorkbenchHomeLocation(
    repairLocationForMissingOwner(snapshot.homeLocation, owner),
  ) ?? { kind: "empty" };
  const sceneKey = makeWorkbenchSceneKey(owner);
  const hasScene = snapshot.scenesByOwnerKey[sceneKey] !== undefined;
  if (location === snapshot.location && homeLocation === snapshot.homeLocation && !hasScene) {
    return snapshot;
  }
  const scenesByOwnerKey = hasScene
    ? Object.fromEntries(
        Object.entries(snapshot.scenesByOwnerKey).filter(([key]) => key !== sceneKey),
      )
    : snapshot.scenesByOwnerKey;
  return { location, homeLocation, scenesByOwnerKey };
}

function pruneWorkbenchNavigationStack(
  stack: readonly WorkbenchWindowNavigationSnapshot[],
  owner: WorkbenchSceneOwner,
): readonly WorkbenchWindowNavigationSnapshot[] {
  const next = stack.map((snapshot) => pruneWorkbenchNavigationSnapshot(snapshot, owner));
  return next.every((snapshot, index) => snapshot === stack[index]) ? stack : next;
}

/** Authoritative owner removal repairs retained destinations and history before they can reopen it. */
export function removeWorkbenchScene(
  state: WorkbenchWindowState,
  owner: WorkbenchSceneOwner,
): WorkbenchWindowState {
  const snapshot = snapshotWorkbenchNavigation(state);
  const next = pruneWorkbenchNavigationSnapshot(snapshot, owner);
  const backStack = pruneWorkbenchNavigationStack(state.history.backStack, owner);
  const forwardStack = pruneWorkbenchNavigationStack(state.history.forwardStack, owner);
  if (
    next === snapshot &&
    backStack === state.history.backStack &&
    forwardStack === state.history.forwardStack
  ) {
    return state;
  }
  return { ...state, ...next, history: { backStack, forwardStack } };
}

export function reconcileMissingWorkbenchSession(
  state: WorkbenchWindowState,
  sessionId: string,
): WorkbenchWindowState {
  return removeWorkbenchScene(state, { kind: "session", sessionId });
}

/**
 * A shown chat that moves into another Project takes the window's Project context with it, as
 * selecting it there would, so New chat and the sidebar follow the chat. History is unchanged.
 */
export function reconcileWorkbenchSessionProject(
  state: WorkbenchWindowState,
  sessionId: string,
  projectId: string,
): WorkbenchWindowState {
  const location = withSessionProjectContext(state.location, sessionId, projectId);
  if (location === state.location) return state;
  return {
    ...state,
    location,
    homeLocation: getWorkbenchHomeLocation(location) ?? state.homeLocation,
  };
}

function withSessionProjectContext(
  location: WorkbenchSceneLocation,
  sessionId: string,
  projectId: string,
): WorkbenchSceneLocation;
function withSessionProjectContext(
  location: WorkbenchStableLocation,
  sessionId: string,
  projectId: string,
): WorkbenchStableLocation;
function withSessionProjectContext(
  location: WorkbenchLocation,
  sessionId: string,
  projectId: string,
): WorkbenchLocation;
function withSessionProjectContext(
  location: WorkbenchLocation,
  sessionId: string,
  projectId: string,
): WorkbenchLocation {
  if (location.kind === "settings") {
    const returnTo = withSessionProjectContext(location.returnTo, sessionId, projectId);
    return returnTo === location.returnTo ? location : { ...location, returnTo };
  }
  if ("returnTo" in location) {
    const returnTo = withSessionProjectContext(location.returnTo, sessionId, projectId);
    return returnTo === location.returnTo ? location : { ...location, returnTo };
  }
  return location.kind === "session" &&
    location.sessionId === sessionId &&
    location.projectContextId !== projectId
    ? { ...location, projectContextId: projectId }
    : location;
}

export function replaceWorkbenchWindowSnapshot(
  state: WorkbenchWindowState,
  snapshot: Parameters<typeof createWorkbenchWindowState>[0],
): WorkbenchWindowState {
  return {
    ...createWorkbenchWindowState(snapshot),
    history: state.history,
  };
}

export function snapshotWorkbenchWindowState(state: WorkbenchWindowState): WorkbenchLayoutSnapshot {
  const location = getRestorableWorkbenchLocation(state.location);
  return {
    version: 13,
    location,
    homeLocation: getWorkbenchHomeLocation(location) ?? state.homeLocation,
    homeScope: state.homeScope,
    lastHomeScope: state.lastHomeScope,
    databaseSearchByProject: {
      ...state.databaseSearchByProject,
    },
    scenesByOwnerKey: {
      ...state.scenesByOwnerKey,
    },
  };
}
