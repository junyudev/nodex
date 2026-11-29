import { forgetStoredSession } from "../../features/local-conversation/conversation-snapshot-store";
import { WORKBENCH_CUSTOMIZE_TAB_ICONS } from "@/lib/workbench-scene-tab-presentation";
import { isWorkbenchCustomizeItemKind } from "../../../shared/workbench-scene";
import { browserTabChrome } from "./workbench-browser-tab";
import { gitHubThreadTabChrome, WorkbenchGitHubThreadSurface } from "./workbench-github-thread-tab";
import { presentSessionTitle } from "@/lib/session-title-presentation";
import { isProjectDefaultView, PROJECT_TASKS_ACTION } from "@/lib/workbench-panel-actions";
import { presentWorkbenchPanelTabTitle } from "@/lib/workbench-panel-tab-title";
import type { IntlShape } from "@/lib/i18n";
import { defineMessages, getIntl, useIntl } from "@/lib/i18n";
import { PluginAppLogo } from "@/features/plugins/view/plugin-logo";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  lazy,
  type ComponentProps,
  type ComponentType,
  type MutableRefObject,
} from "react";
import { ApplicationSurface, lazySurface } from "@/bootstrap/application-surface";
import {
  AutomationsIcon,
  SidePanelSideChatIcon,
  SidePanelTerminalIcon,
  ComposerPlanModeIcon,
  PluginsIcon,
  ImageEditorTabIcon,
} from "@/components/shared/icons";
import { restoreNormalizedImageEditorOptions } from "@/lib/content-image";
import { UserAttachmentImageEditorSurface } from "@/features/user-attachment-image-editor";
import {
  SubagentAvatar,
  SubagentGlyphIcon,
} from "@/features/local-conversation/view/shared/subagent-avatar";
import { resolveFileResourceIcon } from "@/components/shared/file-resource-icon";
import { getWorkspaceFileDomTabId } from "@/features/workspace-files";
import {
  makePageTitleResourceKey,
  type PageTitleProjectionStore,
} from "@/lib/page-title-projection-store";
import { getPanelNewTabAction } from "@/lib/workbench-panel-actions";
import { omitRecordKey } from "@/lib/utils";
import { terminalSessionStore } from "@/lib/terminal-session-store";
import type { WorkbenchPanelController } from "@/lib/use-workbench-panel-controller";
import type { useWorkbenchPanelCommandRouter } from "@/lib/use-workbench-panel-command-router";
import type { useWorkbenchPanelLifecycle } from "@/lib/use-workbench-panel-lifecycle";
import type { useWorkbenchPanelOpeners } from "@/lib/use-workbench-panel-openers";
import type { useWorkbenchSessionCommands } from "@/lib/use-workbench-session-commands";
import {
  collectPanelPresentedPageIds,
  shouldExpandImageEditorPanelForViewChange,
  type SessionPanelRenderModel,
} from "@/lib/workbench-panel-projection";
import { makeWorkbenchSessionPanelSlotKey } from "@/lib/workbench-panel-slot-key";
import {
  getPanelTabPlacement,
  isAutomationPanelTab,
  isBackgroundAgentPanelTab,
  isImageEditorPanelTab,
  isMcpAppPanelTab,
  isPanelTabClosable,
  isPlanPanelTab,
  isProcessOutputPanelTab,
  isSideChatPanelTab,
  isSubagentsPanelTab,
  isTransientPanelTab,
  updateImageEditorPanelTabTitle,
  updateSideChatPanelTabTitle,
  type ProjectSessionRenderableTab,
} from "@/lib/workbench-panel-tab-model";
import type { WorkbenchSessionRenderProjection } from "@/lib/workbench-session-presentation";
import type { Automation, PanelId, Project, WorkbenchTabProjection } from "@/lib/types";
import {
  makeBrowserSidebarTabKey,
  type BrowserSidebarTabSnapshot,
} from "../../../shared/browser-sidebar";
import { listWorkbenchPanelLeaves } from "../../../shared/workbench-panel-layout";
import type { AppShellTabItem } from "./app-shell-tabs";
import { resolveContentTabLocation, useContentTabLocations } from "./content-tab-location";
import { projectContentRoute } from "../../../shared/content-routing-context";
import { buildAutomationsPath } from "@/lib/workbench-automations-routes";
import { WorkbenchTabProjectionPanel } from "./workbench-panel-surface";
import { McpAppSessionTab, ProcessOutputPanelTabView } from "./workbench-runtime-panel-surfaces";
import { PlanSidePanelTab } from "./plan-side-panel-tab";
import type { PanelTabPresentationRegistry } from "./panel-tab-presentation-registry";
import { ReviewRouteOpenAdapter } from "./workbench-review-route-adapter";
import { SideChatLoadingPanel } from "./workbench-side-chat-panels";
import { toast } from "@/components/ui/toast";
import { useQueryClient } from "@tanstack/react-query";
import { appScope, useScopeHandle } from "@/lib/maitai";
import { openModal } from "@/lib/modal-registry";
import { queryKeys } from "@/lib/query-keys";
import { workspaceSessionCommands } from "@/lib/workspace-catalog-commands";
import { RenameChatDialog } from "./rename-chat-dialog";
import { agentRuntimeRuntime } from "@/lib/agent-runtime-runtime";
import { createUuidV7 } from "../../../shared/uuid-v7";
import { AgentsTabIcon } from "@/features/agents/agents-surface";
import { WorkbenchAgentsSurface } from "./workbench-agents-surface";
import { SideChatTabIcon } from "./side-chat-tab-icon";
import type { SideChatPanelTab } from "@/lib/workbench-panel-tab-model";

// A working Agent can keep its conversation current before anyone opens its panel.
const loadAgentPanels = () => import("./workbench-auxiliary-conversation-panels");
const BackgroundAgentSessionTab = lazySurface(
  async () => (await loadAgentPanels()).BackgroundAgentSessionTab,
  { resetKey: ({ tab }) => tab.id },
);
const SideChatSessionTab = lazySurface(async () => (await loadAgentPanels()).SideChatSessionTab, {
  resetKey: ({ tab }) => tab.id,
});
const SideChatSurfacePanel = lazySurface(
  async () => (await import("./workbench-side-chat-surface")).SideChatSurfacePanel,
  {
    resetKey: ({ sideChatSessionId }) => sideChatSessionId,
    fallback: ({ title }) => <SideChatLoadingPanel title={title} />,
  },
);
const SubagentsPanelSessionTab = lazySurface(
  async () => (await loadAgentPanels()).SubagentsPanelSessionTab,
  { resetKey: ({ tab }) => tab.id },
);

const AutomationSidePanel = lazy(async () => ({
  default: (await import("@/features/automations/automation-side-panel")).AutomationSidePanel,
}));

type ProjectSession = WorkbenchSessionRenderProjection;
type SurfaceProps = ComponentProps<typeof WorkbenchTabProjectionPanel>;
type PanelLifecycle = Pick<
  ReturnType<typeof useWorkbenchPanelLifecycle>,
  "closeEphemeralPanelTab" | "closeTab" | "updateActivePanel" | "pinPreviewTab"
>;
type PanelOpeners = Pick<
  ReturnType<typeof useWorkbenchPanelOpeners>,
  | "openCanvasStage"
  | "openMcpAppSidePanel"
  | "openPageTab"
  | "openPageFileTab"
  | "openWorkspaceFileTab"
  | "recreateSideChatPanelTab"
  | "retrySideChatCreation"
>;
type SessionCommands = Pick<
  ReturnType<typeof useWorkbenchSessionCommands>,
  | "activateReviewTab"
  | "createManualTab"
  | "ensureDefaultDraftSessionForProject"
  | "openPageInNewChat"
  | "openProjectSessionById"
  | "openLinkedChat"
  | "linkPageToChat"
  | "handOffPageToChat"
  | "resolveChatSessionForThread"
  | "openAttachedThreadSession"
  | "openAttachedThreadSessionById"
  | "sendPageToChat"
  | "openSubagentsPanelTab"
  | "openTurnDiffFileInSidePanel"
  | "startNewChatWithPrompt"
  | "addToChatComposer"
>;
type PanelCommands = Pick<
  ReturnType<typeof useWorkbenchPanelCommandRouter>,
  "createBrowserTabToRight" | "reloadBrowserTab"
>;

export type PanelGroupTabsByPanel = Record<
  PanelId,
  {
    itemsByLeafId: Record<string, AppShellTabItem[]>;
    activeTabIdsByLeafId: Record<string, string | null>;
  }
>;

interface WorkbenchPanelProjectionInput {
  readonly activeRenderSession: ProjectSession | null;
  readonly activeSessionPanelModel: SessionPanelRenderModel | null;
  readonly projects: Project[];
  readonly taskProject: Project | null;
  readonly pageStageRelatedChatCandidates: SurfaceProps["relatedChatCandidates"];
  readonly pageTitleStore: PageTitleProjectionStore;
  /** The Space Library, whose Pages a Session can also present. */
  readonly currentLibraryId: string | null;
  readonly panelTabPresentationRegistry: PanelTabPresentationRegistry;
  readonly panelTabPresentationControllerKeysRef: MutableRefObject<Set<string>>;
  readonly panelGroupTabsRef: MutableRefObject<PanelGroupTabsByPanel>;
  readonly terminalSessionVersion: number;
  readonly browserTabSnapshotByKey: ReadonlyMap<string, BrowserSidebarTabSnapshot>;
  readonly lifecycle: PanelLifecycle;
  readonly openers: PanelOpeners;
  readonly sessionCommands: SessionCommands;
  readonly panelCommands: PanelCommands;
  readonly controller: WorkbenchPanelController;
  readonly surface: Pick<
    SurfaceProps,
    | "activeSearchQuery"
    | "browserViewScopeId"
    | "onOpenBrowserSettings"
    | "onOpenLibraryTarget"
    | "onOpenPageInNewWindow"
    | "windowSessionId"
    | "onLeavePageStage"
    | "pageStageCloseRef"
    | "pageStagePersistRef"
    | "pageStageSessionSnapshotRef"
    | "searchByProject"
    | "setSearchQuery"
    | "taskSearchOpenTick"
    | "onSearchInFiles"
    | "onOpenPluginFile"
    | "onOpenPageApp"
    | "onOpenPlugins"
    | "renderCustomizeItem"
  >;
  readonly conversation: {
    readonly composerEnterBehavior: ComponentProps<
      typeof SideChatSessionTab
    >["composerEnterBehavior"];
    readonly threadQueueFollowUpsEnabled: boolean;
    readonly onOpenHooksSettings: ComponentProps<typeof SideChatSessionTab>["onOpenHooksSettings"];
    readonly onQueueingEnabledChange: ComponentProps<
      typeof SideChatSessionTab
    >["onQueueingEnabledChange"];
    readonly onRefreshSessions: ComponentProps<typeof SideChatSessionTab>["onRefreshSessions"];
  };
  readonly automation: {
    readonly chats: ComponentProps<typeof AutomationSidePanel>["chats"];
    readonly onOpenAutomations: (path: string) => void;
    readonly onOpenLocalEnvironmentsSettings: ComponentProps<
      typeof AutomationSidePanel
    >["onOpenLocalEnvironmentsSettings"];
  };
  readonly onOpenPageStageHistoryModal: SurfaceProps["onOpenPageStageHistoryModal"];
  readonly openWebLink?: import("@/lib/link-opening").LinkRouter["openLink"];
  readonly onUpdateSessionViewTab: SurfaceProps["onUpdateTab"];
  readonly onOpenAgentsChat: (sessionId: string) => void;
}

const sideChatDeleteMessages = defineMessages({
  title: {
    id: "workbench.useWorkbenchPanelProjection.deleteSideChatTitle",
    defaultMessage: "Delete side chat?",
  },
  description: {
    id: "workbench.useWorkbenchPanelProjection.deleteSideChatDescription",
    defaultMessage: "Its messages are deleted permanently.",
  },
  confirmLabel: {
    id: "workbench.useWorkbenchPanelProjection.deleteConfirm",
    defaultMessage: "Delete",
  },
});

function getTabIcon(
  kind: WorkbenchTabProjection["kind"],
): ComponentType<{ className?: string }> | undefined {
  if (kind === "github_thread") return undefined;
  if (kind === "plugin_app") return PluginsIcon;
  if (kind === "image_editor") return ImageEditorTabIcon;
  if (isWorkbenchCustomizeItemKind(kind)) return WORKBENCH_CUSTOMIZE_TAB_ICONS[kind];
  if (kind === "page_file") return resolveFileResourceIcon();
  return getPanelNewTabAction(kind).Icon;
}

function createBackgroundAgentTabIcon(threadId: string): ComponentType<{ className?: string }> {
  function BackgroundAgentTabIcon({ className }: { className?: string }) {
    return <SubagentAvatar seed={threadId} className={className} />;
  }

  return BackgroundAgentTabIcon;
}

function resolveTerminalTabIndex(session: ProjectSession, tab: WorkbenchTabProjection): number {
  const index = session.tabs
    .filter((candidate) => candidate.kind === "terminal")
    .findIndex((candidate) => candidate.id === tab.id);
  return index >= 0 ? index + 1 : 1;
}

/** A terminal title is addressed by the external-store revision observed by React. */
function readTerminalTabTitle(
  revision: number,
  terminalSessionId: string,
  fallbackTitle: string,
  terminalIndex: number,
  intl: IntlShape,
): string {
  // React retries a torn observation before commit; retain the durable title meanwhile.
  if (terminalSessionStore.getVersion() !== revision) return fallbackTitle;
  return terminalSessionStore.resolveTitle(terminalSessionId, fallbackTitle, terminalIndex, intl);
}

/**
 * Projects panel state and commands into host-ready tab descriptors.
 *
 * This Adapter is the only Workbench module that knows which React surface,
 * icon, context menu, and runtime command belongs to each renderable tab kind.
 */
export function useWorkbenchPanelProjection({
  activeRenderSession,
  activeSessionPanelModel,
  projects,
  taskProject,
  pageStageRelatedChatCandidates,
  pageTitleStore,
  currentLibraryId,
  panelTabPresentationRegistry,
  panelTabPresentationControllerKeysRef,
  panelGroupTabsRef,
  terminalSessionVersion,
  browserTabSnapshotByKey,
  lifecycle,
  openers,
  sessionCommands,
  panelCommands,
  controller,
  surface,
  conversation,
  automation,
  onOpenPageStageHistoryModal,
  onUpdateSessionViewTab,
  openWebLink,
  onOpenAgentsChat,
}: WorkbenchPanelProjectionInput) {
  const intl = useIntl();
  const appHandle = useScopeHandle(appScope);
  const queryClient = useQueryClient();
  const { closeEphemeralPanelTab, closeTab, updateActivePanel, pinPreviewTab } = lifecycle;
  const {
    openCanvasStage,
    openMcpAppSidePanel,
    openPageTab,
    openPageFileTab,
    openWorkspaceFileTab,
    recreateSideChatPanelTab,
    retrySideChatCreation,
  } = openers;
  const {
    activateReviewTab,
    createManualTab,
    ensureDefaultDraftSessionForProject,
    openPageInNewChat,
    openProjectSessionById,
    openLinkedChat,
    linkPageToChat,
    handOffPageToChat,
    resolveChatSessionForThread,
    openAttachedThreadSession,
    openAttachedThreadSessionById,
    sendPageToChat,
    openSubagentsPanelTab,
    openTurnDiffFileInSidePanel,
    startNewChatWithPrompt,
    addToChatComposer,
  } = sessionCommands;
  const { createBrowserTabToRight, reloadBrowserTab } = panelCommands;
  const {
    composerEnterBehavior,
    threadQueueFollowUpsEnabled,
    onOpenHooksSettings,
    onQueueingEnabledChange,
    onRefreshSessions,
  } = conversation;
  const { chats: automationChats, onOpenAutomations, onOpenLocalEnvironmentsSettings } = automation;

  const isSideChatSessionCreated = (sideChatSessionId: string) => {
    const status = controller.sideChatCreations[sideChatSessionId]?.status;
    return status !== "creating" && status !== "failed";
  };
  // The side chat's Session keeps the title; its tab shows it.
  const renameSideChat = (tabId: string, sideChatSessionId: string, title: string) =>
    openModal(appHandle, RenameChatDialog, {
      initialValue: title,
      requireNonEmpty: true,
      onSave: (nextTitle) =>
        void workspaceSessionCommands
          .rename(sideChatSessionId, { title: nextTitle.trim() })
          .then(({ value: renamed }) => {
            // A side chat stays out of the chat lists, so only its own detail is updated.
            queryClient.setQueryData(queryKeys.projectSessions.detail(renamed.id), renamed);
            onUpdateSessionViewTab(tabId, { title: renamed.displayTitle });
          })
          .catch(() => {
            toast.danger(
              getIntl().formatMessage({
                id: "workbench.useWorkbenchPanelProjection.renameSideChatFailed",
                defaultMessage: "Failed to rename side chat",
              }),
              { id: `side-chat-rename:${sideChatSessionId}` },
            );
          }),
    });

  // The side chat becomes an ordinary chat in place; its tab gives way to the chat itself.
  const openSideChatAsChat = async (tabId: string, sideChatSessionId: string) => {
    try {
      await agentRuntimeRuntime.promoteSideChat({
        sessionId: sideChatSessionId,
        requestId: createUuidV7(),
      });
      await closeTab(tabId);
      await openProjectSessionById(sideChatSessionId);
    } catch (cause) {
      toast.danger(
        cause instanceof Error && cause.message
          ? cause.message
          : getIntl().formatMessage({
              id: "workbench.useWorkbenchPanelProjection.openSideChatAsChatFailed",
              defaultMessage: "Couldn’t open the side chat as a chat",
            }),
        { id: `side-chat-promote:${sideChatSessionId}` },
      );
    }
  };

  const deleteSideChat = async (tabId: string, sideChatSessionId: string) => {
    try {
      const result = await agentRuntimeRuntime.deleteSideChat({
        sessionId: sideChatSessionId,
        requestId: createUuidV7(),
      });
      if (result.deleted) forgetStoredSession(sideChatSessionId);
    } catch {
      toast.danger(
        getIntl().formatMessage({
          id: "workbench.useWorkbenchPanelProjection.deleteSideChatFailed",
          defaultMessage: "Failed to delete side chat",
        }),
        { id: `side-chat-delete:${sideChatSessionId}` },
      );
      return;
    }
    await closeTab(tabId);
  };

  const presentedPageIds = useMemo<ReadonlySet<string>>(() => {
    if (!activeRenderSession || !activeSessionPanelModel) return new Set();
    return collectPanelPresentedPageIds(activeRenderSession, activeSessionPanelModel);
  }, [activeRenderSession, activeSessionPanelModel]);

  const locatedTabs = useMemo(
    () =>
      activeSessionPanelModel
        ? (["right", "bottom"] as const).flatMap((panelId) =>
            Object.values(activeSessionPanelModel.renderableTabsByPanelLeaf[panelId]).flatMap(
              (tabs) => tabs.flatMap((tab) => (isTransientPanelTab(tab) ? [] : [tab])),
            ),
          )
        : [],
    [activeSessionPanelModel],
  );
  const contentTabLocationOf = useContentTabLocations(locatedTabs, projects);

  const buildPanelGroupTabsForSession = (
    session: ProjectSession,
    model: SessionPanelRenderModel,
  ): PanelGroupTabsByPanel => {
    const makeItem = (tab: ProjectSessionRenderableTab): AppShellTabItem => {
      const transientPanelTab = isTransientPanelTab(tab);
      const durableImageEditorTab = !transientPanelTab && tab.kind === "image_editor";
      const snapshot =
        !transientPanelTab && tab.kind === "terminal" && "terminalSessionId" in tab.config
          ? readTerminalTabTitle(
              terminalSessionVersion,
              tab.config.terminalSessionId,
              tab.title,
              resolveTerminalTabIndex(session, tab),
              intl,
            )
          : tab.title;
      const browserTabSnapshot =
        !transientPanelTab && tab.kind === "browser"
          ? browserTabSnapshotByKey.get(
              makeBrowserSidebarTabKey({
                browserConversationId: session.id,
                browserViewScopeId: surface.browserViewScopeId,
                browserTabId: tab.browserTabId,
              }),
            )
          : undefined;
      const title = transientPanelTab
        ? isSideChatPanelTab(tab)
          ? presentSessionTitle(snapshot, intl)
          : snapshot
        : presentWorkbenchPanelTabTitle(tab, snapshot, intl, { taskProject });
      const pageStageLibraryId = currentLibraryId;
      const pageStageTitleSource =
        !transientPanelTab && tab.kind === "page_stage" && pageStageLibraryId
          ? pageTitleStore.createSource(
              makePageTitleResourceKey(pageStageLibraryId, tab.config.pageId),
              title,
              intl,
            )
          : undefined;
      const locationChrome = transientPanelTab
        ? {}
        : resolveContentTabLocation(
            tab,
            {
              projects,
              home: session.projectId ? projectContentRoute(session.projectId) : null,
              location: contentTabLocationOf(tab),
            },
            intl,
          );
      const githubChrome =
        !transientPanelTab && tab.kind === "github_thread"
          ? gitHubThreadTabChrome({ config: tab.config, titleSnapshot: title }, intl, openWebLink)
          : undefined;
      const browserChrome =
        !transientPanelTab && tab.kind === "browser"
          ? browserTabChrome({ page: browserTabSnapshot, faviconUrl: tab.config.faviconUrl }, intl)
          : undefined;
      const taskIcon =
        !transientPanelTab &&
        tab.kind === "db_view" &&
        isProjectDefaultView(tab.config, taskProject)
          ? PROJECT_TASKS_ACTION.Icon
          : null;
      const filesIcon =
        !transientPanelTab && tab.kind === "files"
          ? resolveFileResourceIcon("path" in tab.config ? tab.config.path : undefined)
          : !transientPanelTab && tab.kind === "page_file"
            ? resolveFileResourceIcon(tab.config.logicalPath ?? tab.config.titleSnapshot)
            : null;
      return {
        id: tab.id,
        domTabId:
          !transientPanelTab && tab.kind === "review"
            ? "diff"
            : !transientPanelTab && tab.kind === "files" && "path" in tab.config
              ? getWorkspaceFileDomTabId(
                  "hostId" in tab.config ? tab.config.hostId : "local",
                  tab.config.path,
                )
              : undefined,
        title,
        titleSource: pageStageTitleSource,
        ...(isImageEditorPanelTab(tab)
          ? { tooltip: tab.tooltip }
          : durableImageEditorTab
            ? { tooltip: tab.config.tooltip }
            : locationChrome),
        icon: isSideChatPanelTab(tab)
          ? SidePanelSideChatIcon
          : isMcpAppPanelTab(tab)
            ? PluginsIcon
            : isPlanPanelTab(tab)
              ? ComposerPlanModeIcon
              : isAutomationPanelTab(tab)
                ? AutomationsIcon
                : isBackgroundAgentPanelTab(tab)
                  ? createBackgroundAgentTabIcon(tab.threadId)
                  : isSubagentsPanelTab(tab)
                    ? SubagentGlyphIcon
                    : isProcessOutputPanelTab(tab)
                      ? SidePanelTerminalIcon
                      : isImageEditorPanelTab(tab)
                        ? ImageEditorTabIcon
                        : durableImageEditorTab
                          ? ImageEditorTabIcon
                          : (taskIcon ?? filesIcon ?? getTabIcon(tab.kind)),
        iconElement: isSideChatPanelTab(tab) ? (
          <SideChatTabIcon sessionId={null} />
        ) : !transientPanelTab && tab.kind === "agents" ? (
          <AgentsTabIcon scope={tab.config} className="icon-xs" />
        ) : !transientPanelTab && tab.kind === "side_chat" ? (
          <SideChatTabIcon sessionId={tab.config.sessionId} />
        ) : !transientPanelTab && tab.kind === "plugin_app" ? (
          <PluginAppLogo presentation={tab.config.presentation} className="icon-xs" />
        ) : (
          browserChrome?.iconElement
        ),
        status: browserChrome?.status,
        closable: isPanelTabClosable(tab),
        preview: isImageEditorPanelTab(tab)
          ? tab.preview
          : transientPanelTab
            ? undefined
            : tab.preview,
        pinBehavior: isImageEditorPanelTab(tab) ? tab.pinBehavior : undefined,
        placement: getPanelTabPlacement(tab),
        contextMenuItems:
          githubChrome?.contextMenuItems ??
          (browserChrome && !transientPanelTab && tab.kind === "browser"
            ? [
                {
                  id: "browser-new-tab-right",
                  label: intl.formatMessage({
                    id: "workbench.useWorkbenchPanelProjection.newTabRight",
                    defaultMessage: "New tab to the right",
                  }),
                  iconKey: "newTab",
                  onSelect: () => void createBrowserTabToRight(tab, false),
                },
                {
                  id: "browser-reload",
                  label: intl.formatMessage({
                    id: "workbench.useWorkbenchPanelProjection.reload",
                    defaultMessage: "Reload",
                  }),
                  iconKey: "reload",
                  onSelect: () => reloadBrowserTab(tab),
                },
                {
                  id: "browser-duplicate",
                  label: intl.formatMessage({
                    id: "workbench.useWorkbenchPanelProjection.duplicate",
                    defaultMessage: "Duplicate",
                  }),
                  iconKey: "duplicate",
                  onSelect: () => void createBrowserTabToRight(tab, true),
                },
                browserChrome.muteItem,
              ]
            : !transientPanelTab && tab.kind === "terminal" && "terminalSessionId" in tab.config
              ? [
                  {
                    id: "terminal-kill",
                    label: intl.formatMessage({
                      id: "workbench.useWorkbenchPanelProjection.killTerminal",
                      defaultMessage: "Kill terminal",
                    }),
                    iconKey: "trash",
                    tone: "destructive",
                    onSelect: () => {
                      terminalSessionStore.kill(tab.config.terminalSessionId);
                    },
                  },
                ]
              : !transientPanelTab && tab.kind === "side_chat"
                ? [
                    // Its Session exists once creation succeeds.
                    ...(isSideChatSessionCreated(tab.config.sessionId)
                      ? [
                          {
                            id: "side-chat-rename",
                            label: intl.formatMessage({
                              id: "workbench.useWorkbenchPanelProjection.renameSideChat",
                              defaultMessage: "Rename",
                            }),
                            iconKey: "rename" as const,
                            onSelect: () => renameSideChat(tab.id, tab.config.sessionId, title),
                          },
                          {
                            id: "side-chat-open-as-chat",
                            label: intl.formatMessage({
                              id: "workbench.useWorkbenchPanelProjection.openSideChatAsChat",
                              defaultMessage: "Open as chat",
                            }),
                            iconKey: "openIn" as const,
                            onSelect: () => void openSideChatAsChat(tab.id, tab.config.sessionId),
                          },
                        ]
                      : []),
                    {
                      id: "side-chat-delete",
                      label: intl.formatMessage({
                        id: "workbench.useWorkbenchPanelProjection.deleteSideChat",
                        defaultMessage: "Delete side chat",
                      }),
                      iconKey: "trash",
                      tone: "destructive",
                      confirmation: {
                        title: intl.formatMessage(sideChatDeleteMessages.title),
                        description: intl.formatMessage(sideChatDeleteMessages.description),
                        confirmLabel: intl.formatMessage(sideChatDeleteMessages.confirmLabel),
                      },
                      onSelect: () => void deleteSideChat(tab.id, tab.config.sessionId),
                    },
                  ]
                : undefined),
        location: githubChrome?.location ?? locationChrome.location,
        renderPresentation: githubChrome?.renderPresentation,
        renderPanel: (_closeTab, panelContext) => {
          if (isSideChatPanelTab(tab)) {
            const updateSideChatTabs = (update: (tabs: SideChatPanelTab[]) => SideChatPanelTab[]) =>
              controller.updateSideChatTabsBySession((current) => {
                const tabs = current[tab.sessionId];
                if (!tabs) return current;
                const updated = update(tabs);
                return updated === tabs ? current : { ...current, [tab.sessionId]: updated };
              });
            return (
              <ReviewRouteOpenAdapter activateReviewTab={activateReviewTab}>
                {({ onOpenTurnDiffReview }) => (
                  <SideChatSessionTab
                    key={`${session.id}:${tab.id}`}
                    tab={tab}
                    onTitleChange={(title) =>
                      updateSideChatTabs((tabs) => updateSideChatPanelTabTitle(tabs, tab.id, title))
                    }
                    activeSession={session}
                    projects={projects}
                    onRefreshSessions={onRefreshSessions}
                    onRecreateSideChat={() => void recreateSideChatPanelTab(tab.id)}
                    onOpenMcpAppSidePanel={openMcpAppSidePanel}
                    onOpenHooksSettings={onOpenHooksSettings}
                    onStartNewChatWithPrompt={startNewChatWithPrompt}
                    threadQueueFollowUpsEnabled={threadQueueFollowUpsEnabled}
                    composerEnterBehavior={composerEnterBehavior}
                    onQueueingEnabledChange={onQueueingEnabledChange}
                    onOpenThread={openAttachedThreadSession}
                    onOpenTurnDiffReview={onOpenTurnDiffReview}
                    onOpenTurnDiffFileInSidePanel={openTurnDiffFileInSidePanel}
                    turnDiffHoverPreviewDisabled={model.sidePanelOpen}
                  />
                )}
              </ReviewRouteOpenAdapter>
            );
          }
          if (isMcpAppPanelTab(tab)) {
            return <McpAppSessionTab key={`${session.id}:${tab.id}:${tab.stateKey}`} tab={tab} />;
          }
          if (isPlanPanelTab(tab)) {
            return (
              <PlanSidePanelTab
                key={`${session.id}:${tab.id}:${tab.stateKey}`}
                content={tab.content}
                cwd={tab.cwd}
              />
            );
          }
          if (isAutomationPanelTab(tab)) {
            return (
              <ApplicationSurface key={`${session.id}:${tab.id}:${tab.stateKey}`} resetKey={null}>
                <AutomationSidePanel
                  sessionId={tab.sessionId}
                  tabId={tab.id}
                  stateKey={tab.stateKey}
                  automationId={tab.automationId}
                  createInput={tab.createInput}
                  mode={tab.mode}
                  projects={projects}
                  chats={automationChats}
                  title={tab.title}
                  updateInput={tab.updateInput}
                  onClose={() => {
                    void closeEphemeralPanelTab(tab.panelId, tab.id);
                  }}
                  onOpenInAutomations={(automationId) => {
                    onOpenAutomations(buildAutomationsPath({ automationId }));
                  }}
                  onOpenLocalEnvironmentsSettings={onOpenLocalEnvironmentsSettings}
                  onSaved={(automationValue: Automation) => {
                    controller.updateAutomationTabsBySession((current) => {
                      const tabs = current[session.id] ?? [];
                      return {
                        ...current,
                        [session.id]: tabs.map((candidate) =>
                          candidate.id === tab.id
                            ? {
                                ...candidate,
                                automationId: automationValue.id,
                                createInput: null,
                                mode: "open",
                                title: automationValue.name,
                                updateInput: null,
                                stateKey: candidate.stateKey + 1,
                              }
                            : candidate,
                        ),
                      };
                    });
                  }}
                  onTitleChange={(titleValue) => {
                    controller.updateAutomationTabsBySession((current) => {
                      const tabs = current[session.id] ?? [];
                      return {
                        ...current,
                        [session.id]: tabs.map((candidate) =>
                          candidate.id === tab.id ? { ...candidate, title: titleValue } : candidate,
                        ),
                      };
                    });
                  }}
                />
              </ApplicationSurface>
            );
          }
          if (isProcessOutputPanelTab(tab)) {
            return (
              <ProcessOutputPanelTabView
                key={`${session.id}:${tab.id}:${tab.stateKey}`}
                tab={tab}
              />
            );
          }
          if (isImageEditorPanelTab(tab)) {
            return (
              <UserAttachmentImageEditorSurface
                tab={{ sessionId: session.id, id: tab.id }}
                key={`${session.id}:${tab.id}:${tab.stateKey}`}
                fullWidth={model.rightPanelFullWidth}
                options={tab.options}
                onStateChange={(state) => {
                  if (
                    shouldExpandImageEditorPanelForViewChange({
                      panelIsFullWidth: model.rightPanelFullWidth,
                      previousView: tab.options.initialView,
                      view: state.view,
                    })
                  ) {
                    void updateActivePanel("right", {
                      size: {
                        ...model.rightPanel.size,
                        fullWidth: true,
                      },
                    });
                  }
                  controller.updateImageEditorTabsBySession((current) => {
                    const tabs = current[session.id] ?? [];
                    let changed = false;
                    const nextTabs = tabs.map((candidate) => {
                      if (candidate.id !== tab.id) return candidate;
                      if (
                        candidate.options.initialImageId === state.activeImageId &&
                        candidate.options.initialPlaygroundTool === state.playgroundTool &&
                        candidate.options.initialView === state.view
                      )
                        return candidate;
                      changed = true;
                      return {
                        ...candidate,
                        options: {
                          ...candidate.options,
                          initialImageId: state.activeImageId,
                          initialPlaygroundTool: state.playgroundTool,
                          initialView: state.view,
                        },
                      };
                    });
                    return changed ? { ...current, [session.id]: nextTabs } : current;
                  });
                }}
                onTitleChange={(nextTitle: string) => {
                  const title = nextTitle.trim() || tab.options.title;
                  controller.updateImageEditorTabsBySession((current) => {
                    const tabs = current[session.id] ?? [];
                    const nextTabs = updateImageEditorPanelTabTitle(tabs, tab.id, title);
                    return nextTabs.some((candidate, index) => candidate !== tabs[index])
                      ? { ...current, [session.id]: nextTabs }
                      : current;
                  });
                }}
              />
            );
          }
          if (durableImageEditorTab) {
            return (
              <UserAttachmentImageEditorSurface
                tab={{ sessionId: session.id, id: tab.id }}
                key={`${session.id}:${tab.id}:${tab.stateKey}`}
                fullWidth={model.rightPanelFullWidth}
                options={restoreNormalizedImageEditorOptions(tab.config, tab.title)}
                onStateChange={(state) => {
                  if (
                    shouldExpandImageEditorPanelForViewChange({
                      panelIsFullWidth: model.rightPanelFullWidth,
                      previousView: tab.config.initialView,
                      view: state.view,
                    })
                  ) {
                    void updateActivePanel("right", {
                      size: {
                        ...model.rightPanel.size,
                        fullWidth: true,
                      },
                    });
                  }
                  if (
                    tab.config.initialImageId === state.activeImageId &&
                    tab.config.initialPlaygroundTool === state.playgroundTool &&
                    tab.config.initialView === state.view
                  )
                    return;
                  onUpdateSessionViewTab(tab.id, {
                    config: {
                      ...tab.config,
                      initialImageId: state.activeImageId,
                      initialPlaygroundTool: state.playgroundTool,
                      initialView: state.view,
                    },
                  });
                }}
                onTitleChange={(nextTitle: string) => {
                  const title = nextTitle.trim() || tab.title;
                  if (title === tab.title) return;
                  onUpdateSessionViewTab(tab.id, { title });
                }}
              />
            );
          }
          if (isSubagentsPanelTab(tab)) {
            return (
              <ReviewRouteOpenAdapter activateReviewTab={activateReviewTab}>
                {({ onOpenTurnDiffReview }) => (
                  <SubagentsPanelSessionTab
                    key={`${session.id}:${tab.id}:${tab.stateKey}`}
                    tab={tab}
                    activeSession={session}
                    projects={projects}
                    onRefreshSessions={onRefreshSessions}
                    onOpenMcpAppSidePanel={openMcpAppSidePanel}
                    onOpenHooksSettings={onOpenHooksSettings}
                    onStartNewChatWithPrompt={startNewChatWithPrompt}
                    threadQueueFollowUpsEnabled={threadQueueFollowUpsEnabled}
                    composerEnterBehavior={composerEnterBehavior}
                    onQueueingEnabledChange={onQueueingEnabledChange}
                    onOpenThread={openAttachedThreadSession}
                    onRouteSubagent={(subagent) =>
                      openSubagentsPanelTab(tab.rootThreadId, subagent)
                    }
                    onOpenTurnDiffReview={onOpenTurnDiffReview}
                    onOpenTurnDiffFileInSidePanel={openTurnDiffFileInSidePanel}
                    turnDiffHoverPreviewDisabled={model.sidePanelOpen}
                  />
                )}
              </ReviewRouteOpenAdapter>
            );
          }
          if (isBackgroundAgentPanelTab(tab)) {
            return (
              <ReviewRouteOpenAdapter activateReviewTab={activateReviewTab}>
                {({ onOpenTurnDiffReview }) => (
                  <BackgroundAgentSessionTab
                    key={`${session.id}:${tab.id}:${tab.stateKey}`}
                    tab={tab}
                    activeSession={session}
                    projects={projects}
                    onRefreshSessions={onRefreshSessions}
                    onOpenMcpAppSidePanel={openMcpAppSidePanel}
                    onOpenHooksSettings={onOpenHooksSettings}
                    onStartNewChatWithPrompt={startNewChatWithPrompt}
                    threadQueueFollowUpsEnabled={threadQueueFollowUpsEnabled}
                    composerEnterBehavior={composerEnterBehavior}
                    onQueueingEnabledChange={onQueueingEnabledChange}
                    onOpenThread={openAttachedThreadSession}
                    onOpenTurnDiffReview={onOpenTurnDiffReview}
                    onOpenTurnDiffFileInSidePanel={openTurnDiffFileInSidePanel}
                    turnDiffHoverPreviewDisabled={model.sidePanelOpen}
                  />
                )}
              </ReviewRouteOpenAdapter>
            );
          }
          if (tab.kind === "github_thread") {
            return (
              <WorkbenchGitHubThreadSurface
                sceneOwner={{ kind: "session", sessionId: session.id }}
                surfaceId={tab.id}
                config={tab.config}
                state={tab.state}
                onAddToChatComposer={(promptInput) =>
                  addToChatComposer({
                    composer: { kind: "session", sessionId: session.id },
                    promptInput,
                  })
                }
              />
            );
          }
          if (tab.kind === "agents") {
            return (
              <WorkbenchAgentsSurface
                scope={tab.config}
                active={
                  panelContext.active &&
                  (tab.panelId === "right" ? model.sidePanelOpen : model.bottomPanelOpen)
                }
                onScopeChange={(config) => onUpdateSessionViewTab(tab.id, { config })}
                onOpenChat={({ sessionId }) => onOpenAgentsChat(sessionId)}
                onOpenThread={openAttachedThreadSession}
              />
            );
          }
          if (tab.kind === "side_chat") {
            const sideChatSessionId = tab.config.sessionId;
            return (
              <ReviewRouteOpenAdapter activateReviewTab={activateReviewTab}>
                {({ onOpenTurnDiffReview }) => (
                  <SideChatSurfacePanel
                    key={`${session.id}:${tab.id}`}
                    sideChatSessionId={sideChatSessionId}
                    sourceSession={session}
                    title={tab.title}
                    creation={controller.sideChatCreations[sideChatSessionId] ?? null}
                    projects={projects}
                    composerEnterBehavior={composerEnterBehavior}
                    turnDiffHoverPreviewDisabled={model.sidePanelOpen}
                    onTitleChange={(title) => {
                      if (title.trim() && title !== tab.title)
                        onUpdateSessionViewTab(tab.id, { title });
                    }}
                    onInitialSubmissionSettled={() =>
                      controller.updateSideChatCreations((current) =>
                        omitRecordKey(current, sideChatSessionId),
                      )
                    }
                    onRetry={() => void retrySideChatCreation(sideChatSessionId)}
                    onClose={() => void closeTab(tab.id)}
                    onRefreshSessions={onRefreshSessions}
                    onOpenThread={openAttachedThreadSession}
                    onOpenTurnDiffReview={onOpenTurnDiffReview}
                    onOpenTurnDiffFileInSidePanel={openTurnDiffFileInSidePanel}
                  />
                )}
              </ReviewRouteOpenAdapter>
            );
          }
          return (
            <WorkbenchTabProjectionPanel
              key={`${session.id}:${tab.id}:${tab.stateKey}`}
              {...surface}
              tab={tab}
              activeSession={session}
              projects={projects}
              relatedChatCandidates={pageStageRelatedChatCandidates}
              presentedPageIds={presentedPageIds}
              onOpenCanvasStage={openCanvasStage}
              onOpenPageFile={openPageFileTab}
              onPinPreviewTab={(panelId, tabId) => void pinPreviewTab(panelId, tabId)}
              onOpenPageTab={openPageTab}
              onOpenPageInNewChat={openPageInNewChat}
              onOpenRelatedChat={openLinkedChat}
              onLinkPageToChat={linkPageToChat}
              onHandOffPageToChat={handOffPageToChat}
              onResolveChatSessionForThread={resolveChatSessionForThread}
              onSendPageToChat={sendPageToChat}
              onOpenFileTab={openWorkspaceFileTab}
              onEnsureDefaultDraftSessionForProject={ensureDefaultDraftSessionForProject}
              onRefreshSessions={onRefreshSessions}
              onCloseTab={closeTab}
              onUpdateTab={onUpdateSessionViewTab}
              onCreateTerminalTab={async (panelId, leafId) => {
                await createManualTab("terminal", panelId, leafId);
              }}
              onActivateReviewTab={activateReviewTab}
              onOpenThread={async (threadId) => {
                await openAttachedThreadSessionById(threadId);
              }}
              onOpenPageStageHistoryModal={onOpenPageStageHistoryModal}
              isMountedPanelTab={panelContext.active}
              isActivePanelTab={
                panelContext.active &&
                (tab.panelId === "right" ? model.sidePanelOpen : model.bottomPanelOpen)
              }
            />
          );
        },
      };
    };

    const buildPanelTabs = (panelId: PanelId) => {
      const panel = session.panels[panelId];
      const leaves = listWorkbenchPanelLeaves(panel.layout);
      const itemsByLeafId: Record<string, AppShellTabItem[]> = {};
      const activeTabIdsByLeafId: Record<string, string | null> = {};

      for (const leaf of leaves) {
        const renderableTabs = model.renderableTabsByPanelLeaf[panelId][leaf.id] ?? [];
        const items = renderableTabs.map(makeItem);
        const presentations = panelTabPresentationRegistry.reconcile(
          makeWorkbenchSessionPanelSlotKey(session.id, panelId, leaf.id),
          items.map((item) => ({
            id: item.id,
            preview: item.preview === true,
          })),
        );
        const presentationIdByTabId = new Map(
          presentations.map((presentation) => [presentation.id, presentation.presentationId]),
        );
        itemsByLeafId[leaf.id] = items.map((item) => ({
          ...item,
          presentationId: presentationIdByTabId.get(item.id),
        }));
        activeTabIdsByLeafId[leaf.id] = model.activeTabIdsByPanelLeaf[panelId][leaf.id] ?? null;
      }

      return { itemsByLeafId, activeTabIdsByLeafId };
    };

    return {
      right: buildPanelTabs("right"),
      bottom: buildPanelTabs("bottom"),
    };
  };

  const panelGroupTabs: PanelGroupTabsByPanel = (() => {
    if (!activeRenderSession || !activeSessionPanelModel) {
      return {
        right: { itemsByLeafId: {}, activeTabIdsByLeafId: {} },
        bottom: { itemsByLeafId: {}, activeTabIdsByLeafId: {} },
      };
    }
    return buildPanelGroupTabsForSession(activeRenderSession, activeSessionPanelModel);
  })();

  useLayoutEffect(() => {
    panelGroupTabsRef.current = panelGroupTabs;
  }, [panelGroupTabs, panelGroupTabsRef]);

  useEffect(() => {
    const nextControllerKeys = new Set<string>();
    if (activeRenderSession) {
      for (const panelId of ["right", "bottom"] as const) {
        for (const leafId of Object.keys(panelGroupTabs[panelId].itemsByLeafId)) {
          nextControllerKeys.add(
            makeWorkbenchSessionPanelSlotKey(activeRenderSession.id, panelId, leafId),
          );
        }
      }
    }
    for (const controllerKey of panelTabPresentationControllerKeysRef.current) {
      if (nextControllerKeys.has(controllerKey)) continue;
      panelTabPresentationRegistry.releaseController(controllerKey);
    }
    panelTabPresentationControllerKeysRef.current = nextControllerKeys;
  }, [
    activeRenderSession,
    panelGroupTabs,
    panelTabPresentationControllerKeysRef,
    panelTabPresentationRegistry,
  ]);

  return {
    panelGroupTabs,
    browserRetentionTabs: activeSessionPanelModel?.browserRetentionTabs ?? [],
    visibleBrowserTabIds: activeSessionPanelModel?.visibleBrowserTabIds ?? new Set<string>(),
  };
}
