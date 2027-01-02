import type {
  WorkbenchCustomizeSurfaceConfig,
  WorkbenchInstructionSurfaceConfig,
  WorkbenchSystemPromptSurfaceConfig,
  WorkbenchInstructionFileSurfaceConfig,
  WorkbenchAgentInstructionsSurfaceConfig,
  WorkbenchPluginSurfaceConfig,
} from "./schemas/workbench-customize";
import type { GitHubThreadSurfaceConfig } from "./github-thread";
import type { AgentsMapScope } from "./agents-map";
import type { WorkbenchSkillSurfaceConfig } from "./schemas/workbench-skill";
import type {
  WorkbenchPageFileSurfaceConfig,
  WorkbenchSideChatSurfaceConfig,
} from "./workbench-scene";
import { workbenchFileResourceId } from "./workbench-resource-identity";
import {
  activateWorkbenchPanelLeaf,
  findWorkbenchPanelLeaf,
  findWorkbenchPanelLeafForTab,
  flattenWorkbenchPanelTabIds,
  insertWorkbenchPanelTabInBackground,
  insertWorkbenchPanelLeaf,
  listWorkbenchPanelLeaves,
  makeWorkbenchPanelLayout,
  mergeWorkbenchPanelLeaf,
  moveWorkbenchPanelTab,
  normalizeWorkbenchPanelLayout,
  pruneEmptyWorkbenchPanelLeaves,
  removeWorkbenchPanelTab,
  reorderWorkbenchPanelLeafTabs,
  setWorkbenchPanelBranchRatio,
  setWorkbenchPanelMaximizedLeaf,
  splitWorkbenchPanelLeaf,
  type WorkbenchPanelLayout,
  type WorkbenchPanelNode,
  type WorkbenchPanelSplitLeaf,
  type WorkbenchPanelSplitSide,
} from "./workbench-panel-layout";
import type { BrowserDeviceToolbar } from "./browser/browser-page-viewport";
import { createSecureRuntimeId } from "./secure-runtime-id";
import type { WorkbenchReviewConfig } from "./workbench-review";
import type { WorkbenchImageEditorSurfaceConfig } from "./workbench-image-editor";

export const WORKBENCH_SESSION_VIEW_VERSION = 5 as const;
export const WORKBENCH_SESSION_VIEW_MAX_TABS = 2_048;

export type WorkbenchPanelSide = "left" | "right";
export type {
  WorkbenchPanelLayout,
  WorkbenchPanelLayoutV2,
  WorkbenchPanelNode,
  WorkbenchPanelSplitBranch,
  WorkbenchPanelSplitLeaf,
  WorkbenchPanelSplitSide,
} from "./workbench-panel-layout";

export interface WorkbenchPanelSize {
  widthPx?: number;
  fullWidth?: boolean;
}

export interface WorkbenchPanelState {
  /** Physical content placement; absent follows the Profile preference. Session Scenes only. */
  side?: WorkbenchPanelSide;
  collapsed: boolean;
  layout: WorkbenchPanelLayout;
  size: WorkbenchPanelSize;
}

export type WorkbenchSessionViewTabKind =
  | "db_view"
  | "page_stage"
  | "page_file"
  | "customize"
  | "instruction"
  | "system_prompt"
  | "instruction_file"
  | "agent_instructions"
  | "plugin"
  | "skill"
  | "canvas_stage"
  | "terminal"
  | "browser"
  | "review"
  | "files"
  | "image_editor"
  | "side_chat"
  | "agents"
  | "github_thread";

export interface WorkbenchDbViewTabConfig {
  projectId: string;
  databaseViewId: string;
}

export interface WorkbenchPageStageTabConfig {
  projectId: string;
  pageId: string;
  titleSnapshot?: string;
}

export interface WorkbenchCanvasStageTabConfig {
  projectId: string;
  canvasBlockId: string;
  titleSnapshot?: string;
}

export interface WorkbenchTerminalTabConfig {
  terminalSessionId: string;
}

export interface WorkbenchBrowserTabConfig {
  browserTabId: string;
  browserStorageId?: string;
  url?: string;
  title?: string;
  faviconUrl?: string;
  deviceToolbar?: BrowserDeviceToolbar;
}

export type WorkbenchReviewTabConfig = WorkbenchReviewConfig;

export interface WorkbenchFilesTabConfig {
  projectId: string | null;
  hostId: string;
  workspaceRoot: string | null;
  cwd: string | null;
  path?: string;
}

export interface WorkbenchSessionViewTabConfigByKind {
  db_view: WorkbenchDbViewTabConfig;
  page_stage: WorkbenchPageStageTabConfig;
  page_file: WorkbenchPageFileSurfaceConfig;
  customize: WorkbenchCustomizeSurfaceConfig;
  instruction: WorkbenchInstructionSurfaceConfig;
  system_prompt: WorkbenchSystemPromptSurfaceConfig;
  instruction_file: WorkbenchInstructionFileSurfaceConfig;
  agent_instructions: WorkbenchAgentInstructionsSurfaceConfig;
  plugin: WorkbenchPluginSurfaceConfig;
  skill: WorkbenchSkillSurfaceConfig;
  canvas_stage: WorkbenchCanvasStageTabConfig;
  terminal: WorkbenchTerminalTabConfig;
  browser: WorkbenchBrowserTabConfig;
  review: WorkbenchReviewTabConfig;
  files: WorkbenchFilesTabConfig;
  image_editor: WorkbenchImageEditorSurfaceConfig;
  side_chat: WorkbenchSideChatSurfaceConfig;
  agents: AgentsMapScope;
  readonly github_thread: GitHubThreadSurfaceConfig;
}

type WorkbenchSessionViewTabVariant = {
  [Kind in WorkbenchSessionViewTabKind]: {
    kind: Kind;
    config: WorkbenchSessionViewTabConfigByKind[Kind];
  };
}[WorkbenchSessionViewTabKind];

export type WorkbenchSessionViewTab = {
  id: string;
  titleSnapshot: string;
  stateKey: number;
  state: unknown;
} & WorkbenchSessionViewTabVariant;

export interface WorkbenchSessionViewSnapshot {
  version: typeof WORKBENCH_SESSION_VIEW_VERSION;
  sessionId: string;
  tabsById: Record<string, WorkbenchSessionViewTab>;
  panel: WorkbenchPanelState;
  touchedAt: string;
}

export interface WorkbenchSessionViewIdentityFactory {
  createId(kind: "tab" | "leaf" | "branch" | "browser"): string;
}

export interface WorkbenchSessionViewTabCreateInput {
  presentation?: WorkbenchSurfacePresentation;
  targetLeafId?: string;
  targetIndex?: number;
  tab: WorkbenchSessionViewTab;
}

export type WorkbenchSurfacePresentation = "activate" | "background";

export interface WorkbenchSessionViewTabRemoveOptions {
  preserveEmptyLeafIds?: string[];
  preferredActiveLeafId?: string | null;
  preferredActiveTabId?: string | null;
}

export interface WorkbenchSessionViewTabMoveInput {
  tabId: string;
  targetLeafId?: string;
  targetIndex?: number;
  preserveEmptyLeafIds?: string[];
  splitTarget?: {
    leafId: string;
    side: WorkbenchPanelSplitSide;
  };
  identityFactory?: WorkbenchSessionViewIdentityFactory;
}

export interface WorkbenchSessionViewLeafInput {
  leafId: string;
}

export interface WorkbenchSessionViewLeafSplitInput extends WorkbenchSessionViewLeafInput {
  side: WorkbenchPanelSplitSide;
  tabId?: string;
  identityFactory?: WorkbenchSessionViewIdentityFactory;
}

export interface WorkbenchSessionViewPanelPatch {
  side?: WorkbenchPanelSide;
  collapsed?: boolean;
  size?: Partial<WorkbenchPanelSize>;
}

export interface WorkbenchSessionMaterializationTarget {
  id: string;
  projectId: string | null;
  /**
   * Database View to present in the initial full-width db_view tab, already
   * resolved by the caller from the Project's current default View. This
   * legacy materializer is used only while decoding pre-Scene layouts. Null
   * materializes an empty view.
   */
  databaseViewId: string | null;
}

export interface CloneWorkbenchLayout {
  sessionViewsBySessionId: Record<string, WorkbenchSessionViewSnapshot>;
}

const DEFAULT_PANEL_WIDTH_PX = 600;
const MIN_PANEL_SIZE_PX = 80;
const MAX_PANEL_SIZE_PX = 10_000;

function currentIso(): string {
  return new Date().toISOString();
}

function defaultIdentityFactory(): WorkbenchSessionViewIdentityFactory {
  return {
    createId(kind) {
      return createSecureRuntimeId(kind);
    },
  };
}

function createPanel(collapsed: boolean, leafId: string): WorkbenchPanelState {
  return {
    collapsed,
    layout: makeWorkbenchPanelLayout([], null, leafId),
    size: { widthPx: DEFAULT_PANEL_WIDTH_PX, fullWidth: false },
  };
}

function clampPanelSize(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.min(MAX_PANEL_SIZE_PX, Math.max(MIN_PANEL_SIZE_PX, value));
}

function normalizePanelSize(value: WorkbenchPanelSize): WorkbenchPanelSize {
  return {
    widthPx: clampPanelSize(value.widthPx) ?? DEFAULT_PANEL_WIDTH_PX,
    fullWidth: value.fullWidth === true,
  };
}

function mapPanelNode(
  node: WorkbenchPanelNode,
  visitLeaf: (leaf: WorkbenchPanelSplitLeaf) => WorkbenchPanelSplitLeaf,
): WorkbenchPanelNode {
  if (node.type === "leaf") return visitLeaf(node);
  return {
    ...node,
    first: mapPanelNode(node.first, visitLeaf),
    second: mapPanelNode(node.second, visitLeaf),
  };
}

function removeDuplicateAndUnknownTabIds(
  layout: WorkbenchPanelLayout,
  knownTabIds: ReadonlySet<string>,
): WorkbenchPanelLayout {
  const seenTabIds = new Set<string>();
  return {
    ...layout,
    root: mapPanelNode(layout.root, (leaf) => {
      const tabIds = leaf.tabIds.filter((tabId) => {
        if (!knownTabIds.has(tabId) || seenTabIds.has(tabId)) return false;
        seenTabIds.add(tabId);
        return true;
      });
      const validTabIds = new Set(tabIds);
      return {
        ...leaf,
        tabIds,
        activeTabId:
          leaf.activeTabId && validTabIds.has(leaf.activeTabId)
            ? leaf.activeTabId
            : (tabIds[0] ?? null),
        mruTabIds: leaf.mruTabIds.filter((tabId) => validTabIds.has(tabId)),
      };
    }),
  };
}

function touch(
  view: WorkbenchSessionViewSnapshot,
  touchedAt = currentIso(),
): WorkbenchSessionViewSnapshot {
  return { ...view, touchedAt };
}

export function createEmptyWorkbenchSessionView(
  sessionId: string,
  options: {
    identityFactory?: WorkbenchSessionViewIdentityFactory;
    touchedAt?: string;
  } = {},
): WorkbenchSessionViewSnapshot {
  const identityFactory = options.identityFactory ?? defaultIdentityFactory();
  return {
    version: WORKBENCH_SESSION_VIEW_VERSION,
    sessionId,
    tabsById: {},
    panel: createPanel(true, identityFactory.createId("leaf")),
    touchedAt: options.touchedAt ?? currentIso(),
  };
}

export function normalizeWorkbenchSessionView(
  value: WorkbenchSessionViewSnapshot,
): WorkbenchSessionViewSnapshot {
  const tabEntries = Object.entries(value.tabsById)
    .filter(([id, tab]) => id === tab.id)
    .slice(0, WORKBENCH_SESSION_VIEW_MAX_TABS);
  const tabsById = Object.fromEntries(tabEntries);
  const knownTabIds = new Set(Object.keys(tabsById));
  const repaired = removeDuplicateAndUnknownTabIds(value.panel.layout, knownTabIds);
  const placedTabIds = flattenWorkbenchPanelTabIds(repaired);
  const placed = new Set(placedTabIds);
  let layout = normalizeWorkbenchPanelLayout(repaired, placedTabIds);
  for (const tabId of Object.keys(tabsById)) {
    if (!placed.has(tabId)) layout = moveWorkbenchPanelTab(layout, { tabId });
  }

  return {
    version: WORKBENCH_SESSION_VIEW_VERSION,
    sessionId: value.sessionId,
    tabsById,
    panel: {
      ...(value.panel.side === "left" || value.panel.side === "right"
        ? { side: value.panel.side }
        : {}),
      collapsed: value.panel.collapsed,
      layout,
      size: normalizePanelSize(value.panel.size),
    },
    touchedAt: value.touchedAt,
  };
}

export function materializeInitialWorkbenchSessionView(
  session: WorkbenchSessionMaterializationTarget,
  options: {
    identityFactory?: WorkbenchSessionViewIdentityFactory;
    touchedAt?: string;
  } = {},
): WorkbenchSessionViewSnapshot {
  const identityFactory = options.identityFactory ?? defaultIdentityFactory();
  const empty = createEmptyWorkbenchSessionView(session.id, {
    identityFactory,
    touchedAt: options.touchedAt,
  });
  if (!session.projectId || !session.databaseViewId) return empty;

  const tabId = identityFactory.createId("tab");
  return createWorkbenchSessionViewTab(
    {
      ...empty,
      panel: {
        ...empty.panel,
        collapsed: false,
        size: { ...empty.panel.size, fullWidth: true },
      },
    },
    {
      tab: {
        id: tabId,
        kind: "db_view",
        titleSnapshot: "Database",
        config: {
          projectId: session.projectId,
          databaseViewId: session.databaseViewId,
        },
        stateKey: 0,
        state: null,
      },
    },
  );
}

export function createWorkbenchSessionViewTab(
  view: WorkbenchSessionViewSnapshot,
  input: WorkbenchSessionViewTabCreateInput,
): WorkbenchSessionViewSnapshot {
  if (view.tabsById[input.tab.id]) return view;
  if (Object.keys(view.tabsById).length >= WORKBENCH_SESSION_VIEW_MAX_TABS) return view;

  const { panel } = view;
  const presentation = input.presentation ?? "activate";
  const layout =
    presentation === "background"
      ? insertWorkbenchPanelTabInBackground(panel.layout, {
          tabId: input.tab.id,
          targetLeafId: input.targetLeafId,
          targetIndex: input.targetIndex,
        })
      : moveWorkbenchPanelTab(panel.layout, {
          tabId: input.tab.id,
          targetLeafId: input.targetLeafId,
          targetIndex: input.targetIndex,
        });
  return normalizeWorkbenchSessionView(
    touch({
      ...view,
      tabsById: {
        ...view.tabsById,
        [input.tab.id]: input.tab,
      },
      panel: {
        ...panel,
        collapsed: presentation === "background" ? panel.collapsed : false,
        layout,
      },
    }),
  );
}

export function updateWorkbenchSessionViewTab(
  view: WorkbenchSessionViewSnapshot,
  tabId: string,
  patch: Partial<Omit<WorkbenchSessionViewTab, "id" | "kind">>,
): WorkbenchSessionViewSnapshot {
  const tab = view.tabsById[tabId];
  if (!tab) return view;
  const nextTab = { ...tab, ...patch, id: tab.id, kind: tab.kind } as WorkbenchSessionViewTab;
  return touch({
    ...view,
    tabsById: {
      ...view.tabsById,
      [tabId]: nextTab,
    },
  });
}

export function removeWorkbenchSessionViewTab(
  view: WorkbenchSessionViewSnapshot,
  tabId: string,
  options: WorkbenchSessionViewTabRemoveOptions = {},
): WorkbenchSessionViewSnapshot {
  if (!view.tabsById[tabId]) return view;
  const tabsById = { ...view.tabsById };
  delete tabsById[tabId];
  const layout = pruneEmptyWorkbenchPanelLeaves(
    removeWorkbenchPanelTab(view.panel.layout, tabId, options),
    {
      preserveLeafIds: options.preserveEmptyLeafIds,
      preferredActiveLeafId: options.preferredActiveLeafId,
      preferredActiveTabId: options.preferredActiveTabId,
    },
  );
  return normalizeWorkbenchSessionView(
    touch({ ...view, tabsById, panel: { ...view.panel, layout } }),
  );
}

export function activateWorkbenchSessionViewTab(
  view: WorkbenchSessionViewSnapshot,
  leafId: string,
  tabId?: string | null,
): WorkbenchSessionViewSnapshot {
  const { panel } = view;
  if (!findWorkbenchPanelLeaf(panel.layout, leafId)) return view;
  return normalizeWorkbenchSessionView(
    touch({
      ...view,
      panel: {
        ...panel,
        collapsed: false,
        layout: activateWorkbenchPanelLeaf(panel.layout, leafId, tabId),
      },
    }),
  );
}

export function splitWorkbenchSessionViewLeaf(
  view: WorkbenchSessionViewSnapshot,
  input: WorkbenchSessionViewLeafSplitInput,
): WorkbenchSessionViewSnapshot {
  const { panel } = view;
  const identityFactory = input.identityFactory ?? defaultIdentityFactory();
  const layout = splitWorkbenchPanelLeaf(panel.layout, {
    leafId: input.leafId,
    newLeafId: identityFactory.createId("leaf"),
    newBranchId: identityFactory.createId("branch"),
    side: input.side,
    tabId: input.tabId,
  });
  return normalizeWorkbenchSessionView(
    touch({
      ...view,
      panel: { ...panel, collapsed: false, layout },
    }),
  );
}

export function ensureWorkbenchSessionViewLeafToRight(
  view: WorkbenchSessionViewSnapshot,
  input: WorkbenchSessionViewLeafInput & {
    identityFactory?: WorkbenchSessionViewIdentityFactory;
  },
): { view: WorkbenchSessionViewSnapshot; leafId: string; created: boolean } {
  const { panel } = view;
  const sourceLeaf = findWorkbenchPanelLeaf(panel.layout, input.leafId);
  if (!sourceLeaf) return { view, leafId: input.leafId, created: false };
  const leaves = listWorkbenchPanelLeaves(panel.layout);
  const sourceIndex = leaves.findIndex((leaf) => leaf.id === sourceLeaf.id);
  const existingRightLeaf = leaves[sourceIndex + 1];
  if (existingRightLeaf) {
    return {
      view: activateWorkbenchSessionViewTab(view, existingRightLeaf.id),
      leafId: existingRightLeaf.id,
      created: false,
    };
  }

  const inserted = insertWorkbenchSessionViewLeaf(view, { ...input, side: "right" });
  return {
    view: inserted.view,
    leafId: inserted.leafId ?? sourceLeaf.id,
    created: inserted.leafId !== null,
  };
}

/** Opens an empty group beside an existing one, for a tab that is about to land in it. */
export function insertWorkbenchSessionViewLeaf(
  view: WorkbenchSessionViewSnapshot,
  input: WorkbenchSessionViewLeafInput & {
    side: WorkbenchPanelSplitSide;
    identityFactory?: WorkbenchSessionViewIdentityFactory;
  },
): { view: WorkbenchSessionViewSnapshot; leafId: string | null } {
  const { panel } = view;
  if (!findWorkbenchPanelLeaf(panel.layout, input.leafId)) return { view, leafId: null };
  const identityFactory = input.identityFactory ?? defaultIdentityFactory();
  const leafId = identityFactory.createId("leaf");
  const layout = insertWorkbenchPanelLeaf(panel.layout, {
    leafId: input.leafId,
    newLeafId: leafId,
    newBranchId: identityFactory.createId("branch"),
    side: input.side,
  });
  return {
    view: normalizeWorkbenchSessionView(
      touch({
        ...view,
        panel: { ...panel, collapsed: false, layout },
      }),
    ),
    leafId,
  };
}

export function mergeWorkbenchSessionViewLeaf(
  view: WorkbenchSessionViewSnapshot,
  input: WorkbenchSessionViewLeafInput,
): WorkbenchSessionViewSnapshot {
  const { panel } = view;
  const layout = mergeWorkbenchPanelLeaf(panel.layout, input.leafId);
  return normalizeWorkbenchSessionView(
    touch({
      ...view,
      panel: { ...panel, layout },
    }),
  );
}

export function moveWorkbenchSessionViewTab(
  view: WorkbenchSessionViewSnapshot,
  input: WorkbenchSessionViewTabMoveInput,
): WorkbenchSessionViewSnapshot {
  if (!view.tabsById[input.tabId]) return view;
  const { panel } = view;
  if (!findWorkbenchPanelLeafForTab(panel.layout, input.tabId)) return view;

  let layout: WorkbenchPanelLayout = pruneEmptyWorkbenchPanelLeaves(
    removeWorkbenchPanelTab(panel.layout, input.tabId),
    { preserveLeafIds: input.preserveEmptyLeafIds },
  );
  let targetLeafId = input.targetLeafId;
  if (input.splitTarget) {
    const identityFactory = input.identityFactory ?? defaultIdentityFactory();
    targetLeafId = identityFactory.createId("leaf");
    layout = insertWorkbenchPanelLeaf(layout, {
      leafId: input.splitTarget.leafId,
      newLeafId: targetLeafId,
      newBranchId: identityFactory.createId("branch"),
      side: input.splitTarget.side,
    });
  }
  return normalizeWorkbenchSessionView(
    touch({
      ...view,
      panel: {
        ...panel,
        collapsed: false,
        layout: moveWorkbenchPanelTab(layout, {
          tabId: input.tabId,
          targetLeafId,
          targetIndex: input.targetIndex,
        }),
      },
    }),
  );
}

export function reorderWorkbenchSessionViewTabs(
  view: WorkbenchSessionViewSnapshot,
  input: {
    leafId: string;
    orderedTabIds: string[];
  },
): WorkbenchSessionViewSnapshot {
  const { panel } = view;
  return normalizeWorkbenchSessionView(
    touch({
      ...view,
      panel: {
        ...panel,
        layout: reorderWorkbenchPanelLeafTabs(panel.layout, input.leafId, input.orderedTabIds),
      },
    }),
  );
}

export function resizeWorkbenchSessionViewBranch(
  view: WorkbenchSessionViewSnapshot,
  input: {
    branchId: string;
    ratio: number;
  },
): WorkbenchSessionViewSnapshot {
  const { panel } = view;
  return normalizeWorkbenchSessionView(
    touch({
      ...view,
      panel: {
        ...panel,
        layout: setWorkbenchPanelBranchRatio(panel.layout, input.branchId, input.ratio),
      },
    }),
  );
}

export function maximizeWorkbenchSessionViewLeaf(
  view: WorkbenchSessionViewSnapshot,
  input: {
    leafId: string | null;
  },
): WorkbenchSessionViewSnapshot {
  const { panel } = view;
  return normalizeWorkbenchSessionView(
    touch({
      ...view,
      panel: {
        ...panel,
        layout: setWorkbenchPanelMaximizedLeaf(panel.layout, input.leafId),
      },
    }),
  );
}

export function patchWorkbenchSessionViewPanel(
  view: WorkbenchSessionViewSnapshot,
  patch: WorkbenchSessionViewPanelPatch,
): WorkbenchSessionViewSnapshot {
  const { panel } = view;
  return normalizeWorkbenchSessionView(
    touch({
      ...view,
      panel: {
        ...panel,
        ...(patch.side === undefined ? {} : { side: patch.side }),
        ...(patch.collapsed === undefined ? {} : { collapsed: patch.collapsed }),
        size: { ...panel.size, ...patch.size },
      },
    }),
  );
}

function clonePanelNode(
  node: WorkbenchPanelNode,
  tabIds: ReadonlyMap<string, string>,
  nodeIds: Map<string, string>,
  identityFactory: WorkbenchSessionViewIdentityFactory,
): WorkbenchPanelNode {
  const kind = node.type === "leaf" ? "leaf" : "branch";
  const id = identityFactory.createId(kind);
  nodeIds.set(node.id, id);
  if (node.type === "leaf") {
    return {
      ...node,
      id,
      tabIds: node.tabIds.flatMap((tabId) => {
        const mapped = tabIds.get(tabId);
        return mapped ? [mapped] : [];
      }),
      activeTabId: node.activeTabId ? (tabIds.get(node.activeTabId) ?? null) : null,
      mruTabIds: node.mruTabIds.flatMap((tabId) => {
        const mapped = tabIds.get(tabId);
        return mapped ? [mapped] : [];
      }),
    };
  }
  return {
    ...node,
    id,
    first: clonePanelNode(node.first, tabIds, nodeIds, identityFactory),
    second: clonePanelNode(node.second, tabIds, nodeIds, identityFactory),
  };
}

function cloneSessionView(
  view: WorkbenchSessionViewSnapshot,
  identityFactory: WorkbenchSessionViewIdentityFactory,
): WorkbenchSessionViewSnapshot {
  const tabIds = new Map(
    Object.values(view.tabsById).map((tab) => [
      tab.id,
      tab.kind === "files" && tab.config.path
        ? workbenchFileResourceId(
            tab.config.hostId,
            tab.config.path,
            tab.config.cwd ?? tab.config.workspaceRoot,
          )
        : identityFactory.createId("tab"),
    ]),
  );
  const tabsById = Object.fromEntries(
    Object.values(view.tabsById).map((tab) => {
      const id = tabIds.get(tab.id);
      if (!id) throw new Error(`Missing cloned Workbench tab identity for ${tab.id}`);
      const cloned =
        tab.kind === "browser"
          ? {
              ...tab,
              id,
              config: {
                ...tab.config,
                browserTabId: identityFactory.createId("browser"),
                browserStorageId: identityFactory.createId("browser"),
              },
            }
          : { ...tab, id };
      return [id, cloned];
    }),
  );
  const { layout } = view.panel;
  const nodeIds = new Map<string, string>();
  const root = clonePanelNode(layout.root, tabIds, nodeIds, identityFactory);
  return normalizeWorkbenchSessionView({
    ...view,
    tabsById,
    panel: {
      ...view.panel,
      layout: {
        ...layout,
        root,
        activeLeafId:
          nodeIds.get(layout.activeLeafId) ??
          listWorkbenchPanelLeaves({ ...layout, root })[0]?.id ??
          identityFactory.createId("leaf"),
        mruLeafIds: layout.mruLeafIds.flatMap((leafId) => {
          const mapped = nodeIds.get(leafId);
          return mapped ? [mapped] : [];
        }),
        maximizedLeafId: layout.maximizedLeafId
          ? (nodeIds.get(layout.maximizedLeafId) ?? null)
          : null,
      },
    },
    touchedAt: currentIso(),
  });
}

export function cloneWorkbenchLayoutForNewWindow<Layout extends CloneWorkbenchLayout>(
  layout: Layout,
  identityFactory: WorkbenchSessionViewIdentityFactory = defaultIdentityFactory(),
): Layout {
  return {
    ...layout,
    sessionViewsBySessionId: Object.fromEntries(
      Object.entries(layout.sessionViewsBySessionId).map(([sessionId, view]) => [
        sessionId,
        cloneSessionView(view, identityFactory),
      ]),
    ),
  };
}
