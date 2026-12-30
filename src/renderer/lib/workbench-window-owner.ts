import { homeScopeShowsAll, sameHomeScope, type HomeScope } from "../../shared/home-scope";
import { createSecureRuntimeId } from "../../shared/secure-runtime-id";
import type { WorkspaceRelocation } from "../../shared/execution-workspace-path";
import type { ChatSearchReveal } from "./chat-search-reveal";
import type { WorkbenchPendingSurfaceReveal } from "./workbench-surface-reveal";
import { resolveAutomationsRouteState } from "./workbench-automations-routes";
import type { BrowserSidebarTabSnapshot } from "../../shared/browser-sidebar";
import type { PanelId } from "../../shared/types";
import {
  createDefaultWorkbenchLayoutSnapshot,
  sameWorkbenchLocation,
  type WorkbenchLayoutSnapshot,
  type WorkbenchLocation,
  type WorkbenchSceneLocation,
} from "../../shared/workbench-layout";
import {
  makeWorkbenchSceneKey,
  type WorkbenchSceneOwner,
  type WorkbenchSceneSnapshot,
} from "../../shared/workbench-scene";
import { appScope, scopedAtom, scopedDerivedAtom, type ScopeHandle } from "./maitai/maitai-store";
import {
  databaseViewPresentationIdentity,
  type WorkbenchDatabaseViewReference,
} from "./workbench-database-view-presentation";
import {
  createWorkbenchEphemeralPanelState,
  makeWorkbenchSurfaceReveal,
  reduceWorkbenchEphemeralPanelState,
  type WorkbenchEphemeralPanelAction,
  type WorkbenchEphemeralPanelState,
} from "./workbench-ephemeral-panel-state";
import {
  areWorkbenchLocationsEqual,
  closeWorkbenchRoute,
  createWorkbenchWindowState,
  navigateBackInWorkbenchWindow,
  navigateForwardInWorkbenchWindow,
  navigateWorkbenchWindow,
  openWorkbenchRoute,
  reconcileMissingWorkbenchSession,
  reconcileWorkbenchSessionProject,
  removeWorkbenchScene,
  replaceWorkbenchWindowSnapshot,
  selectWorkbenchHome,
  selectWorkbenchInbox,
  selectWorkbenchLibrary,
  selectWorkbenchProject,
  presentWorkbenchAutomationSession,
  selectWorkbenchSession,
  setWorkbenchDatabaseSearch,
  snapshotWorkbenchWindowState,
  updateWorkbenchScene,
  updateWorkbenchSceneAndNavigate,
  type WorkbenchSessionCatalogEntry,
  type WorkbenchWindowState,
} from "./workbench-window-state";

import {
  findWorkbenchPanelLeaf,
  getWorkbenchPanelActiveLeaf,
} from "../../shared/workbench-panel-layout";
import { readWorkbenchAgentContext } from "./workbench-agent-context";
import { followBrowserPages } from "./workbench-browser-tabs";
import { projectWorkbenchScenePreviews } from "./workbench-scene-preview";
import { inheritForkedWorkbenchScene } from "./workbench-scene-fork";
import {
  beginWorkbenchFocus,
  createWorkbenchFocusLanding,
  describeWorkbenchTabFocus,
  panelTabFocusTarget,
  readLastWorkbenchFocus,
  readWorkbenchFocusTrail,
  readWorkbenchHistoryFocus,
  resolveWorkbenchLanding,
  takeWorkbenchFocusAlong,
  type WorkbenchFocusAttempt,
  type WorkbenchFocusPolicy,
  type WorkbenchFocusTarget,
} from "./workbench-focus-landing";
import { placeInLayout } from "./browser-page-place";

export interface WorkbenchFocusedPanelGroup {
  readonly ownerKey: string;
  readonly panelId: PanelId;
  readonly leafId: string;
}

export interface WorkbenchWindowPresentationState {
  /**
   * Counts what people and Agents do to the window. A page that renames its own tab changes the
   * window without counting, so what an Agent just read of the window stays current.
   */
  readonly presentationRevision: number;
  readonly windowState: WorkbenchWindowState;
  readonly ephemeralPanels: WorkbenchEphemeralPanelState;
  readonly focusedPanelGroup: WorkbenchFocusedPanelGroup | null;
}

export interface WorkbenchWindowPersistenceSnapshot {
  readonly presentationRevision: number;
  readonly layout: WorkbenchLayoutSnapshot;
}

export interface WorkbenchWindowPersistenceReceipt extends WorkbenchWindowPersistenceSnapshot {
  readonly sessionId: string;
  readonly layoutRevision: number;
}

type CommitSnapshot = (
  snapshot: WorkbenchWindowPersistenceSnapshot,
) => Promise<WorkbenchWindowPersistenceReceipt>;

const presentationStateAtom = scopedAtom<WorkbenchWindowPresentationState | null>(appScope, null, {
  debugLabel: "workbench-window-presentation",
});

export const workbenchWindowStateAtom = scopedDerivedAtom(
  appScope,
  (get) => get(presentationStateAtom)?.windowState ?? null,
  { debugLabel: "workbench-window-state" },
);
export const workbenchEphemeralPanelsAtom = scopedDerivedAtom(
  appScope,
  (get) => get(presentationStateAtom)?.ephemeralPanels ?? null,
  { debugLabel: "workbench-ephemeral-panels" },
);

export class WorkbenchPresentationConflict extends Error {
  constructor(
    readonly expectedRevision: number,
    readonly actualRevision: number,
  ) {
    super(`Workbench presentation changed from revision ${expectedRevision} to ${actualRevision}`);
    this.name = "WorkbenchPresentationConflict";
  }
}

// The cache holds one callable Interface per concrete App atom, never a second Scene store.
const owners = new WeakMap<object, ReturnType<typeof createWorkbenchWindowOwner>>();

export function getWorkbenchWindowOwner(
  scope: ScopeHandle,
  initialSnapshot?: WorkbenchLayoutSnapshot,
): WorkbenchWindowOwner {
  const key = scope.resolve(presentationStateAtom);
  const existing = owners.get(key);
  if (existing) {
    if (initialSnapshot) existing.prepareInitialSnapshot(initialSnapshot);
    return existing;
  }
  const owner = createWorkbenchWindowOwner(scope, initialSnapshot);
  owners.set(key, owner);
  return owner;
}

function createWorkbenchWindowOwner(scope: ScopeHandle, initialSnapshot?: WorkbenchLayoutSnapshot) {
  let preparedInitialSnapshot = initialSnapshot ?? null;
  let initialState: WorkbenchWindowPresentationState = {
    presentationRevision: 0,
    windowState: createWorkbenchWindowState(
      initialSnapshot ?? createDefaultWorkbenchLayoutSnapshot(),
    ),
    ephemeralPanels: createWorkbenchEphemeralPanelState(),
    focusedPanelGroup: null,
  };
  let commitSnapshot: CommitSnapshot | null = null;
  let sessionOpened: ((sessionId: string) => void) | null = null;
  // Counts every move to a different place; re-rendering the same place does not count.
  let placeRevision = 0;
  const resolvedDatabaseViews = new Map<
    string,
    { readonly token: object; readonly identity: string; readonly read: () => string }
  >();
  const read = () => scope.get(presentationStateAtom) ?? initialState;
  const focusLanding = createWorkbenchFocusLanding(() => read().windowState.location);
  let settingsFocus: WorkbenchFocusTarget | null = null;
  const readCurrentFocus = () =>
    typeof document === "undefined" ? null : readWorkbenchHistoryFocus(read().windowState.location);
  const landOnScene = (policy: WorkbenchFocusPolicy, attempt?: WorkbenchFocusAttempt) => {
    const current = read();
    const { location, scenesByOwnerKey } = current.windowState;
    const inboxOwner =
      location.kind === "project"
        ? location
        : location.kind === "inbox"
          ? { kind: "inbox" as const }
          : null;
    const inbox = inboxOwner ? scenesByOwnerKey[makeWorkbenchSceneKey(inboxOwner)] : undefined;
    const layout = inbox
      ? projectWorkbenchScenePreviews(
          inbox,
          current.ephemeralPanels.previewSurfacesByPanel,
          current.ephemeralPanels.tabOrderByPanelGroup,
        ).scene.panels.right.layout
      : null;
    const activeLeaf = layout
      ? (findWorkbenchPanelLeaf(layout, layout.maximizedLeafId) ??
        getWorkbenchPanelActiveLeaf(layout))
      : null;
    const inboxHomeActive =
      inboxOwner !== null &&
      (!activeLeaf ||
        (inbox?.primary?.kind === "inbox" && activeLeaf.activeTabId === inbox.primary.id));
    focusLanding.request(resolveWorkbenchLanding(policy, location, inboxHomeActive), attempt);
  };
  /**
   * Carries out what the reader does to the tabs of a Scene. The tab they are in may be in another
   * group afterwards, and what they were typing in behind another tab, or gone. The keyboard then
   * goes along with their tab, or to the one that shows instead, unless what `change` opened takes
   * it. `onCovered` is told which tab now shows where they were typing.
   */
  const keepKeyboardInSight = async <Result>(
    sceneOwner: WorkbenchSceneOwner,
    change: () => Promise<Result>,
    onCovered?: (tabId: string) => void,
  ): Promise<Result> => {
    if (typeof document === "undefined") return change();
    // A palette or menu only borrows the keyboard, so this is about the surface behind it.
    const origin = readWorkbenchFocusTrail().at(-1) ?? readLastWorkbenchFocus();
    const from = origin && describeWorkbenchTabFocus(origin);
    if (!origin || from?.ownerKey !== makeWorkbenchSceneKey(sceneOwner)) return change();
    const readGroups = () =>
      (readWorkbenchAgentContext(read(), sceneOwner)?.groups ?? [])
        .filter((group) => group.visible)
        .map((group) => ({ ...group, isHere: `${group.panelId}:${group.groupId}` === from.row }));
    const findElsewhere = () =>
      readGroups().find((group) => group.selectedTabId === from.tabId && !group.isHere);
    const isContent = placeInLayout(origin).closest("[role='tabpanel']") !== null;
    const focus = beginWorkbenchFocus();
    const { location } = read().windowState;
    takeWorkbenchFocusAlong(() => findElsewhere() !== undefined);
    const result = await change();
    if (read().windowState.location !== location) return result;
    const shown = findElsewhere() ?? readGroups().find((group) => group.isHere);
    const tabId = shown?.selectedTabId;
    if (!shown || !tabId) return result;
    if (shown.isHere && (isContent ? tabId === from.tabId : shown.tabIds.includes(from.tabId)))
      return result;
    focusLanding.request(
      panelTabFocusTarget(from.ownerKey, shown.panelId, shown.groupId, tabId),
      focus,
      { standIn: true },
    );
    if (isContent && shown.isHere) onCovered?.(tabId);
    return result;
  };
  /** The place the window has just left remembers what had focus there. */
  const rememberFocus = (
    previous: WorkbenchWindowState,
    next: WorkbenchWindowState,
  ): WorkbenchWindowState => {
    const focus = previous.history === next.history ? null : readCurrentFocus();
    if (!focus) return next;
    const wentBack = next.history.forwardStack.length > previous.history.forwardStack.length;
    const stack = wentBack ? next.history.forwardStack : next.history.backStack;
    const index = wentBack ? 0 : stack.length - 1;
    const left = stack[index];
    if (left?.location !== previous.location || left.scenesByOwnerKey !== previous.scenesByOwnerKey)
      return next;
    return {
      ...next,
      history: {
        ...next.history,
        [wentBack ? "forwardStack" : "backStack"]: stack.with(index, { ...left, focus }),
      },
    };
  };
  let browserPages: readonly BrowserSidebarTabSnapshot[] = [];
  const withBrowserPages = (
    state: WorkbenchWindowPresentationState,
  ): WorkbenchWindowPresentationState => {
    const windowState = followBrowserPages(state.windowState, browserPages);
    return windowState === state.windowState ? state : { ...state, windowState };
  };
  const initialize = () => {
    if (typeof document !== "undefined") beginWorkbenchFocus();
    scope.set(presentationStateAtom, (current) => current ?? initialState);
  };
  const transition = (
    update: (current: WorkbenchWindowPresentationState) => WorkbenchWindowPresentationState,
    expectedPresentationRevision?: number,
  ) => {
    const previousLocation = read().windowState.location;
    scope.set(presentationStateAtom, (stored) => {
      const current = stored ?? initialState;
      if (
        expectedPresentationRevision !== undefined &&
        current.presentationRevision !== expectedPresentationRevision
      ) {
        throw new WorkbenchPresentationConflict(
          expectedPresentationRevision,
          current.presentationRevision,
        );
      }
      const next = update(current);
      if (next === current) return current;
      // Back brings older Scenes, and a new tab can show a page that is already open.
      return withBrowserPages({
        ...next,
        windowState: rememberFocus(current.windowState, next.windowState),
        presentationRevision: current.presentationRevision + 1,
      });
    });
    const next = read();
    if (!sameWorkbenchLocation(next.windowState.location, previousLocation)) {
      placeRevision += 1;
      focusLanding.cancel();
    }
    return next;
  };
  const updateWindow = (
    update: (state: WorkbenchWindowState) => WorkbenchWindowState,
    expectedPresentationRevision?: number,
    pendingChatReveal?: WorkbenchPendingSurfaceReveal | null,
  ) =>
    transition((current) => {
      const windowState = update(current.windowState);
      const previousReveal = current.ephemeralPanels.pendingSurfaceReveal;
      const nextReveal =
        pendingChatReveal ??
        (pendingChatReveal === null && previousReveal?.target.kind === "chat-search"
          ? null
          : previousReveal);
      if (windowState === current.windowState && previousReveal === nextReveal) return current;
      return {
        ...current,
        windowState,
        ephemeralPanels:
          previousReveal === nextReveal
            ? current.ephemeralPanels
            : { ...current.ephemeralPanels, pendingSurfaceReveal: nextReveal },
        focusedPanelGroup: areWorkbenchLocationsEqual(
          current.windowState.location,
          windowState.location,
        )
          ? current.focusedPanelGroup
          : null,
      };
    }, expectedPresentationRevision);
  // Only foreground user navigation publishes usage; restoration and background Scene updates do not.
  const navigateWindow = (
    update: (state: WorkbenchWindowState) => WorkbenchWindowState,
    pendingChatReveal?: WorkbenchPendingSurfaceReveal | null,
  ) => {
    const foregroundSession = (location: WorkbenchLocation): string | null => {
      if (location.kind === "session") return location.sessionId;
      if (location.kind === "automations" && location.returnTo.kind === "session") {
        const { runSessionId } = resolveAutomationsRouteState(location.path);
        return runSessionId === location.returnTo.sessionId ? runSessionId : null;
      }
      return null;
    };
    const previous = foregroundSession(read().windowState.location);
    const next = updateWindow(update, undefined, pendingChatReveal);
    const sessionId = foregroundSession(next.windowState.location);
    if (sessionId !== null && sessionId !== previous) sessionOpened?.(sessionId);
    return next;
  };
  const travelHistory = (direction: "back" | "forward") => {
    const { history } = read().windowState;
    const entry = direction === "back" ? history.backStack.at(-1) : history.forwardStack[0];
    if (!entry) return read();
    const attempt = typeof document === "undefined" ? undefined : beginWorkbenchFocus();
    const next = navigateWindow(
      direction === "back" ? navigateBackInWorkbenchWindow : navigateForwardInWorkbenchWindow,
    );
    focusLanding.request(
      resolveWorkbenchLanding("restore", next.windowState.location, false, entry.focus ?? null),
      attempt,
    );
    return next;
  };
  const setFocusedPanelGroup = (focus: WorkbenchFocusedPanelGroup | null) =>
    transition((current) => {
      const previous = current.focusedPanelGroup;
      if (
        previous === focus ||
        (previous?.ownerKey === focus?.ownerKey &&
          previous?.panelId === focus?.panelId &&
          previous?.leafId === focus?.leafId)
      )
        return current;
      return { ...current, focusedPanelGroup: focus };
    });
  const snapshotForPersistence = () => snapshotWorkbenchWindowState(read().windowState);
  const capturePersistenceSnapshot = (): WorkbenchWindowPersistenceSnapshot => {
    const current = read();
    return {
      presentationRevision: current.presentationRevision,
      layout: snapshotWorkbenchWindowState(current.windowState),
    };
  };

  return {
    // Read-only consumers can obtain this Interface before the Window bootstrap owner mounts.
    prepareInitialSnapshot: (snapshot: WorkbenchLayoutSnapshot) => {
      if (preparedInitialSnapshot || scope.get(presentationStateAtom)) return;
      preparedInitialSnapshot = snapshot;
      initialState = { ...initialState, windowState: createWorkbenchWindowState(snapshot) };
    },
    read,
    initialize,
    focusLanding,
    landOnScene,
    keepKeyboardInSight,
    /**
     * Holds the reader's place for something they asked for that arrives later, such as a chat
     * that is still starting. The hold lapses once the window shows another place, even if the
     * reader comes back, so a late arrival never moves someone who has moved on.
     */
    holdPlace: (): (() => boolean) => {
      const held = placeRevision;
      return () => placeRevision === held;
    },
    registerResolvedDatabaseView: (
      sceneOwner: WorkbenchSceneOwner,
      surface: WorkbenchDatabaseViewReference,
      databaseViewId: string,
    ) => {
      const key = JSON.stringify([makeWorkbenchSceneKey(sceneOwner), surface.id]);
      const identity = databaseViewPresentationIdentity(surface);
      const previous = resolvedDatabaseViews.get(key);
      const token = {};
      resolvedDatabaseViews.set(key, { token, identity, read: () => databaseViewId });
      if (previous?.identity !== identity || previous.read() !== databaseViewId)
        transition((current) => ({ ...current }));
      return () => {
        if (resolvedDatabaseViews.get(key)?.token !== token) return;
        resolvedDatabaseViews.delete(key);
        transition((current) => ({ ...current }));
      };
    },
    resolveDatabaseView: (
      sceneOwner: WorkbenchSceneOwner,
      surface: WorkbenchDatabaseViewReference,
    ): string | null => {
      const registration = resolvedDatabaseViews.get(
        JSON.stringify([makeWorkbenchSceneKey(sceneOwner), surface.id]),
      );
      if (!registration || registration.identity !== databaseViewPresentationIdentity(surface))
        return null;
      return registration.read();
    },
    subscribe: (listener: () => void) => scope.sub(presentationStateAtom, listener),
    /**
     * Keeps every Browser tab of the window reading as its page does, shown or not. This is the
     * one writer of a tab's name, address, icon and device toolbar.
     */
    followBrowserPages: (pages: readonly BrowserSidebarTabSnapshot[]): void => {
      browserPages = pages;
      scope.set(presentationStateAtom, (stored) => {
        const current = stored ?? initialState;
        const next = withBrowserPages(current);
        return next === current ? stored : next;
      });
    },
    snapshotForPersistence,
    capturePersistenceSnapshot,
    setFocusedPanelGroup,
    // Existing keyboard routing keeps its ref-shaped API, with no independently writable ref.
    focusedPanelGroupRef: {
      get current() {
        return read().focusedPanelGroup;
      },
      set current(value: WorkbenchFocusedPanelGroup | null) {
        setFocusedPanelGroup(value);
      },
    },
    dispatchEphemeral: (
      action: WorkbenchEphemeralPanelAction,
      expectedPresentationRevision?: number,
    ) =>
      transition((current) => {
        const ephemeralPanels = reduceWorkbenchEphemeralPanelState(current.ephemeralPanels, action);
        return ephemeralPanels === current.ephemeralPanels
          ? current
          : { ...current, ephemeralPanels };
      }, expectedPresentationRevision),
    navigate: (location: WorkbenchLocation, options?: { readonly record?: boolean }) =>
      (options?.record === false ? updateWindow : navigateWindow)((state) =>
        navigateWorkbenchWindow(state, location, options),
      ),
    navigateBack: () => travelHistory("back"),
    navigateForward: () => travelHistory("forward"),
    selectSession: (session: WorkbenchSessionCatalogEntry, reveal?: ChatSearchReveal) =>
      navigateWindow(
        (state) => selectWorkbenchSession(state, session),
        reveal
          ? makeWorkbenchSurfaceReveal(
              { kind: "session", sessionId: session.id },
              session.id,
              reveal,
              createSecureRuntimeId("chat-search"),
            )
          : null,
      ),
    presentAutomationSession: (input: Parameters<typeof presentWorkbenchAutomationSession>[1]) =>
      navigateWindow((state) => presentWorkbenchAutomationSession(state, input)),
    selectProject: (projectId: string | null) =>
      updateWindow((state) => selectWorkbenchProject(state, projectId)),
    selectLibrary: () => updateWindow(selectWorkbenchLibrary),
    selectInbox: () => updateWindow(selectWorkbenchInbox),
    selectHome: () => navigateWindow(selectWorkbenchHome),
    setHomeScope: (homeScope: HomeScope) =>
      updateWindow((state) => {
        if (sameHomeScope(state.homeScope, homeScope)) return state;
        return {
          ...state,
          homeScope,
          lastHomeScope: homeScopeShowsAll(homeScope) ? state.lastHomeScope : homeScope,
        };
      }),
    openRoute: (route: Parameters<typeof openWorkbenchRoute>[1]) => {
      if (route.kind === "settings" && read().windowState.location.kind !== "settings")
        settingsFocus = readCurrentFocus();
      return updateWindow((state) => openWorkbenchRoute(state, route));
    },
    closeRoute: () => {
      const closingSettings = read().windowState.location.kind === "settings";
      const attempt =
        closingSettings && typeof document !== "undefined" ? beginWorkbenchFocus() : undefined;
      const next = navigateWindow(closeWorkbenchRoute);
      if (closingSettings) {
        if (settingsFocus) focusLanding.request(settingsFocus, attempt);
        else landOnScene("composer", attempt);
        settingsFocus = null;
      }
      return next;
    },
    setDatabaseSearch: (projectId: string, value: string) =>
      updateWindow((state) => setWorkbenchDatabaseSearch(state, projectId, value)),
    setScene: (
      owner: WorkbenchSceneOwner,
      update:
        | WorkbenchSceneSnapshot
        | ((previous: WorkbenchSceneSnapshot | undefined) => WorkbenchSceneSnapshot),
      options?: {
        readonly recordHistory?: boolean;
        readonly expectedPresentationRevision?: number;
      },
    ) =>
      updateWindow(
        (state) => updateWorkbenchScene(state, owner, update, options),
        options?.expectedPresentationRevision,
      ),
    updateScenePresentation: (
      sceneOwner: WorkbenchSceneOwner,
      update: (
        scene: WorkbenchSceneSnapshot,
        ephemeralPanels: WorkbenchEphemeralPanelState,
      ) => {
        readonly scene: WorkbenchSceneSnapshot;
        readonly ephemeralPanels: WorkbenchEphemeralPanelState;
      },
      expectedPresentationRevision: number,
      options: {
        readonly initialScene?: WorkbenchSceneSnapshot;
        readonly location?: WorkbenchSceneLocation;
      } = {},
    ) =>
      transition((current) => {
        const scene =
          current.windowState.scenesByOwnerKey[makeWorkbenchSceneKey(sceneOwner)] ??
          options.initialScene;
        if (!scene) throw new Error("Workbench Scene is unavailable");
        const next = update(scene, current.ephemeralPanels);
        const windowState = options.location
          ? updateWorkbenchSceneAndNavigate(
              current.windowState,
              sceneOwner,
              () => next.scene,
              options.location,
            )
          : updateWorkbenchScene(current.windowState, sceneOwner, next.scene);
        if (windowState === current.windowState && next.ephemeralPanels === current.ephemeralPanels)
          return current;
        return {
          ...current,
          windowState,
          ephemeralPanels: next.ephemeralPanels,
          focusedPanelGroup:
            options.location &&
            !areWorkbenchLocationsEqual(current.windowState.location, options.location)
              ? null
              : current.focusedPanelGroup,
        };
      }, expectedPresentationRevision),
    setSceneAndNavigate: (
      owner: WorkbenchSceneOwner,
      update: (previous: WorkbenchSceneSnapshot | undefined) => WorkbenchSceneSnapshot,
      location: WorkbenchSceneLocation,
      options?: { readonly record?: boolean },
    ) =>
      navigateWindow((state) =>
        updateWorkbenchSceneAndNavigate(state, owner, update, location, options),
      ),
    /**
     * Starts a fork with its source chat's side panel as this window shows it. A fork that already
     * has tabs of its own here keeps them.
     */
    inheritForkedScene: (input: {
      readonly sourceSessionId: string;
      readonly targetSessionId: string;
      readonly relocation: WorkspaceRelocation | null;
    }) => {
      const target = { kind: "session", sessionId: input.targetSessionId } as const;
      updateWindow((state) => {
        const scene = inheritForkedWorkbenchScene(
          state.scenesByOwnerKey[
            makeWorkbenchSceneKey({ kind: "session", sessionId: input.sourceSessionId })
          ],
          state.scenesByOwnerKey[makeWorkbenchSceneKey(target)],
          { targetSessionId: input.targetSessionId, relocation: input.relocation },
        );
        return scene ? updateWorkbenchScene(state, target, scene, { recordHistory: false }) : state;
      });
    },
    removeScene: (owner: WorkbenchSceneOwner) =>
      updateWindow((state) => removeWorkbenchScene(state, owner)),
    reconcileMissingSession: (sessionId: string) =>
      updateWindow((state) => reconcileMissingWorkbenchSession(state, sessionId)),
    reconcileSessionProject: (sessionId: string, projectId: string) =>
      updateWindow((state) => reconcileWorkbenchSessionProject(state, sessionId, projectId)),
    replaceFromSnapshot: (snapshot: WorkbenchLayoutSnapshot) =>
      updateWindow((state) => replaceWorkbenchWindowSnapshot(state, snapshot)),
    registerSessionOpened: (record: (sessionId: string) => void) => {
      if (sessionOpened && sessionOpened !== record)
        throw new Error("Session usage already has a writer");
      sessionOpened = record;
      return () => {
        if (sessionOpened === record) sessionOpened = null;
      };
    },
    registerPersistenceCommit: (commit: CommitSnapshot) => {
      if (commitSnapshot && commitSnapshot !== commit)
        throw new Error("Workbench persistence already has a writer");
      commitSnapshot = commit;
      return () => {
        if (commitSnapshot === commit) commitSnapshot = null;
      };
    },
    commitCurrent: (): Promise<WorkbenchWindowPersistenceReceipt> => {
      if (!commitSnapshot) return Promise.reject(new Error("Workbench persistence is unavailable"));
      return commitSnapshot(capturePersistenceSnapshot());
    },
  };
}

export type WorkbenchWindowOwner = Omit<
  ReturnType<typeof createWorkbenchWindowOwner>,
  "prepareInitialSnapshot"
>;
