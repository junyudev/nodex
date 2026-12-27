import type { PluginAppBinding } from "./agent-plugins/app-entrypoints";
import { ALL_HOME_SCOPE, type HomeScope } from "./home-scope";
import type { WorkbenchSessionViewSnapshot } from "./workbench-session-view";
import type {
  WorkbenchSceneKey,
  WorkbenchSceneSnapshot,
  WorkbenchSceneSnapshotV3,
  WorkbenchSceneSnapshotV4,
} from "./workbench-scene";
import type { LibraryPlacedResourceTarget, LibraryRouteTarget } from "./library-module";
import { WORKBENCH_SIDEBAR_WIDTH_DEFAULT_PX } from "./workbench-window-chrome";

export type WorkbenchLayoutView = "board" | "list" | "toggle-list" | "calendar";
export type WorkbenchLayoutStageId = "db" | "pages" | "threads" | "files";
export type WorkbenchLayoutStageNavDirection = "left" | "right";

export interface WorkbenchRecentPageSession {
  id: string;
  projectId: string | null;
  pageId: string;
  titleSnapshot: string;
  lastOpenedAt: string;
}

export interface WorkbenchLayoutPageStageState {
  open: boolean;
  projectId: string;
  pageId: string | null;
}

export interface WorkbenchLayoutThreadsStageTab {
  id: string;
  title: string;
  preview: string;
}

export interface WorkbenchLayoutFilesStageTab {
  id: "diff";
  title: string;
}

export interface WorkbenchLayoutSidebarSnapshot {
  collapsed: boolean;
  width: number;
  collapsibleSections: Record<string, unknown>;
}

export interface WorkbenchLayoutDockSnapshot {
  width: number;
  tree: unknown;
}

export interface WorkbenchLayoutSnapshotV3 {
  version: 3;
  dbProjectId: string | null;
  activeProjectSessionId: string | null;
  threadsProjectId: string | null;
  viewsByProject: Record<string, WorkbenchLayoutView>;
  searchByProject: Record<string, string>;
  dbViewPrefsByProject: Record<string, unknown>;
  projectOrder: string[];
  focusedStage: WorkbenchLayoutStageId;
  stageNavDirection: WorkbenchLayoutStageNavDirection;
  sidebar: WorkbenchLayoutSidebarSnapshot;
  dock: WorkbenchLayoutDockSnapshot;
  sidebarStageExpandedByProject: Record<string, Record<string, boolean>>;
  sidebarSectionExpandedByProject: Record<string, Record<string, boolean>>;
  sidebarSectionShowAllByProject: Record<string, Record<string, boolean>>;
  activePagesTabId: string;
  activeRecentSessionId: string | null;
  recentPageSessions: WorkbenchRecentPageSession[];
  pageStage: WorkbenchLayoutPageStageState;
  threadsTabs: WorkbenchLayoutThreadsStageTab[];
  activeThreadsTabId: string;
  filesTabs: WorkbenchLayoutFilesStageTab[];
  activeFilesTabId: string;
  stagePanelWidths: Record<string, number>;
  slidingWindowPaneCount: number;
  sessionViewsBySessionId: Record<string, WorkbenchSessionViewSnapshot>;
}

export type WorkbenchSessionLocationV4 =
  | {
      readonly kind: "session";
      readonly activeProjectId: string | null;
      readonly sessionId: string;
    }
  | {
      readonly kind: "empty";
      readonly activeProjectId: string | null;
    };

export type WorkbenchLibraryLocationTarget =
  | { readonly kind: "home" }
  | Extract<LibraryRouteTarget, { readonly kind: "page" }>
  | (Extract<LibraryRouteTarget, { readonly kind: "database" | "canvas" | "view" }> & {
      readonly projectId?: string;
    });

export type WorkbenchLocationV4 =
  | WorkbenchSessionLocationV4
  | {
      readonly kind: "library";
      readonly target: WorkbenchLibraryLocationTarget;
      readonly returnTo: WorkbenchSessionLocationV4;
    }
  | {
      readonly kind: "settings";
      readonly path: string;
      readonly returnTo: WorkbenchSessionLocationV4;
    }
  | {
      readonly kind: "automations";
      readonly path: string;
      readonly returnTo: WorkbenchSessionLocationV4;
    }
  | {
      readonly kind: "pending-worktree";
      readonly clientThreadId: string;
      readonly returnTo: WorkbenchSessionLocationV4;
    };

export interface WorkbenchLayoutSnapshotV4 {
  readonly version: 4;
  readonly location: Exclude<WorkbenchLocationV4, { readonly kind: "pending-worktree" }>;
  readonly databaseSearchByProject: Record<string, string>;
  readonly sessionViewsBySessionId: Record<string, WorkbenchSessionViewSnapshot>;
}

export type WorkbenchSceneLocationV5 =
  | {
      readonly kind: "project";
      readonly projectId: string;
    }
  | {
      readonly kind: "session";
      readonly sessionId: string;
      readonly projectContextId: string | null;
    }
  | {
      readonly kind: "empty";
    };

export type WorkbenchLocationV5 =
  | WorkbenchSceneLocationV5
  | {
      readonly kind: "library";
      readonly target: WorkbenchLibraryLocationTarget;
      readonly returnTo: WorkbenchSceneLocationV5;
    }
  | {
      readonly kind: "settings";
      readonly path: string;
      readonly returnTo: WorkbenchSceneLocationV5;
    }
  | {
      readonly kind: "automations";
      readonly path: string;
      readonly returnTo: WorkbenchSceneLocationV5;
    }
  | {
      readonly kind: "pending-worktree";
      readonly clientThreadId: string;
      readonly returnTo: WorkbenchSceneLocationV5;
    };

export interface WorkbenchLayoutSnapshotV5 {
  readonly version: 5;
  readonly location: Exclude<WorkbenchLocationV5, { readonly kind: "pending-worktree" }>;
  readonly databaseSearchByProject: Record<string, string>;
  readonly scenesByOwnerKey: Record<WorkbenchSceneKey, WorkbenchSceneSnapshotV3>;
}

export type WorkbenchSceneLocationV6 =
  | WorkbenchSceneLocationV5
  | {
      readonly kind: "resource";
      readonly root: LibraryPlacedResourceTarget;
    };

export type WorkbenchLocationV6 =
  | WorkbenchSceneLocationV6
  | {
      readonly kind: "settings";
      readonly path: string;
      readonly returnTo: WorkbenchSceneLocationV6;
    }
  | {
      readonly kind: "automations";
      readonly path: string;
      readonly returnTo: WorkbenchSceneLocationV6;
    }
  | {
      readonly kind: "pending-worktree";
      readonly clientThreadId: string;
      readonly returnTo: WorkbenchSceneLocationV6;
    };

export interface WorkbenchLayoutSnapshotV6 {
  readonly version: 6;
  readonly location: Exclude<WorkbenchLocationV6, { readonly kind: "pending-worktree" }>;
  readonly databaseSearchByProject: Record<string, string>;
  readonly scenesByOwnerKey: Record<WorkbenchSceneKey, WorkbenchSceneSnapshotV4>;
}

export type WorkbenchSceneLocationV7 = WorkbenchSceneLocationV5 | { readonly kind: "pages" };

export type WorkbenchLocationV7 =
  | WorkbenchSceneLocationV7
  | {
      readonly kind: "settings";
      readonly path: string;
      readonly returnTo: WorkbenchSceneLocationV7;
    }
  | {
      readonly kind: "automations";
      readonly path: string;
      readonly returnTo: WorkbenchSceneLocationV7;
    }
  | {
      readonly kind: "inbox";
      readonly returnTo: WorkbenchSceneLocationV7;
    }
  | {
      readonly kind: "pending-worktree";
      readonly clientThreadId: string;
      readonly expectedHostId?: string;
      readonly returnTo: WorkbenchSceneLocationV7;
    };

export interface WorkbenchLayoutSnapshotV7 {
  readonly version: 7;
  readonly location: Exclude<WorkbenchLocationV7, { readonly kind: "pending-worktree" }>;
  readonly databaseSearchByProject: Record<string, string>;
  readonly scenesByOwnerKey: Record<WorkbenchSceneKey, WorkbenchSceneSnapshot>;
}

export type WorkbenchStableLocationV8 = Exclude<
  WorkbenchLocationV7,
  { readonly kind: "settings" | "pending-worktree" }
>;

export type WorkbenchHomeLocationV8 = Exclude<
  WorkbenchStableLocationV8,
  { readonly kind: "pages" | "automations" }
>;

export type WorkbenchLocationV8 =
  | WorkbenchStableLocationV8
  | {
      readonly kind: "settings";
      readonly path: string;
      readonly returnTo: WorkbenchStableLocationV8;
    }
  | Extract<WorkbenchLocationV7, { readonly kind: "pending-worktree" }>;

export interface WorkbenchLayoutSnapshotV8 {
  readonly version: 8;
  readonly location: Exclude<WorkbenchLocationV8, { readonly kind: "pending-worktree" }>;
  readonly homeLocation: WorkbenchHomeLocationV8;
  readonly databaseSearchByProject: Record<string, string>;
  readonly scenesByOwnerKey: Record<WorkbenchSceneKey, WorkbenchSceneSnapshot>;
}

/**
 * Where a window shows a Scene: a Project, a Session, Space's Library Scene, the Library Inbox's
 * Scene, the Calendar's, Customize, or nothing yet.
 */
export type WorkbenchSceneLocation =
  | WorkbenchSceneLocationV5
  | { readonly kind: "library" }
  | { readonly kind: "inbox" }
  | { readonly kind: "calendar" }
  | { readonly kind: "customize"; readonly path: string; readonly projectId: string | null };

/** A location Back, Home, and cold reopen can return to. */
export type WorkbenchStableLocation =
  | WorkbenchSceneLocation
  | {
      readonly kind: "plugin_app";
      readonly binding: Extract<PluginAppBinding, { kind: "global" }>;
      readonly title: string;
      readonly returnTo: WorkbenchSceneLocation;
    }
  | {
      readonly kind: "automations";
      readonly path: string;
      readonly returnTo: WorkbenchSceneLocation;
    }
  | {
      /** What agents did across this machine, and the cards made from it. */
      readonly kind: "insights";
      readonly path: string;
      readonly returnTo: WorkbenchSceneLocation;
    }
  | {
      /** Every chat the reader settled, newest first, to browse and search. */
      readonly kind: "settled";
      readonly path: string;
      readonly returnTo: WorkbenchSceneLocation;
    };

export type WorkbenchLocation =
  | WorkbenchStableLocation
  | {
      readonly kind: "settings";
      readonly path: string;
      readonly returnTo: WorkbenchStableLocation;
    }
  | {
      readonly kind: "pending-worktree";
      readonly clientThreadId: string;
      readonly expectedHostId?: string;
      readonly returnTo: WorkbenchSceneLocation;
    };

/**
 * Home remembers its own routes; Space, Calendar, Automations, Customize and Insights restore their own
 * state, and Settled is a page over Home that closes back to it.
 */
export type WorkbenchHomeLocation = Exclude<
  WorkbenchStableLocation,
  {
    readonly kind:
      | "library"
      | "calendar"
      | "automations"
      | "customize"
      | "insights"
      | "settled"
      | "plugin_app";
  }
>;

/** Rail destinations. Insights shares Home's sidebar; the others own a contextual sidebar. */
export const WORKBENCH_PRIMARY_DESTINATIONS = [
  "home",
  "space",
  "calendar",
  "automations",
  "customize",
  "insights",
] as const;

export type WorkbenchPrimaryDestination = (typeof WORKBENCH_PRIMARY_DESTINATIONS)[number];

export function isWorkbenchPrimaryDestination(
  value: string | null | undefined,
): value is WorkbenchPrimaryDestination {
  return value != null && (WORKBENCH_PRIMARY_DESTINATIONS as readonly string[]).includes(value);
}

export interface WorkbenchLayoutSnapshot {
  readonly version: 13;
  readonly location: Exclude<WorkbenchLocation, { readonly kind: "pending-worktree" }>;
  readonly homeLocation: WorkbenchHomeLocation;
  /** Which places this window's Home shows. */
  readonly homeScope: HomeScope;
  /** The last scope that narrowed Home, which `⌥⌘0` can restore. */
  readonly lastHomeScope: HomeScope | null;
  readonly databaseSearchByProject: Record<string, string>;
  readonly scenesByOwnerKey: Record<WorkbenchSceneKey, WorkbenchSceneSnapshot>;
}

function createDefaultDockTree(): WorkbenchLayoutSnapshotV3["dock"]["tree"] {
  return {
    type: "leaf",
    id: globalThis.crypto?.randomUUID?.() ?? "default-dock",
    tabs: [
      { id: "pagestage", kind: "pagestage", title: "Page" },
      { id: "history", kind: "history", title: "History" },
    ],
    activeTabId: "pagestage",
  };
}

export function createDefaultWorkbenchLayoutSnapshotV3(): WorkbenchLayoutSnapshotV3 {
  return {
    version: 3,
    dbProjectId: null,
    activeProjectSessionId: null,
    threadsProjectId: null,
    viewsByProject: {},
    searchByProject: {},
    dbViewPrefsByProject: {},
    projectOrder: [],
    focusedStage: "db",
    stageNavDirection: "right",
    sidebar: {
      collapsed: false,
      width: WORKBENCH_SIDEBAR_WIDTH_DEFAULT_PX,
      collapsibleSections: {},
    },
    dock: {
      width: 560,
      tree: createDefaultDockTree(),
    },
    sidebarStageExpandedByProject: {},
    sidebarSectionExpandedByProject: {},
    sidebarSectionShowAllByProject: {},
    activePagesTabId: "",
    activeRecentSessionId: null,
    recentPageSessions: [],
    pageStage: {
      open: false,
      projectId: "",
      pageId: null,
    },
    threadsTabs: [],
    activeThreadsTabId: "thread:new",
    filesTabs: [{ id: "diff", title: "Diffs" }],
    activeFilesTabId: "diff",
    stagePanelWidths: {},
    slidingWindowPaneCount: 2,
    sessionViewsBySessionId: {},
  };
}

export function createDefaultWorkbenchLayoutSnapshotV4(): WorkbenchLayoutSnapshotV4 {
  return {
    version: 4,
    location: {
      kind: "empty",
      activeProjectId: null,
    },
    databaseSearchByProject: {},
    sessionViewsBySessionId: {},
  };
}

export function createDefaultWorkbenchLayoutSnapshotV6(): WorkbenchLayoutSnapshotV6 {
  return {
    version: 6,
    location: { kind: "empty" },
    databaseSearchByProject: {},
    scenesByOwnerKey: {},
  };
}

export function createDefaultWorkbenchLayoutSnapshotV7(): WorkbenchLayoutSnapshotV7 {
  return {
    version: 7,
    location: { kind: "empty" },
    databaseSearchByProject: {},
    scenesByOwnerKey: {},
  };
}

export function createDefaultWorkbenchLayoutSnapshot(): WorkbenchLayoutSnapshot {
  return {
    version: 13,
    location: { kind: "empty" },
    homeLocation: { kind: "empty" },
    homeScope: ALL_HOME_SCOPE,
    lastHomeScope: null,
    databaseSearchByProject: {},
    scenesByOwnerKey: {},
  };
}

/** The rail and contextual sidebar follow the route; Settings retains its originating destination. */
export function getWorkbenchPrimaryDestination(
  location: WorkbenchLocation,
): WorkbenchPrimaryDestination {
  if (location.kind === "settings") return getWorkbenchPrimaryDestination(location.returnTo);
  if (location.kind === "library") return "space";
  if (location.kind === "calendar") return "calendar";
  if (location.kind === "customize") return "customize";
  if (location.kind === "insights") return "insights";
  return location.kind === "automations" ? "automations" : "home";
}

/** Resolves the stable Home route, including the actual Settings origin. */
export function getWorkbenchHomeLocation(
  location: WorkbenchLocation,
): WorkbenchHomeLocation | null {
  if (location.kind === "settings") return getWorkbenchHomeLocation(location.returnTo);
  if (
    location.kind === "library" ||
    location.kind === "calendar" ||
    location.kind === "automations" ||
    location.kind === "customize" ||
    location.kind === "plugin_app" ||
    location.kind === "insights" ||
    location.kind === "settled" ||
    location.kind === "pending-worktree"
  ) {
    return null;
  }
  return location;
}

export function getWorkbenchHomeLocationV8(
  location: WorkbenchLocationV8,
): WorkbenchHomeLocationV8 | null {
  if (location.kind === "settings") return getWorkbenchHomeLocationV8(location.returnTo);
  if (
    location.kind === "pages" ||
    location.kind === "automations" ||
    location.kind === "pending-worktree"
  ) {
    return null;
  }
  return location;
}

export function getWorkbenchSceneReturnLocation(
  location: WorkbenchLocation,
): WorkbenchSceneLocation {
  if ("returnTo" in location) return getWorkbenchSceneReturnLocation(location.returnTo);
  return location;
}

export function getWorkbenchSceneReturnLocationV8(
  location: WorkbenchLocationV8,
): WorkbenchSceneLocationV7 {
  if ("returnTo" in location) return getWorkbenchSceneReturnLocationV8(location.returnTo);
  return location;
}

/** Resolves the active Agent Session from the canonical Window Session location projection. */
export function getWorkbenchActiveSessionId(
  layout: Pick<WorkbenchLayoutSnapshot, "location">,
): string | null {
  const stable = layout.location.kind === "settings" ? layout.location.returnTo : layout.location;
  if (stable.kind === "plugin_app") return null;
  const location = getWorkbenchSceneReturnLocation(layout.location);
  return location.kind === "session" ? location.sessionId : null;
}

/** Two locations name the same place, however and whenever each object was built. */
export function sameWorkbenchLocation(left: WorkbenchLocation, right: WorkbenchLocation): boolean {
  return samePlainValue(left, right);
}

function samePlainValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || !left || !right) return false;
  const definedKeys = (value: object) =>
    Object.keys(value).filter((key) => (value as Record<string, unknown>)[key] !== undefined);
  const leftKeys = definedKeys(left);
  if (leftKeys.length !== definedKeys(right).length) return false;
  return leftKeys.every((key) =>
    samePlainValue((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
  );
}

export function getRestorableWorkbenchLocation(
  location: WorkbenchLocation,
): WorkbenchLayoutSnapshot["location"] {
  if (location.kind !== "pending-worktree") return location;
  return location.returnTo;
}
