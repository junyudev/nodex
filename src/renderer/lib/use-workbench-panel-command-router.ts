import { beginWorkbenchFocus, panelTabFocusTarget } from "./workbench-focus-landing";
import { useWorkbenchWindowOwner } from "./use-workbench-window-state";
import { readWorkbenchAgentContext } from "./workbench-agent-context";
import { getIntl } from "@/lib/i18n";
import { handleContentSearchNavigationShortcut } from "@/features/content-search/content-search-keyboard";
import { resolveCodexRendererCommandPlatform } from "./codex-window-runtime";
import { listenForAppShortcuts, matchesKeyboardActionCommand } from "./keyboard-action-runtime";
import {
  useLayoutEffect,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  type MutableRefObject,
} from "react";
import { defineRendererCommand, invokePlainCommand } from "./renderer-command";
import { toast } from "@/components/ui/toast";
import { projectWorkspaceRootOrNull, sessionPanelOwner } from "./workbench-workspace-context";
import {
  PANEL_NEW_TAB_ACTIONS,
  isWorkbenchTabKind,
  isProjectDefaultView,
  matchesPanelActionShortcut,
  type PanelNewTabAction,
  type PanelNewTabActionKind,
} from "./workbench-panel-actions";
import { resolveLeafIdForPanelTab } from "./workbench-panel-placement";
import { getRenderablePanelPreviewTab } from "./workbench-panel-projection";
import { resolveWorkbenchPanelCapabilities } from "./workbench-panel-capabilities";
import {
  resolveFocusedPanelTabCycleScope,
  focusBrowserAddressBar,
  isDocumentLevelShortcutTarget,
  isWorkbenchPanelTabShortcutTargetBlocked,
  resolveBrowserTabPanelScope,
  type PanelTabCycleScope,
} from "./workbench-panel-shortcut-scope";
import {
  resolveNextPanelTabId,
  resolvePanelTabCloseShortcut,
  resolvePanelTabCycleDirection,
  type PanelTabCycleDirection,
} from "./workbench-panel-tab-cycle";
import { findWorkbenchPanelLeafForTab } from "../../shared/workbench-panel-layout";
import { resolveBrowserTabTitle } from "../../shared/browser-url";
import {
  requireWorkbenchBrowserTabProjectionId,
  type BrowserSidebarTabIdentity,
} from "../../shared/browser-sidebar";
import type { WorkbenchPanelController } from "./use-workbench-panel-controller";
import type { useWorkbenchPanelLifecycle } from "./use-workbench-panel-lifecycle";
import type { useWorkbenchPanelOpeners } from "./use-workbench-panel-openers";
import type { useWorkbenchSessionCommands } from "./use-workbench-session-commands";
import type { WorkbenchSessionRenderProjection } from "./workbench-session-presentation";
import type { PanelDestination } from "@/components/workbench/panel-destination-picker-model";
import type { OpenPageStageOptions } from "@/components/board/open-page-stage";
import {
  createCommandKeymapState,
  type CommandKeymapState,
} from "../../shared/command-keybindings";
import type { Project, WorkbenchTabCreateInput, WorkbenchTabProjection } from "./types";
import type {
  WorkbenchPanelTabShortcutFocus,
  WorkbenchPanelTabShortcutState,
  WorkbenchPanelTabShortcutTarget,
} from "./workbench-panel-tab-shortcut";
import { primaryCanvasBlockId } from "../../shared/block-documents";

const reloadBrowserTabCommand = defineRendererCommand({
  key: "browser.reload_tab",
  channel: "browser-sidebar-command",
  authority: "main",
  owner: "WorkbenchPanelCommandRouter",
  protocol: { kind: "returned_value" },
});

type ProjectSession = WorkbenchSessionRenderProjection;
type PanelLifecycle = Pick<
  ReturnType<typeof useWorkbenchPanelLifecycle>,
  | "activatePanelGroup"
  | "clearPanelPreviewTab"
  | "ensureActivePanelOpenWithoutRefresh"
  | "pinPreviewTab"
  | "selectPanelTab"
>;
type PanelOpeners = Pick<
  ReturnType<typeof useWorkbenchPanelOpeners>,
  "openCanvasStage" | "openSideChat"
>;
type SessionCommands = Pick<ReturnType<typeof useWorkbenchSessionCommands>, "createManualTab">;

interface WorkbenchPanelCommandRouterInput {
  readonly activeSession: ProjectSession | null;
  readonly activePanelOwnerKey: string | null;
  readonly activeProjectSceneId: string | null;
  readonly openProjectScenePanelAction: (
    projectId: string,
    action: PanelNewTabActionKind,
    placement: { leafId?: string },
  ) => Promise<boolean>;
  readonly projects: readonly Project[];
  readonly windowSessionId: string;
  readonly controller: WorkbenchPanelController;
  readonly lifecycle: PanelLifecycle;
  readonly panelOpeners: PanelOpeners;
  readonly sessionCommands: SessionCommands;
  readonly createSessionViewTab: (
    input: WorkbenchTabCreateInput,
  ) => Promise<WorkbenchTabProjection | null>;
  readonly resolveProjectDefaultDatabaseViewId: (projectId: string | null) => string | null;
  readonly openLibraryPage: (
    pageId: string,
    titleSnapshot: string,
    leafId: string,
  ) => Promise<void>;
  readonly openPageStage: (
    projectId: string,
    pageId: string,
    titleSnapshot?: string,
    options?: OpenPageStageOptions,
  ) => void;
  readonly openAgentsTab: import("./workbench-agents-tab").OpenOrFocusAgentsTab;
  readonly commandKeymapState?: CommandKeymapState | null;
  /** Creates a Space Page and opens it in the panel group. */
  readonly openNewPage: (placement: { readonly leafId?: string }) => Promise<boolean>;
  readonly focusedPanelGroupRef: MutableRefObject<WorkbenchPanelTabShortcutFocus | null>;
  readonly panelTabShortcutStateRef: MutableRefObject<WorkbenchPanelTabShortcutState | null>;
}

/**
 * Owns panel feature commands, picker destinations, tab cycling, and the
 * document-level panel shortcut Adapter.
 */
export function useWorkbenchPanelCommandRouter({
  activeSession,
  activePanelOwnerKey,
  activeProjectSceneId,
  openProjectScenePanelAction,
  projects,
  windowSessionId,
  controller,
  lifecycle,
  panelOpeners,
  sessionCommands,
  createSessionViewTab,
  resolveProjectDefaultDatabaseViewId,
  openPageStage,
  openLibraryPage,
  commandKeymapState,
  openNewPage,
  openAgentsTab,
  focusedPanelGroupRef,
  panelTabShortcutStateRef,
}: WorkbenchPanelCommandRouterInput) {
  const windowOwner = useWorkbenchWindowOwner();
  const { landOnScene, focusLanding } = windowOwner;
  const panelControllerRef = useRef(controller);
  useLayoutEffect(() => {
    panelControllerRef.current = controller;
  }, [controller]);
  const { previewTabsByPanel } = controller;
  const {
    activatePanelGroup,
    clearPanelPreviewTab,
    ensureActivePanelOpenWithoutRefresh,
    pinPreviewTab,
    selectPanelTab,
  } = lifecycle;
  const { openCanvasStage, openSideChat } = panelOpeners;
  const { createManualTab } = sessionCommands;

  const createBrowserTabToRight = useCallback(
    async (sourceTab: WorkbenchTabProjection, duplicate: boolean) => {
      if (!activeSession) return;
      const sessionProjectId = activeSession.projectId;
      const sourceLeaf = findWorkbenchPanelLeafForTab(activeSession.panel.layout, sourceTab.id);
      if (!sourceLeaf) return;
      const sourceIndex = sourceLeaf.tabIds.indexOf(sourceTab.id);
      const sourceConfig =
        sourceTab.kind === "browser" && "projectId" in sourceTab.config
          ? sourceTab.config
          : { projectId: sessionProjectId };
      const created = await createSessionViewTab({
        sessionId: activeSession.id,
        targetLeafId: sourceLeaf.id,
        targetIndex: sourceIndex + 1,
        openerTabId: sourceTab.id,
        kind: "browser",
        title: duplicate
          ? sourceTab.title || resolveBrowserTabTitle(undefined, undefined)
          : resolveBrowserTabTitle(undefined, undefined),
        config: duplicate
          ? {
              projectId: sessionProjectId,
              ...("url" in sourceConfig && typeof sourceConfig.url === "string"
                ? { url: sourceConfig.url }
                : {}),
              ...("title" in sourceConfig && typeof sourceConfig.title === "string"
                ? { title: sourceConfig.title }
                : {}),
              ...("faviconUrl" in sourceConfig && typeof sourceConfig.faviconUrl === "string"
                ? { faviconUrl: sourceConfig.faviconUrl }
                : {}),
              ...("deviceToolbar" in sourceConfig && sourceConfig.deviceToolbar
                ? { deviceToolbar: sourceConfig.deviceToolbar }
                : {}),
            }
          : { projectId: sessionProjectId },
      });
      if (!created) return;
      await selectPanelTab(created.id);
    },
    [activeSession, createSessionViewTab, selectPanelTab],
  );

  const reloadBrowserTab = useCallback(
    (tab: WorkbenchTabProjection) => {
      if (!activeSession || tab.kind !== "browser") return;
      void invokePlainCommand(reloadBrowserTabCommand, {
        type: "reload",
        browserConversationId: activeSession.id,
        browserViewScopeId: windowSessionId,
        browserTabId: requireWorkbenchBrowserTabProjectionId(tab),
      });
    },
    [activeSession, windowSessionId],
  );

  const focusOrCreateDatabaseViewTab = useCallback(
    async (projectId: string, databaseViewId: string, leafId?: string): Promise<boolean> => {
      if (!activeSession || activeSession.projectId === null) return false;
      const project = projects.find((candidate) => candidate.id === projectId);
      const existing = activeSession.tabs.find((tab) => {
        if (tab.kind !== "db_view") return false;
        if (project?.defaultDatabaseViewId === databaseViewId)
          return isProjectDefaultView(tab.config, project);
        const { routingContext, target } = tab.config;
        return (
          routingContext.kind === "project" &&
          routingContext.projectId === projectId &&
          target.kind === "database-view" &&
          target.databaseViewId === databaseViewId
        );
      });
      if (existing) {
        await selectPanelTab(existing.id);
        return true;
      }

      await createSessionViewTab({
        sessionId: activeSession.id,
        targetLeafId: leafId,
        kind: "db_view",
        title: "DB View",
        config: {
          routingContext: { kind: "project", projectId },
          target: { kind: "database-view", databaseViewId },
        },
      });
      await ensureActivePanelOpenWithoutRefresh();
      return true;
    },
    [
      activeSession,
      createSessionViewTab,
      ensureActivePanelOpenWithoutRefresh,
      selectPanelTab,
      projects,
    ],
  );

  const openPageStageFromPanelPicker = useCallback(
    async (destination: Extract<PanelDestination, { kind: "page" }>, leafId: string) => {
      if (!activeSession) {
        if (destination.projectId === null) {
          await openLibraryPage(destination.pageId, destination.titleSnapshot, leafId);
        } else {
          openPageStage(destination.projectId, destination.pageId, destination.titleSnapshot);
        }
        return;
      }

      const existing = activeSession.tabs.find(
        (tab) =>
          tab.kind === "page_stage" &&
          "pageId" in tab.config &&
          tab.config.pageId === destination.pageId,
      );
      if (existing) {
        const existingLeafId = resolveLeafIdForPanelTab(activeSession, existing.id);
        clearPanelPreviewTab(activeSession.id, existingLeafId);
        await selectPanelTab(existing.id);
        return;
      }

      const matchingPreviewTab = getRenderablePanelPreviewTab(
        activeSession,
        leafId,
        previewTabsByPanel,
      );
      if (
        matchingPreviewTab?.kind === "page_stage" &&
        "pageId" in matchingPreviewTab.config &&
        matchingPreviewTab.config.pageId === destination.pageId
      ) {
        await pinPreviewTab(matchingPreviewTab.id, leafId);
        return;
      }

      await createSessionViewTab({
        sessionId: activeSession.id,
        targetLeafId: leafId,
        kind: "page_stage",
        title: destination.titleSnapshot || destination.pageId,
        config: {
          pageId: destination.pageId,
          titleSnapshot: destination.titleSnapshot || destination.pageId,
        },
      });
      await ensureActivePanelOpenWithoutRefresh();
    },
    [
      activeSession,
      clearPanelPreviewTab,
      createSessionViewTab,
      ensureActivePanelOpenWithoutRefresh,
      openPageStage,
      openLibraryPage,
      pinPreviewTab,
      previewTabsByPanel,
      selectPanelTab,
    ],
  );

  const openPanelDestinationFromPicker = useCallback(
    async (destination: PanelDestination, leafId: string) => {
      await activatePanelGroup(leafId);
      if (destination.kind === "db") {
        await focusOrCreateDatabaseViewTab(
          destination.projectId,
          destination.databaseViewId,
          leafId,
        );
        return;
      }

      await openPageStageFromPanelPicker(destination, leafId);
    },
    [activatePanelGroup, openPageStageFromPanelPicker, focusOrCreateDatabaseViewTab],
  );

  const resolveActivePanelCapabilities = useCallback(() => {
    const project =
      activeSession?.projectId === null
        ? null
        : (projects.find((candidate) => candidate.id === activeSession?.projectId) ?? null);
    return resolveWorkbenchPanelCapabilities({
      owner: activeSession ? sessionPanelOwner(activeSession, project) : null,
      existingTabKinds: activeSession?.tabs.map((tab) => tab.kind) ?? [],
    });
  }, [activeSession, projects]);

  const focusOrCreateProjectDbViewTab = useCallback(
    async (targetLeafId?: string): Promise<boolean> => {
      if (!activeSession || activeSession.projectId === null) return false;
      const projectId = activeSession.projectId;
      const databaseViewId = resolveProjectDefaultDatabaseViewId(projectId);
      if (!databaseViewId) {
        toast.danger(
          getIntl().formatMessage({
            id: "lib.useWorkbenchPanelCommandRouter.toast.missingDefaultView",
            defaultMessage: "This project's Database has no default View to open.",
          }),
        );
        return false;
      }
      return await focusOrCreateDatabaseViewTab(projectId, databaseViewId, targetLeafId);
    },
    [activeSession, focusOrCreateDatabaseViewTab, resolveProjectDefaultDatabaseViewId],
  );

  const dispatchPanelAction = useCallback(
    async (
      kind: PanelNewTabActionKind,
      options: {
        leafId?: string;
      } = {},
    ): Promise<boolean> => {
      if (kind === "db_view" && activeProjectSceneId) {
        return await openProjectScenePanelAction(activeProjectSceneId, kind, {
          leafId: options.leafId,
        });
      }
      if (!resolveActivePanelCapabilities().actions[kind].available) return false;

      if (kind === "agents") return await openAgentsTab({ leafId: options.leafId });
      if (kind === "side_chat") {
        await openSideChat({ targetLeafId: options.leafId });
        return true;
      }
      if (kind === "new_page") {
        return await openNewPage({ leafId: options.leafId });
      }
      if (kind === "db_view") {
        return await focusOrCreateProjectDbViewTab(options.leafId);
      }
      if (kind === "canvas_stage") {
        if (!activeSession?.projectId) return false;
        return await openCanvasStage(
          activeSession.projectId,
          primaryCanvasBlockId(activeSession.projectId),
          "Canvas",
          {
            targetLeafId: options.leafId,
          },
        );
      }
      if (!isWorkbenchTabKind(kind)) return false;
      // Browser opens as a durable New tab, never as a preview another open replaces.
      return await createManualTab(kind, options.leafId);
    },
    [
      activeSession,
      createManualTab,
      activeProjectSceneId,
      openProjectScenePanelAction,
      focusOrCreateProjectDbViewTab,
      openCanvasStage,
      openAgentsTab,
      openNewPage,
      openSideChat,
      resolveActivePanelCapabilities,
    ],
  );

  const rememberFocusedPanelGroup = useCallback(
    (leafId: string) => {
      if (!activePanelOwnerKey) {
        focusedPanelGroupRef.current = null;
        return;
      }
      focusedPanelGroupRef.current = { leafId, ownerKey: activePanelOwnerKey };
    },
    [activePanelOwnerKey, focusedPanelGroupRef],
  );

  const resolvePanelShortcutScope = useCallback(
    (scope: PanelTabCycleScope | null): WorkbenchPanelTabShortcutFocus | null => {
      const state = panelTabShortcutStateRef.current;
      if (!state || !activePanelOwnerKey || state.ownerKey !== activePanelOwnerKey) {
        return null;
      }
      if (scope) return { ...scope, ownerKey: activePanelOwnerKey };
      const focusedScope = focusedPanelGroupRef.current;
      if (focusedScope?.ownerKey !== activePanelOwnerKey) return null;
      return focusedScope;
    },
    [activePanelOwnerKey, focusedPanelGroupRef, panelTabShortcutStateRef],
  );

  const cycleFocusedPanelTab = useCallback(
    (
      direction: PanelTabCycleDirection,
      scope: PanelTabCycleScope | null,
      options: { respectActiveElementGuard?: boolean } = {},
    ): boolean => {
      if (
        options.respectActiveElementGuard &&
        typeof document !== "undefined" &&
        isWorkbenchPanelTabShortcutTargetBlocked(document.activeElement)
      ) {
        return false;
      }

      const targetScope = resolvePanelShortcutScope(scope);
      if (!targetScope) return false;

      const state = panelTabShortcutStateRef.current;
      if (!state) return false;
      const panelTabs = state.projection;
      if (!(targetScope.leafId in panelTabs.itemsByLeafId)) return false;

      const tabs = panelTabs.itemsByLeafId[targetScope.leafId] ?? [];
      const activeTabId = panelTabs.activeTabIdsByLeafId[targetScope.leafId] ?? null;
      const nextTabId = resolveNextPanelTabId(tabs, activeTabId, direction);
      if (nextTabId) {
        const target: WorkbenchPanelTabShortcutTarget = {
          tabId: nextTabId,
          leafId: targetScope.leafId,
        };
        const focus = beginWorkbenchFocus();
        const location = windowOwner.read().windowState.location;
        void Promise.resolve(state.selectTab(target)).then(() => {
          if (windowOwner.read().windowState.location !== location) return;
          focusLanding.request(
            panelTabFocusTarget(state.ownerKey, target.leafId, target.tabId),
            focus,
          );
        });
      }
      return true;
    },
    [focusLanding, panelTabShortcutStateRef, resolvePanelShortcutScope, windowOwner],
  );

  const closeFocusedPanelTab = useCallback(
    (
      scope: PanelTabCycleScope | null,
      options: { respectActiveElementGuard?: boolean } = {},
    ): boolean => {
      if (
        options.respectActiveElementGuard &&
        typeof document !== "undefined" &&
        isWorkbenchPanelTabShortcutTargetBlocked(document.activeElement)
      ) {
        return false;
      }

      const targetScope = resolvePanelShortcutScope(scope);
      if (!targetScope) return false;

      const state = panelTabShortcutStateRef.current;
      if (!state) return false;
      const panelTabs = state.projection;
      if (!(targetScope.leafId in panelTabs.itemsByLeafId)) return false;

      const tabs = panelTabs.itemsByLeafId[targetScope.leafId] ?? [];
      const activeTabId = panelTabs.activeTabIdsByLeafId[targetScope.leafId] ?? null;
      const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
      if (activeTab?.closable === true) {
        const focus = beginWorkbenchFocus();
        const location = windowOwner.read().windowState.location;
        const { leafId, ownerKey } = targetScope;
        const previous = windowOwner.read();
        void Promise.resolve(state.closeTab({ tabId: activeTab.id, leafId })).then(() => {
          const next = windowOwner.read();
          if (next === previous || next.windowState.location !== location) return;
          const owner = next.windowState.scenesByOwnerKey[ownerKey]?.owner;
          const group =
            owner &&
            readWorkbenchAgentContext(next, owner)?.groups.find(
              (candidate) => candidate.groupId === leafId && candidate.visible,
            );
          const tabId = group && group.selectedTabId;
          if (tabId) focusLanding.request(panelTabFocusTarget(ownerKey, leafId, tabId), focus);
          else landOnScene("composer", focus);
        });
      }
      return true;
    },
    [focusLanding, landOnScene, panelTabShortcutStateRef, resolvePanelShortcutScope, windowOwner],
  );

  const focusActiveBrowserAddress = useCallback(
    (browserTab?: BrowserSidebarTabIdentity): boolean => {
      if (!activePanelOwnerKey) return false;
      const scope =
        (browserTab && resolveBrowserTabPanelScope(document, browserTab)) ??
        resolvePanelShortcutScope(null);
      return focusBrowserAddressBar(document, scope);
    },
    [activePanelOwnerKey, resolvePanelShortcutScope],
  );

  const keymap =
    commandKeymapState ?? createCommandKeymapState({}, resolveCodexRendererCommandPlatform());

  const handlePanelNewTabShortcut = (event: KeyboardEvent, keymap: CommandKeymapState): boolean => {
    // The Terminal shortcut also puts the Terminal away, so the window's commands own it.
    const action = PANEL_NEW_TAB_ACTIONS.find(
      (candidate) =>
        candidate.kind !== "terminal" && matchesPanelActionShortcut(event, candidate, keymap),
    );
    if (!action) return false;
    if (handleContentSearchNavigationShortcut(event, keymap.platform)) return true;
    return openPanelNewTab(
      action,
      action.kind === "browser" ? resolveFocusedPanelTabCycleScope(event.target) : null,
    );
  };

  /** A new Browser tab joins the Browser group it was asked from, otherwise the active group. */
  const openPanelNewTab = (
    action: PanelNewTabAction,
    browserScope: PanelTabCycleScope | null,
  ): boolean => {
    const leafId = browserScope?.leafId;
    if (activeProjectSceneId) {
      const project = projects.find((candidate) => candidate.id === activeProjectSceneId);
      const capabilities = resolveWorkbenchPanelCapabilities({
        owner: {
          kind: "project",
          projectId: activeProjectSceneId,
          projectWorkspaceRoot: projectWorkspaceRootOrNull(project),
        },
      });
      if (!capabilities.actions[action.kind].available) return false;
      void openProjectScenePanelAction(activeProjectSceneId, action.kind, { leafId });
      return true;
    }

    const capability = resolveActivePanelCapabilities().actions[action.kind];
    if (action.kind === "review" && capability.reason === "singleton_exists") {
      void createManualTab("review", leafId);
      return true;
    }
    if (!capability.available) return false;
    void dispatchPanelAction(action.kind, { leafId });
    return true;
  };

  const handlePanelShortcut = useEffectEvent((event: KeyboardEvent): boolean => {
    if (matchesKeyboardActionCommand(event, keymap, "focusBrowserAddressBar")) {
      return focusActiveBrowserAddress();
    }

    const direction = resolvePanelTabCycleDirection(event, keymap);
    const close = resolvePanelTabCloseShortcut(event, keymap);
    if (direction || close) {
      const scope = resolveFocusedPanelTabCycleScope(event.target);
      if (scope) rememberFocusedPanelGroup(scope.leafId);
      if (!scope && !isDocumentLevelShortcutTarget(event.target)) return false;
      return direction ? cycleFocusedPanelTab(direction, scope) : closeFocusedPanelTab(scope);
    }

    return handlePanelNewTabShortcut(event, keymap);
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (handlePanelShortcut(event)) event.preventDefault();
    };

    return listenForAppShortcuts(keymap.platform, onKeyDown);
  }, [keymap.platform]);

  /** Browser commands from a focused page act on the group showing that page. */
  const browserCommandScope = (browserTab?: BrowserSidebarTabIdentity) =>
    (browserTab && resolveBrowserTabPanelScope(document, browserTab)) ??
    resolveFocusedPanelTabCycleScope(document.activeElement);
  const openBrowserTab = (browserTab?: BrowserSidebarTabIdentity): boolean => {
    const action = PANEL_NEW_TAB_ACTIONS.find((candidate) => candidate.kind === "browser");
    return action ? openPanelNewTab(action, browserCommandScope(browserTab)) : false;
  };
  const closeBrowserTab = (browserTab?: BrowserSidebarTabIdentity): boolean =>
    closeFocusedPanelTab(browserCommandScope(browserTab));

  return {
    createBrowserTabToRight,
    openBrowserTab,
    closeBrowserTab,
    reloadBrowserTab,
    openPanelDestinationFromPicker,
    resolveActivePanelCapabilities,
    dispatchPanelAction,
    rememberFocusedPanelGroup,
    cycleFocusedPanelTab,
    closeFocusedPanelTab,
    focusActiveBrowserAddress,
  };
}
