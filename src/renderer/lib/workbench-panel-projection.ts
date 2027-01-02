import type { ThreadPlanSidePanelState } from "@/features/local-conversation/thread-stage-types";
import type { WorkbenchPanelState, WorkbenchTabProjection } from "@/lib/types";
import type { WorkbenchSessionPanelProjection } from "@/lib/workbench-session-presentation";
import {
  readPageStagePanelTabPageRef,
  resolveSessionPanelActiveLeafId,
} from "@/lib/workbench-panel-placement";
import type { ProjectSessionPreviewTab } from "@/lib/workbench-panel-preview";
import { orderWorkbenchPanelTabs } from "./workbench-panel-order";
import { makeWorkbenchSessionPanelSlotKey } from "@/lib/workbench-panel-slot-key";
import {
  isProjectSessionFilesPreviewTab,
  isTransientPanelTab,
  type AgentPanelTab,
  type AutomationPanelTab,
  type ImageEditorPanelTab,
  type McpAppPanelTab,
  type PlanPanelTab,
  type ProcessOutputPanelTab,
  type ProjectSessionRenderableTab,
  type SideChatPanelTab,
} from "@/lib/workbench-panel-tab-model";
import {
  findWorkbenchPanelLeaf,
  listWorkbenchPanelLeaves,
} from "../../shared/workbench-panel-layout";

export interface SessionPanelRenderModel {
  rightPanel: WorkbenchPanelState;
  rightActiveLeafId: string;
  rightRenderableTabs: ProjectSessionRenderableTab[];
  rightActiveTabId: string | null;
  rightPanelCollapsed: boolean;
  sidePanelOpen: boolean;
  rightPanelFullWidth: boolean;
  rightActiveRenderableTab: ProjectSessionRenderableTab | null;
  threadPlanSidePanelState: ThreadPlanSidePanelState | null;
  renderableTabsByLeaf: Record<string, ProjectSessionRenderableTab[]>;
  activeTabIdsByLeaf: Record<string, string | null>;
  browserRetentionTabs: WorkbenchTabProjection[];
  visibleBrowserTabIds: ReadonlySet<string>;
}

export interface SessionPanelRenderModelInput {
  tabOrderByPanelGroup?: Readonly<Record<string, readonly string[]>>;
  session: WorkbenchSessionPanelProjection;
  previewTabsByPanel: Record<string, ProjectSessionPreviewTab>;
  sideChatTabsBySession: Record<string, SideChatPanelTab[]>;
  sideChatActiveTabByPanel: Record<string, string>;
  mcpAppTabsBySession: Record<string, McpAppPanelTab[]>;
  mcpAppActiveTabByPanel: Record<string, string>;
  planTabsBySession: Record<string, PlanPanelTab[]>;
  planActiveTabByPanel: Record<string, string>;
  automationTabsBySession: Record<string, AutomationPanelTab[]>;
  automationActiveTabByPanel: Record<string, string>;
  backgroundAgentTabsBySession: Record<string, AgentPanelTab[]>;
  backgroundAgentActiveTabByPanel: Record<string, string>;
  processOutputTabsBySession: Record<string, ProcessOutputPanelTab[]>;
  processOutputActiveTabByPanel: Record<string, string>;
  imageEditorTabsBySession: Record<string, ImageEditorPanelTab[]>;
  imageEditorActiveTabByPanel: Record<string, string>;
  panelCollapsedOverrides: Record<string, boolean>;
  activePlanKeyBySession: Record<string, string>;
}

export function shouldExpandImageEditorPanelForViewChange(input: {
  readonly panelIsFullWidth: boolean;
  readonly previousView: "playground" | "single";
  readonly view: "playground" | "single";
}): boolean {
  return (
    !input.panelIsFullWidth && input.previousView !== "playground" && input.view === "playground"
  );
}

function hasDurablePanelTabInLeaf(
  session: WorkbenchSessionPanelProjection,
  leafId: string,
  tabId: string,
): boolean {
  const leaf = findWorkbenchPanelLeaf(session.panel.layout, leafId);
  if (!leaf?.tabIds.includes(tabId)) return false;
  return session.tabs.some((tab) => tab.id === tabId);
}

export function getRenderablePanelPreviewTab(
  session: WorkbenchSessionPanelProjection,
  leafId: string,
  previewTabsByPanel: Record<string, ProjectSessionPreviewTab>,
): ProjectSessionPreviewTab | null {
  const activeLeafId = resolveSessionPanelActiveLeafId(session);
  const previewTab =
    previewTabsByPanel[makeWorkbenchSessionPanelSlotKey(session.id, leafId)] ??
    (leafId === activeLeafId
      ? previewTabsByPanel[makeWorkbenchSessionPanelSlotKey(session.id)]
      : null) ??
    null;
  if (!previewTab) return null;
  if (hasDurablePanelTabInLeaf(session, leafId, previewTab.id)) {
    return null;
  }
  return previewTab;
}

function resolveActiveRenderableTabId(
  renderableTabs: readonly ProjectSessionRenderableTab[],
  fallbackActiveTabId: string | null,
  activeTabCandidates: readonly (string | null)[],
): string | null {
  for (const candidate of activeTabCandidates) {
    if (!candidate) continue;
    if (renderableTabs.some((tab) => tab.id === candidate)) {
      return candidate;
    }
  }
  if (fallbackActiveTabId && renderableTabs.some((tab) => tab.id === fallbackActiveTabId)) {
    return fallbackActiveTabId;
  }
  return renderableTabs[0]?.id ?? null;
}

function activeEphemeralTabId(
  activeByPanel: Record<string, string>,
  sessionId: string,
  leafId: string,
  activeLeafId: string,
): string | null {
  return (
    activeByPanel[makeWorkbenchSessionPanelSlotKey(sessionId, leafId)] ??
    (leafId === activeLeafId ? activeByPanel[makeWorkbenchSessionPanelSlotKey(sessionId)] : null) ??
    null
  );
}

export function buildSessionPanelRenderModel(
  input: SessionPanelRenderModelInput,
): SessionPanelRenderModel {
  const {
    session,
    previewTabsByPanel,
    sideChatTabsBySession,
    sideChatActiveTabByPanel,
    mcpAppTabsBySession,
    mcpAppActiveTabByPanel,
    planTabsBySession,
    planActiveTabByPanel,
    automationTabsBySession,
    automationActiveTabByPanel,
    backgroundAgentTabsBySession,
    backgroundAgentActiveTabByPanel,
    processOutputTabsBySession,
    processOutputActiveTabByPanel,
    imageEditorTabsBySession,
    imageEditorActiveTabByPanel,
    panelCollapsedOverrides,
    activePlanKeyBySession,
  } = input;
  const rightPanel = session.panel;
  const rightActiveLeafId = resolveSessionPanelActiveLeafId(session);
  const renderableTabsByLeaf: Record<string, ProjectSessionRenderableTab[]> = {};
  const activeTabIdsByLeaf: Record<string, string | null> = {};
  const durableById = new Map(session.tabs.map((tab) => [tab.id, tab]));

  const leaves = listWorkbenchPanelLeaves(rightPanel.layout);
  const leafIds = new Set(leaves.map((leaf) => leaf.id));
  // A renderer-only tab whose group closed under it presents in the active group, never nowhere.
  const presentedLeafId = (tab: { leafId?: string }) =>
    tab.leafId !== undefined && leafIds.has(tab.leafId) ? tab.leafId : rightActiveLeafId;
  for (const leaf of leaves) {
    const durableTabs = leaf.tabIds.flatMap((tabId) => {
      const tab = durableById.get(tabId);
      return tab ? [tab] : [];
    });
    const matchingLeaf = (tab: { leafId?: string }) => presentedLeafId(tab) === leaf.id;
    const sideChatTabs = (sideChatTabsBySession[session.id] ?? []).filter(matchingLeaf);
    const mcpAppTabs = (mcpAppTabsBySession[session.id] ?? []).filter(matchingLeaf);
    const planTabs = (planTabsBySession[session.id] ?? []).filter(matchingLeaf);
    const automationTabs = (automationTabsBySession[session.id] ?? []).filter(matchingLeaf);
    const backgroundAgentTabs = (backgroundAgentTabsBySession[session.id] ?? []).filter(
      matchingLeaf,
    );
    const processOutputTabs = (processOutputTabsBySession[session.id] ?? []).filter(matchingLeaf);
    const imageEditorTabs = (imageEditorTabsBySession[session.id] ?? []).filter(matchingLeaf);
    const previewTab = getRenderablePanelPreviewTab(session, leaf.id, previewTabsByPanel);
    const tabsWithPreview: ProjectSessionRenderableTab[] = [
      ...durableTabs,
      ...sideChatTabs,
      ...mcpAppTabs,
      ...planTabs,
      ...automationTabs,
      ...backgroundAgentTabs,
      ...processOutputTabs,
      ...imageEditorTabs,
    ];
    if (previewTab)
      tabsWithPreview.splice(
        previewTab.previewTargetIndex ?? tabsWithPreview.length,
        0,
        previewTab,
      );
    const renderableTabs = orderWorkbenchPanelTabs<ProjectSessionRenderableTab>(
      tabsWithPreview,
      input.tabOrderByPanelGroup?.[makeWorkbenchSessionPanelSlotKey(session.id, leaf.id)],
    );
    const sideChatActiveTabId = activeEphemeralTabId(
      sideChatActiveTabByPanel,
      session.id,
      leaf.id,
      rightActiveLeafId,
    );
    const mcpAppActiveTabId = activeEphemeralTabId(
      mcpAppActiveTabByPanel,
      session.id,
      leaf.id,
      rightActiveLeafId,
    );
    const planActiveTabId = activeEphemeralTabId(
      planActiveTabByPanel,
      session.id,
      leaf.id,
      rightActiveLeafId,
    );
    const automationActiveTabId = activeEphemeralTabId(
      automationActiveTabByPanel,
      session.id,
      leaf.id,
      rightActiveLeafId,
    );
    const backgroundAgentActiveTabId = activeEphemeralTabId(
      backgroundAgentActiveTabByPanel,
      session.id,
      leaf.id,
      rightActiveLeafId,
    );
    const processOutputActiveTabId = activeEphemeralTabId(
      processOutputActiveTabByPanel,
      session.id,
      leaf.id,
      rightActiveLeafId,
    );
    const imageEditorActiveTabId = activeEphemeralTabId(
      imageEditorActiveTabByPanel,
      session.id,
      leaf.id,
      rightActiveLeafId,
    );

    renderableTabsByLeaf[leaf.id] = renderableTabs;
    activeTabIdsByLeaf[leaf.id] = resolveActiveRenderableTabId(renderableTabs, leaf.activeTabId, [
      previewTab?.id ?? null,
      planActiveTabId,
      automationActiveTabId,
      mcpAppActiveTabId,
      sideChatActiveTabId,
      backgroundAgentActiveTabId,
      processOutputActiveTabId,
      imageEditorActiveTabId,
    ]);
  }

  const rightRenderableTabs = renderableTabsByLeaf[rightActiveLeafId] ?? [];
  const rightActiveTabId = activeTabIdsByLeaf[rightActiveLeafId] ?? null;
  const rightPanelCollapsed =
    panelCollapsedOverrides[makeWorkbenchSessionPanelSlotKey(session.id)] ?? rightPanel.collapsed;
  const sidePanelOpen = !rightPanelCollapsed;
  const rightActiveRenderableTab = rightActiveTabId
    ? (rightRenderableTabs.find((tab) => tab.id === rightActiveTabId) ?? null)
    : null;
  const rightPanelFullWidth = sidePanelOpen && (rightPanel.size.fullWidth ?? false);
  const browserRetentionTabs = [
    ...session.tabs.filter((tab) => tab.kind === "browser"),
    ...Object.values(previewTabsByPanel).filter(
      (tab): tab is Extract<ProjectSessionPreviewTab, { kind: "browser" }> =>
        tab.sessionId === session.id &&
        tab.kind === "browser" &&
        typeof tab.browserTabId === "string",
    ),
  ];
  const browserTabIds = new Set(browserRetentionTabs.map((tab) => tab.id));
  const visibleBrowserTabIds = new Set(
    (sidePanelOpen ? presentedActiveTabIds(rightPanel.layout, activeTabIdsByLeaf) : []).filter(
      (tabId) => browserTabIds.has(tabId),
    ),
  );

  return {
    rightPanel,
    rightActiveLeafId,
    rightRenderableTabs,
    rightActiveTabId,
    rightPanelCollapsed,
    sidePanelOpen,
    rightPanelFullWidth,
    rightActiveRenderableTab,
    threadPlanSidePanelState: {
      rightPanelEnabled: typeof session.projectId === "string",
      activePlanKey: activePlanKeyBySession[session.id] ?? null,
      activeRightPanelTabId: sidePanelOpen ? rightActiveTabId : null,
    },
    renderableTabsByLeaf,
    activeTabIdsByLeaf,
    browserRetentionTabs,
    visibleBrowserTabIds,
  };
}

/** The selected tab of every group on screen; a maximized group hides the others. */
function presentedActiveTabIds(
  layout: WorkbenchPanelState["layout"],
  activeTabIdsByLeaf: Readonly<Record<string, string | null>>,
): string[] {
  const leafIds = layout.maximizedLeafId
    ? [layout.maximizedLeafId]
    : listWorkbenchPanelLeaves(layout).map((leaf) => leaf.id);
  return leafIds.flatMap((leafId) => activeTabIdsByLeaf[leafId] ?? []);
}

export function collectMountedBrowserTabIds(
  session: WorkbenchSessionPanelProjection,
  model: SessionPanelRenderModel,
  panelMounted: boolean,
): ReadonlySet<string> {
  if (!panelMounted) return new Set();
  const browserTabIds = new Set(model.browserRetentionTabs.map((tab) => tab.id));
  return new Set(
    presentedActiveTabIds(session.panel.layout, model.activeTabIdsByLeaf).filter((tabId) =>
      browserTabIds.has(tabId),
    ),
  );
}

export function collectPanelPresentedPageIds(
  session: WorkbenchSessionPanelProjection,
  model: SessionPanelRenderModel,
): ReadonlySet<string> {
  const pageIds = new Set<string>();
  if (!model.sidePanelOpen) return pageIds;
  const presented = new Set(presentedActiveTabIds(session.panel.layout, model.activeTabIdsByLeaf));
  for (const tab of Object.values(model.renderableTabsByLeaf).flat()) {
    if (!presented.has(tab.id) || isTransientPanelTab(tab)) continue;
    if (isProjectSessionFilesPreviewTab(tab)) continue;
    const pageRef = readPageStagePanelTabPageRef(tab);
    if (pageRef) pageIds.add(pageRef.pageId);
  }
  return pageIds;
}
