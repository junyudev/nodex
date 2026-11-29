import { LibraryImportLauncherProvider } from "@/features/library-import/library-import-launcher";
import { createRightPanelOverlayHost } from "@/features/floating-composer/right-panel-overlay-host";
import { CustomizeItemOpenerContext } from "./customize-item-opener-context";
import { GitHubSettingsNavigationProvider } from "@/lib/github-settings-navigation";
import { WorkbenchGitHubThreadSurface } from "./workbench-github-thread-tab";
import { presentSessionTitle } from "@/lib/session-title-presentation";
import { getIntl, useIntl } from "@/lib/i18n";
import { useWorkbenchChatSearchReveal } from "@/lib/workbench-surface-reveal";
import type { PluginAppBinding } from "../../../shared/agent-plugins/app-binding";
import { localProjectSourceRoots } from "../../../shared/project-sources";
import { isRemoteSpace } from "@/lib/renderer-space";
import { isHostedChat } from "@/lib/hosted-chat";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { requestInboxEntryOpen } from "../../lib/inbox-entry-navigation";
import { readInboxEntry } from "../../lib/inbox-runtime";
import { WorkbenchWorkspaceFrame } from "./workbench-workspace-frame";
import { CONVERSATION_HEADER_CONTROL_CLASS } from "@/lib/workbench-toolbar-control-styles";
import type { CSSProperties } from "react";
import { NodexApplicationMenubar } from "@/components/ui/application-menubar";
import { WORKBENCH_APPLICATION_MENU_HEIGHT_PX } from "../../../shared/workbench-window-chrome";
import { createLinkRouter, desktopLinkOpeningAdapter } from "@/lib/link-opening";
import { LinkOpeningProvider } from "@/lib/web-link-navigation";
import { closeWorkbenchBrowserPage, showWorkbenchBrowserPage } from "./workbench-browser-pages";
import { createWorkbenchLinkPresenter, linkBrowserOwner } from "./workbench-link-opening";
import { resolveRendererTransport } from "@/lib/renderer-transport";
import { composerDraftIntents, type ComposerChatKey } from "@/lib/composer-draft-intents";
import { openWorkbenchSceneFile } from "@/lib/workbench-scene-file-opener";
import { prepareWorkbenchSceneSurfaceClose } from "@/lib/workbench-scene-command-lifecycle";
import type { FileReferenceRouterPort } from "@/lib/file-reference-router";
import { useRegisterFileLocationNavigator } from "@/lib/file-location-navigation";
import { useApplicationPending, useApplicationReady } from "@/bootstrap/application-surface";
import { useFirstRunPresentation } from "@/features/first-run/first-run-state";
import { APP_COMPONENTS_SETTINGS_ANCHOR } from "@/features/app-components/app-components-settings-section";
import { DictationRecordingNavigationContext } from "@/features/dictation/dictation-recording-navigation";
import { subscribeDictationRecordingNavigation } from "@/lib/global-dictation-commands";
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion, type MotionStyle } from "motion/react";
import { BackIcon } from "@/components/shared/icons";
import { useResolvedReducedMotion } from "@/lib/use-reduced-motion";
import { PanelTabPresentationRegistry } from "./panel-tab-presentation-registry";
import { WorkbenchSidebar, type WorkbenchSidebarBodyProps } from "./workbench-sidebar";
import { WorkbenchAppRail } from "./workbench-app-rail";
import { WorkbenchRailFoot } from "./workbench-rail-account-controls";
import { WorkbenchTitlebarProvider } from "./workbench-titlebar-context";
import { WorkspaceFullViewToggle, WorkspaceTabsControl } from "./workspace-tabs-control";
import type { AppShellLeadingTab } from "./app-shell-tabs";
import { chatStatusLabel, ChatStatusIcon } from "@/components/shared/chat-status-icon";
import { useSessionRowStatus } from "@/lib/use-session-execution";
import {
  ThreadStageHeaderSlotContext,
  type ThreadStageHeaderSlot,
} from "@/features/local-conversation/view/thread-stage-header-slot";
import { ThreadSummaryToggleDensityContext } from "@/features/local-conversation/view/summary-panel/thread-summary-panel-toggle";
import {
  WORKBENCH_NAVIGATION_RAIL_WIDTH_PX,
  WORKBENCH_TITLEBAR_HEIGHT_PX,
  resolveWorkbenchSurfaceStyle,
  resolveWorkbenchWorkspaceInsets,
} from "@/lib/workbench-shell-geometry";
import { getWorkbenchPrimaryDestination } from "../../../shared/workbench-layout";
import {
  ALL_HOME_SCOPE,
  homeScopeFilter,
  homeScopeIncludes,
  homeScopeShowsAll,
  resolveHomeScope,
  showInHomeScope,
  type HomeScope,
  type HomeSoloGroup,
} from "../../../shared/home-scope";
import { resolveHomeNewChatProjectId } from "@/lib/home-scope-view";
import { INSIGHTS_ROOT_PATH } from "@/features/insights/insights-routes";
import { SETTLED_CHATS_ROOT_PATH } from "@/features/settled-chats/settled-chats-routes";
import { WorkbenchEmptyRoute, WorkbenchRouteHost } from "./workbench-route-host";
import { inboxScopeProjectId, LIBRARY_INBOX, type InboxScope } from "../../../shared/inbox";
import { readWorkbenchAgentContext } from "@/lib/workbench-agent-context";
import { parseDatabaseId, type DatabaseId } from "../../../shared/database-identities";
import { useInboxCounts, useInboxInvalidation } from "@/features/inbox/use-inbox";
import { useExecutionHoldInvalidation } from "@/lib/execution-holds-runtime";
import { WorkbenchThreadSummaryHeader } from "./workbench-thread-summary-header";
import { ToolbarIconButton, WindowNavigationToolbarButton } from "./workbench-panel-controls";
import { ContentIssuesControl } from "@/components/shared/content-issues-control";
import { useContentHistoryNotices } from "./use-content-history-notices";
import { contentEditIssues, type ContentEditLocation } from "@/lib/content-edit-issues";
import { ContentRecoveryObserver } from "@/features/document-recovery/recovery-entry";
import { WorkbenchPageSurface, type OpenPageTabHandler } from "./workbench-page-stage-panel";
import {
  matchesPageStageHistory,
  type PageStageHistoryModalContext,
} from "@/lib/workbench-page-history";
import {
  HeaderAction,
  HeaderActionProvider,
  HeaderInlineActionRail,
  HeaderShellSlot,
} from "./workbench-header-actions";
import { HistoryPanel } from "./workbench-history-panel";
import { useTerminalSessionStoreVersion } from "@/lib/terminal-session-store";
import {
  beginWorkbenchFocus,
  panelTabFocusTarget,
  inboxEntryFocusTarget,
  inboxFocusTarget,
  type WorkbenchFocusAttempt,
} from "@/lib/workbench-focus-landing";
import { requestTerminalFocus, returnFocusFromPanel } from "@/lib/terminal-focus";
import { createSecureRuntimeId } from "../../../shared/secure-runtime-id";
import { BrowserSidebarHiddenWebviewHosts } from "@/features/browser-sidebar/browser-sidebar-hidden-webview-hosts";
import { browserSidebarRendererWebviewManager } from "@/features/browser-sidebar/browser-sidebar-webview-manager";
import {
  useBrowserSidebarRendererState,
  browserSidebarRendererStateStore,
} from "@/features/browser-sidebar/browser-sidebar-renderer-state-store";
import { updateWorkbenchPageFileConfig } from "@/lib/workbench-page-file-surface-state";
import { orderWorkbenchScenePreview } from "@/lib/workbench-scene-preview";
import { WorkspaceFilesPanel, type WorkspaceFilesTab } from "@/features/workspace-files";
import { ContentSearchWorkbenchRequests } from "@/features/content-search/content-search-context";
import {
  buildAgentSettingsPath,
  buildSettingsAnchorPath,
  buildSettingsPath,
  ENVIRONMENTS_SETTINGS_PATH,
  resolveBrowserSettingsDestination,
} from "./workbench-settings-routes";
import {
  AgentSettingsNavigationProvider,
  type AgentSettingsKind,
} from "@/lib/agent-settings-navigation";
import type { BrowserSettingsDestination } from "./workbench-settings-routes";
import type { SettingsOpenThread } from "./workbench-settings-page-registry";
import {
  buildCodexHooksSettingsPath,
  CODEX_HOOKS_SETTINGS_PATH,
  type CodexHooksSettingsTarget,
} from "@/lib/codex-hooks-route";
import {
  buildAutomationsPath,
  resolveAutomationsRouteState,
} from "@/lib/workbench-automations-routes";
import type {
  LibraryPlacedResourceTarget,
  LibraryRouteTarget,
} from "../../../shared/library-module";
import type { LibraryResourceTarget as ActionableLibraryResourceTarget } from "../library/library-resource-actions";
import { LibraryFilesDialog } from "../library/library-files-dialog";
import {
  ProjectAgentDockLeadingRow,
  ProjectAgentDockUnavailableOverlay,
} from "./project-agent-dock";
import type { OpenPageStageOptions } from "@/components/board/open-page-stage";
import { NodexTooltip, NodexTooltipProvider } from "@/components/ui/tooltip";
import { toast } from "@/components/ui/toast";
import {
  NodexReferenceRouterProvider,
  NodexReferenceSourceProvider,
} from "@/lib/nodex-reference-router";
import { createWorkbenchNodexReferenceRouter } from "@/lib/workbench-nodex-reference-router";
import { openSpaceLink } from "@/features/spaces/spaces-runtime";
import type { WorkbenchIncomingNodexLink } from "@/lib/use-workbench-command-ingress";
import { appScope, useScopeHandle } from "@/lib/maitai";
import { openModal } from "@/lib/modal-registry";
import { libraryContentRoute, projectContentRoute } from "../../../shared/content-routing-context";
import { readCaptureSelection } from "@/lib/capture-selection";
import type { InboxQuickCaptureRequest } from "@/features/inbox/inbox-quick-capture";
import type { InboxCaptureDestination } from "@/features/inbox/inbox-capture-card";
import { resolveInboxCaptureScope } from "@/features/inbox/inbox-capture-scope";
import {
  useCodexAppServerControl,
  useCodexAppServerRegistry,
  useConversationSubset,
  useLocalConversationAccount,
  useLocalConversationConnection,
} from "@/features/local-conversation";
import {
  APP_SHELL_APPLICATION_MENU_LAYER_CLASS,
  APP_SHELL_GLOBAL_HEADER_LAYER_CLASS,
} from "@/lib/app-shell-layers";
import { registerUserAttachmentImagePreviewOpener } from "@/lib/content-image";
import { readDatabaseViewWindow, subscribeCodexPendingWorktreeWarnings } from "@/lib/api";
import {
  createPendingWorktree,
  listPendingWorktrees,
  pendingWorktreeRouteTransport,
} from "@/lib/pending-worktree-runtime";
import { useAutomations } from "@/features/automations/use-automations";
import type { AutomationsSidebarNavigation } from "@/features/automations/automations-sidebar";
import {
  AutomationsNavigationProvider,
  type AutomationsNavigation,
} from "@/features/automations/automations-navigation";
import { buildPageAutomationSuggestionPrompt } from "@/features/automations/page-automations";
import type { PageAutomationRequest } from "@/features/automations/page-automation-dialog";
import { useAttentionViewTip } from "@/features/tips/attention-view-tip";
import { TipsNavigationProvider, type TipsNavigation } from "@/features/tips/tips-navigation";
import type {
  CustomizeItem,
  CustomizeContext,
  CustomizeNavigation,
  CustomizeOpenOptions,
  OpenCustomizeItem,
} from "@/features/plugins/customize-navigation";
import {
  activeCustomizeItem,
  customizeSurfaceRequest,
  isCustomizeItemSurface,
} from "@/lib/workbench-customize-surface";
import {
  CustomizeHome,
  prefetchCustomize,
  WorkbenchCustomizeItemSurface,
} from "./workbench-customize-item-surface";
import { ApplicationSurface } from "@/bootstrap/application-surface";
import {
  buildInstructionsPath,
  buildPluginDirectoryPath,
  buildPluginSettingsPath,
  resolveCustomizeAddress,
  resolveCustomizeHomePage,
  buildSkillsPath,
  PLUGINS_SETTINGS_PATH,
} from "@/features/plugins/plugins-routes";
import type { AutomationChatOption } from "@/features/automations/automation-fields";
import { buildAutomationReplyPrompt } from "@/features/automations/automation-model";
import { createPageTitleProjectionStore } from "@/lib/page-title-projection-store";
import { PageTitleProjectionProvider } from "@/lib/page-title-projection-context";
import { useLibraryNavigationInvalidation } from "@/lib/use-library-navigation";
import { cn } from "@/lib/utils";
import {
  type SidebarChatOrder,
  type SidebarCollapsibleSectionsState,
  type SidebarDisclosureSectionId,
  type SidebarListExtraPagesState,
  type SidebarListId,
} from "@/lib/sidebar-section-prefs";
import { useWorkbenchSidebarState } from "@/lib/use-workbench-sidebar-state";
import type { WorkbenchCommandPort } from "@/lib/use-workbench-command-ingress";
import {
  executeDesktopNotificationAction,
  executeRuntimeDesktopNotificationAction,
  resolveDesktopNotificationTarget,
  type DesktopNotificationTarget,
  type DesktopNotificationTargetSource,
} from "@/lib/desktop-notification-action";
import { agentRuntimeRuntime, resolveAgentRuntimeBindings } from "@/lib/agent-runtime-runtime";
import { createUuidV7 } from "../../../shared/uuid-v7";
import { trackPageCreation } from "@/lib/page-creation-gate";
import type { Readback } from "../../../shared/readback";
import { ReadbackHost } from "@/features/readback/readback-stack";
import type { DesktopNotificationActionInvocation } from "../../../shared/types";
import {
  makeBrowserSidebarTabKey,
  makeBrowserSidebarConversationScopeKey,
  type BrowserSidebarOpenNewTabRequest,
} from "../../../shared/browser-sidebar";
import { isBlankBrowserUrl } from "../../../shared/browser-url";
import {
  APP_SHELL_ROUTE_THREAD_SCOPE_DESCRIPTOR,
  SelectedAppShellHeaderContent,
  WorkbenchSessionScopePath,
  createThreadScopeIdentityRegistry,
  promoteThreadScopeToPending,
  resolvePendingThreadScopeDescriptor,
  resolveProjectDraftThreadScopeDescriptor,
  resolveProjectSessionThreadScopeDescriptor,
} from "@/lib/workbench-ui-scopes";
import {
  collectWorkbenchScenePresentedPageIds,
  INBOX_SCENE_OWNER,
  CUSTOMIZE_SCENE_OWNER,
  activateWorkbenchSceneSurface,
  maximizeWorkbenchSceneLeaf,
  LIBRARY_SCENE_OWNER,
  makeWorkbenchSceneKey,
  makeWorkbenchBrowserConversationId,
  resolveWorkbenchBrowserOwner,
  resolveWorkbenchSceneSurface,
  materializeInitialWorkbenchScene,
  updateWorkbenchSceneSurface,
  type WorkbenchComposerOverlayState,
  type WorkbenchSceneOwner,
  type WorkbenchSceneSnapshot,
  type WorkbenchSurfaceDescriptor,
} from "../../../shared/workbench-scene";
import type { FloatingComposerPlacement } from "@/features/floating-composer/floating-composer";
import {
  findWorkbenchPanelLeaf,
  findWorkbenchPanelLeafForTab,
  getWorkbenchPanelActiveLeaf,
  listWorkbenchPanelLeaves,
} from "../../../shared/workbench-panel-layout";
import {
  applyWorkbenchSurfacePatch,
  presentWorkbenchSessionDomainWithScene,
  workbenchSurfaceFromCreateInput,
  type WorkbenchSurfaceUpdatePatch,
} from "@/lib/workbench-scene-presentation";
import {
  projectSessionProjectionsByProject,
  useWorkbenchLibrarySessionLane,
  useWorkbenchSessionCatalog,
  useWorkbenchSessionCollections,
} from "@/lib/use-workbench-session-catalog";
import {
  DEFAULT_SIDEBAR_AUTO_SETTLE_DAYS,
  DEFAULT_SIDEBAR_CHAT_PREVIEW_LINES,
  resolveAutoSettleIdleBefore,
  type SidebarAutoSettleDays,
  type SidebarChatPreviewLines,
  type SidebarOptionalShelf,
  type SidebarOrganize,
} from "@/lib/sidebar-chat-lifecycle";
import { useReviewDecisions } from "@/lib/page-accept-undo";
import { settledByReviewDecision } from "@/lib/review-decision";
import { workspaceSessionCommands } from "@/lib/workspace-catalog-commands";
import type { SidebarChatLifecycle } from "./workbench-session-sidebar";
import {
  createWorkbenchSceneNavigator,
  type PresentWorkbenchPanelSurfaceInput,
  type WorkbenchSurfaceOpenRequest,
} from "@/lib/workbench-scene-navigator";
import {
  listWorkbenchScenePreviewEntries,
  makeWorkbenchScenePreviewSlotKey,
  projectWorkbenchScenePreviews,
} from "@/lib/workbench-scene-preview";
import { projectDetailQueryOptions, projectSessionDetailQueryOptions } from "@/lib/query-options";
import { projectCatalogStoreFor } from "@/lib/project-catalog";
import { useWorkbenchPanelController } from "@/lib/use-workbench-panel-controller";
import { useWorkbenchPanelLifecycle } from "@/lib/use-workbench-panel-lifecycle";
import {
  useWorkbenchPanelOpeners,
  type OpenCanvasStageHandler,
  type SideChatSurfaceOpenInput,
} from "@/lib/use-workbench-panel-openers";
import {
  SkillNavigationContext,
  resolveLocalSkill,
  type OpenSkillInput,
} from "@/features/skills/open-skill";
import { skillTryPrompt } from "@/features/plugins/model/skill-model";
import { ModDevelopReviews } from "@/features/plugins/view/mod-develop-reviews";
import { FileReferenceRouterProvider } from "@/lib/file-reference-router";
import { ShowPagesInChatContext } from "@/lib/page-chat-actions";
import {
  openWorkbenchWindow,
  type OpenPageInNewWindowHandler,
} from "@/lib/workbench-shell-operations";
import { useWorkbenchPanelCommandRouter } from "@/lib/use-workbench-panel-command-router";
import { useRecordRecentProject } from "@/lib/recent-projects";
import { useWorkbenchSessionCommands } from "@/lib/use-workbench-session-commands";
import {
  useWorkbenchPanelProjection,
  type PanelGroupTabsByPanel,
} from "./use-workbench-panel-projection";
import { useWorkbenchSidebarController } from "./use-workbench-sidebar-controller";
import { useWorkbenchSidebarChrome } from "./use-workbench-sidebar-chrome";
import { WorkbenchSessionScene } from "./workbench-session-scene";
import { ProjectSessionThreadComposerDock } from "./workbench-session-thread-route";
import { WorkbenchSceneFrame } from "./workbench-scene-frame";
import { WorkbenchCanvasStagePanel } from "./workbench-canvas-stage-panel";
import { requestPageBlockFocus } from "@/lib/page-block-focus-intents";
import { workbenchPageEditorKey } from "@/lib/workbench-page-editor-key";
import { projectSessionThreadLinkToSummary } from "./thread-summary-projection";
import { resolveSessionPageSendTarget } from "@/lib/session-execution";
import { LibrarySceneBreadcrumb, useLibrarySceneNavigation } from "./library-scene-breadcrumb";
import { WorkbenchWindowTitle } from "./workbench-window-title";
import { PagesTabPicker } from "./pages-tab-picker";
import { SpaceHome } from "./space-home";
import { TerminalPanel } from "./workbench-terminal-panel";
import { buildWorkbenchScenePanels, listWorkbenchSceneTabSurfaces } from "./workbench-scene-panels";
import { useContentTabLocations } from "./content-tab-location";
import { useWorkbenchRouteSurfaces } from "./use-workbench-route-surfaces";
import {
  OpenAgentsTabContext,
  openOrFocusAgentsTab,
  type OpenOrFocusAgentsTab,
} from "@/lib/workbench-agents-tab";
import { WorkbenchAgentsSurface } from "./workbench-agents-surface";
import { WorkbenchCommandPaletteHost } from "./workbench-command-palette-host";
import { ProjectCreateDialog, type OpenProjectCreateDialog } from "./project-edit-dialog";
import { ProductAnalyticsNotice } from "../product-analytics-notice";
import { recordFeatureUsed, recordPresentedSurfaces } from "@/lib/product-analytics";
import { openCommandPaletteFolder } from "@/lib/command-palette-projects";
import { useWorkbenchChromeLayout } from "./use-workbench-chrome-layout";
import { useWorkbenchChromeCommands } from "@/lib/use-workbench-chrome-commands";
import {
  useWorkbenchThreadSummary,
  type WorkbenchThreadSummaryCommands,
} from "@/lib/use-workbench-thread-summary";
import {
  presentWorkbenchSession,
  type WorkbenchSessionRenderProjection,
} from "@/lib/workbench-session-presentation";
import {
  getCachedProjectSessionDetail,
  projectSessionToSummary,
} from "@/lib/project-session-query-cache";
import {
  chatLiveIndicator,
  hasSessionConversation,
  runtimeSessionLiveIndicator,
  sessionExecutionThreadId,
} from "@/lib/session-execution";
import { useWorkbenchCodexNavigation } from "@/features/local-conversation/use-workbench-codex-navigation";
import { presentPageStageRelatedChatCandidates } from "@/lib/page-stage-related-chat-candidates";
import {
  attentionForIndicator,
  buildProjectAgentDockPendingWorktreeModel,
  buildProjectAgentDockModel,
  resolveProjectAgentDockAnchor,
  resolveProjectAgentDockLiveIndicator,
  resolveProjectAgentDockPendingWorktree,
  type ProjectAgentDockTargetRow,
} from "@/lib/project-agent-dock-model";
import {
  useAgentRuntimeSessionActivity,
  useSideChatWorking,
} from "@/lib/agent-runtime-session-activity";
import {
  createProjectAgentDockDraftSession,
  createProjectAgentDockMaterializer,
} from "@/lib/project-agent-dock-controller";
import type { CodexPendingWorktreeEntry } from "../../../shared/codex-pending-worktree";
import { useBrowserUsePresentationCoordinator } from "@/lib/use-browser-use-presentation-coordinator";
import { useWorkbenchPreferences } from "./use-workbench-preferences";
import { useWorkbenchWindowState } from "@/lib/use-workbench-window-state";
import { useWorkbenchAgentBridge } from "@/lib/use-workbench-agent-bridge";
import { useWorkbenchSceneCommands } from "@/lib/use-workbench-scene-commands";
import {
  getWorkbenchSceneReturnLocation,
  type WorkbenchLayoutSnapshot,
} from "../../../shared/workbench-layout";
import type {
  Automation,
  PanelId,
  Project,
  ProjectCreateInput,
  ProjectLifecycleMutationResult,
  ProjectOrderInput,
  ProjectPinnedInput,
  ProjectPinnedOrderInput,
  ProjectUpdateInput,
  ProjectSession as ProjectSessionDomain,
  WorkbenchTabProjection,
  WorkbenchTabCreateInput,
  CodexPromptInput,
} from "@/lib/types";

type ProjectSession = WorkbenchSessionRenderProjection;

import { type RecentPageSession } from "@/lib/use-workbench-profile-preferences";
import type { PageStageSessionSnapshot } from "@/components/board/page-stage/types";
import { getCodexSidebarFloatingOuterClassName } from "@/lib/codex-sidebar-auto-reveal";
import {
  CloseIcon,
  EnterFullViewIcon,
  MoveToLeftPaneIcon,
  MoveToRightPaneIcon,
  PanelBottomHiddenIcon,
  PanelBottomVisibleIcon,
  SidebarHiddenIcon,
  SidebarVisibleIcon,
} from "@/components/shared/icons";
import {
  SIDEBAR_COLLAPSED_CHROME_BUTTON_CLASS,
  SidebarCompactNewChatButton,
} from "./sidebar-new-chat-controls";
import { useCodexAccountActions } from "@/lib/use-codex-account-actions";
import { useProjectDestinationStages } from "@/lib/use-project-destination-stages";
import {
  filterAvailablePanelActions,
  PANEL_NEW_TAB_ACTIONS,
  PROJECT_TASK_PANEL_ACTIONS,
  isProjectDefaultView,
  type PanelNewTabActionKind,
} from "@/lib/workbench-panel-actions";
import { requestPageTitleFocus } from "@/lib/page-title-focus-intent";
import { queryKeys } from "@/lib/query-keys";
import {
  createPageFor,
  DEFAULT_NEW_PAGE_TITLE,
  resolveNewPageTitleForSession,
} from "@/lib/workspace-page-create";
import {
  loadLinkedPageStatusOptions,
  updateLinkedPageStatus,
  type LinkedPageStatusPort,
} from "@/lib/linked-page-status-runtime";
import { useLibraryCreateCommands } from "../library/library-new-menu";
import type { PageChatCommands } from "@/lib/use-page-linked-chats";
import type { PanelDestination } from "./panel-destination-picker-model";
import {
  DbViewSessionTab,
  FirstRunOverlay,
  InboxRoute,
  KeyboardShortcutHelpDialog,
  PluginAppBreadcrumb,
  PluginAppView,
  WorkbenchBrowserSidebarPanel,
  WorkbenchDatabaseViewSurface,
  WorkbenchLibraryResourceSurface,
  WorkbenchPageFileSurface,
  WorkbenchProcessManagerDialog,
} from "./workbench-lazy-surfaces";
import {
  useWorkbenchNewTabPortValue,
  WorkbenchNewTabPortProvider,
  type WorkbenchNewTabOwnerContext,
  type WorkbenchNewTabPlacement,
} from "@/lib/workbench-new-tab-port";
import { inboxPagePeek, resolveSessionPanelActiveTabId } from "@/lib/workbench-panel-placement";
import { formatToggleFullViewShortcutLabel } from "@/lib/workbench-command-shortcuts";
import {
  oppositeWorkbenchPanelSide,
  resolveSessionWorkspacePresentation,
  useSessionContentSidePreference,
  type WorkbenchPanelSide,
} from "@/lib/workbench-session-workspace";
import {
  getSideChatTabTitle,
  isRootThreadRightPanelComposerOverlayEligibleTab,
} from "@/lib/workbench-panel-tab-model";
import {
  buildSessionPanelRenderModel,
  collectMountedBrowserTabIds,
} from "@/lib/workbench-panel-projection";
import {
  makeWorkbenchPanelSlotKey,
  makeWorkbenchSessionPanelSlotKey,
} from "@/lib/workbench-panel-slot-key";
import { panelTabCycleRequestDirectionToOffset } from "@/lib/workbench-panel-tab-cycle";
import {
  buildWorkbenchScenePanelTabShortcutProjection,
  projectWorkbenchPanelTabShortcutProjection,
  type WorkbenchPanelTabShortcutState,
} from "@/lib/workbench-panel-tab-shortcut";
import { projectWorkspaceRootOrNull, sessionPanelOwner } from "@/lib/workbench-workspace-context";
import {
  buildStableWorktreeCreateInput,
  listStableWorktrees,
  type StableWorktreeEntry,
} from "./stable-worktree-production";
import {
  StableWorktreeStatusDialog,
  type StableWorktreeStatusDialogTransport,
} from "./stable-worktree-status-dialog";
import {
  buildCancelledPendingWorktreeComposerIntent,
  resolveCancelledPendingWorktreeProjectId,
} from "./pending-worktree-cancel-recovery";
import { useSidebarThreadSyncModel } from "@/lib/use-sidebar-thread-sync-model";
import {
  resolveWorkbenchNavigationShortcutLabel,
  WORKBENCH_NAVIGATION_COMMANDS,
  type WorkbenchNavigationCommandState,
} from "../../../shared/window-navigation";
import {
  CAPTURE_TO_INBOX_COMMAND_ID,
  TOGGLE_BOTTOM_PANEL_COMMAND_ID,
  TOGGLE_FULL_VIEW_COMMAND_ID,
  TOGGLE_SIDE_PANEL_COMMAND_ID,
  type WorkbenchCommandInvocation,
} from "../../../shared/workbench-commands";
import {
  commandTitleMessage,
  createCommandKeymapState,
  formatCommandShortcutLabel,
  type CommandKeymapState,
} from "../../../shared/command-keybindings";
import {
  listenForAppShortcuts,
  matchesKeyboardActionCommand,
  readPageKeyboardSelection,
} from "@/lib/keyboard-action-runtime";
import { resolveCodexRendererCommandPlatform } from "@/lib/codex-window-runtime";
import type { CommandMenuMode } from "@/lib/command-palette";
import type { CodexBackgroundTerminalProcessThreadRef } from "@/lib/codex-background-terminal-processes";
import { primaryCanvasBlockId } from "../../../shared/block-documents";
import { followWorkingChats } from "../../features/local-conversation/working-conversations";
import { findKnownChat } from "../../lib/known-chat";

const PageAutomationDialog = lazy(async () => ({
  default: (await import("@/features/automations/page-automation-dialog")).PageAutomationDialog,
}));

/** The Inbox composer and its dictation load with the first capture, not with the Workbench. */
const InboxQuickCapture = lazy(async () => ({
  default: (await import("@/features/inbox/inbox-quick-capture")).InboxQuickCapture,
}));

/** A full-view Chat tab carries the Chat actions without the move between panes. */
const CHAT_TAB_THREAD_HEADER_SLOT: ThreadStageHeaderSlot = { variant: "chat-tab", paneMove: null };

const RIGHT_PANEL_HEADER_FALLBACK_SPACER_WIDTH_PX = 70;
const RIGHT_PANEL_HEADER_FALLBACK_RAIL_WIDTH_PX = 62;

function createProjectAgentDockDraftId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `draft-${Date.now()}-${Math.random().toString(16).slice(2)}`
  );
}

function resolvePendingProjectSessionId(
  entries: readonly CodexPendingWorktreeEntry[],
  clientThreadId: string | null,
): string | null {
  if (!clientThreadId) return null;
  const entry = entries.find(
    (candidate) =>
      candidate.launchMode === "start-conversation" && candidate.clientThreadId === clientThreadId,
  );
  return entry?.launchMode === "start-conversation" ? (entry.projectSessionId ?? null) : null;
}

const ELECTRON_STABLE_WORKTREE_STATUS_TRANSPORT: StableWorktreeStatusDialogTransport = {
  list: pendingWorktreeRouteTransport.list,
  subscribe: pendingWorktreeRouteTransport.subscribe,
  clearAttention: pendingWorktreeRouteTransport.clearAttention,
  cancel: pendingWorktreeRouteTransport.cancel,
  autoFix: pendingWorktreeRouteTransport.autoFix,
  retry: pendingWorktreeRouteTransport.retry,
};
export interface WorkbenchRuntimeProps {
  windowSessionId: string;
  initialWindowLayoutSnapshot: WorkbenchLayoutSnapshot;
  projects: Project[];
  hasMoreProjects?: boolean;
  loadingMoreProjects?: boolean;
  loadMoreProjectsFailed?: boolean;
  onLoadMoreProjects?: () => Promise<void>;
  projectCatalogError?: string | null;
  onRetryProjects?: () => Promise<void> | void;
  sidebar?: {
    collapsed: boolean;
    width: number;
    collapsibleSections?: SidebarCollapsibleSectionsState;
    listExtraPages?: SidebarListExtraPagesState;
    chatOrder?: SidebarChatOrder;
    organize?: SidebarOrganize;
    recentHomeSolos?: readonly HomeSoloGroup[];
    hiddenShelves?: readonly SidebarOptionalShelf[];
    previewLines?: SidebarChatPreviewLines;
    soloMute?: boolean;
    autoSettleDays?: SidebarAutoSettleDays;
  };
  pageStageCloseRef: React.RefObject<(() => Promise<void>) | null>;
  pageStagePersistRef?: React.MutableRefObject<(() => Promise<void>) | null>;
  pageStageSessionSnapshotRef?: React.MutableRefObject<PageStageSessionSnapshot | null>;
  pendingPageDeepLinkOpen?: {
    projectId: string;
    pageId: string;
  } | null;
  onPageDeepLinkHandled?: (payload: { projectId: string; pageId: string }) => void;
  /** A Nodex link that arrived from outside the window, opened once through the reference router. */
  incomingNodexLink?: WorkbenchIncomingNodexLink | null;
  setSearchQuery?: (projectId: string, value: string) => void;
  openPageStage: (
    projectId: string,
    pageId: string,
    titleSnapshot?: string,
    options?: OpenPageStageOptions,
  ) => void;
  onOpenPageInNewWindow?: OpenPageInNewWindowHandler;
  onOpenProjectSessionInNewWindow?: (session: ProjectSession) => Promise<void>;
  onLeavePageStage: (snapshot: PageStageSessionSnapshot) => void;
  onCreateProject: (input: ProjectCreateInput) => Promise<Project>;
  onUpdateProject: (projectId: string, updates: ProjectUpdateInput) => Promise<Project | null>;
  onArchiveProject: (projectId: string) => Promise<ProjectLifecycleMutationResult>;
  onReorderProjects: (input: ProjectOrderInput) => Promise<void>;
  onSetProjectPinned: (projectId: string, input: ProjectPinnedInput) => Promise<Project | null>;
  onSetPinnedProjectOrder: (input: ProjectPinnedOrderInput) => Promise<void>;
  threadSearchOpenTick: number;
  setSidebarCollapsed?: (collapsed: boolean) => void;
  setSidebarWidth?: (width: number) => void;
  setSidebarCollapsibleSectionCollapsed?: (
    sectionId: SidebarDisclosureSectionId,
    collapsed: boolean,
  ) => void;
  setSidebarListExtraPages?: (listId: SidebarListId, extraPages: number) => void;
  setSidebarChatOrder?: (chatOrder: SidebarChatOrder) => void;
  setSidebarOrganize?: (organize: SidebarOrganize) => void;
  rememberHomeSolo?: (scope: HomeScope) => void;
  setSidebarHiddenShelves?: (shelves: readonly SidebarOptionalShelf[]) => void;
  setSidebarPreviewLines?: (lines: SidebarChatPreviewLines) => void;
  setSidebarSoloMute?: (soloMute: boolean) => void;
  setSidebarAutoSettleDays?: (days: SidebarAutoSettleDays) => void;
  recentPageSessions?: readonly RecentPageSession[];
  taskSearchOpenTick?: number;
  onNavigationStateChange?: (state: WorkbenchNavigationCommandState) => void;
  onRegisterCommandPort?: (port: WorkbenchCommandPort) => () => void;
  commandKeymapState?: CommandKeymapState | null;
}

const EMPTY_RECENT_PAGE_SESSIONS: readonly RecentPageSession[] = [];
const ignoreSidebarChatOrderChange = (_chatOrder: SidebarChatOrder) => {};
const ignoreSidebarOrganizeChange = (_organize: SidebarOrganize) => {};
const ignoreSidebarHiddenShelvesChange = (_shelves: readonly SidebarOptionalShelf[]) => {};
const ignoreRememberHomeSolo = (_scope: HomeScope) => {};
const NO_RECENT_HOME_SOLOS: readonly HomeSoloGroup[] = [];
const NO_HIDDEN_SHELVES: readonly SidebarOptionalShelf[] = [];
const ignoreSidebarPreviewLinesChange = (_lines: SidebarChatPreviewLines) => {};
const ignoreSidebarSoloMuteChange = (_soloMute: boolean) => {};
const ignoreSidebarAutoSettleDaysChange = (_days: SidebarAutoSettleDays) => {};
/** How often an open window settles long-idle chats. */
const IDLE_CHAT_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

export function WorkbenchRuntime({
  windowSessionId,
  initialWindowLayoutSnapshot,
  projects,
  hasMoreProjects = false,
  loadingMoreProjects = false,
  loadMoreProjectsFailed = false,
  onLoadMoreProjects,
  projectCatalogError = null,
  onRetryProjects,
  recentPageSessions = EMPTY_RECENT_PAGE_SESSIONS,
  sidebar,
  pageStageCloseRef,
  pageStagePersistRef,
  pageStageSessionSnapshotRef,
  pendingPageDeepLinkOpen,
  onPageDeepLinkHandled,
  incomingNodexLink,
  setSearchQuery: observeSearchQueryMutation,
  openPageStage,
  onOpenProjectSessionInNewWindow,
  onOpenPageInNewWindow,
  onLeavePageStage,
  onCreateProject,
  onUpdateProject,
  onArchiveProject,
  onReorderProjects,
  onSetProjectPinned,
  onSetPinnedProjectOrder,
  taskSearchOpenTick = 0,
  threadSearchOpenTick,
  setSidebarCollapsed,
  setSidebarWidth,
  setSidebarCollapsibleSectionCollapsed,
  setSidebarListExtraPages,
  setSidebarChatOrder,
  setSidebarOrganize,
  rememberHomeSolo,
  setSidebarHiddenShelves,
  setSidebarPreviewLines,
  setSidebarSoloMute,
  setSidebarAutoSettleDays,
  onNavigationStateChange,
  onRegisterCommandPort,
  commandKeymapState,
}: WorkbenchRuntimeProps) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  useEffect(
    () => resolveAgentRuntimeBindings((sessionId) => findKnownChat(queryClient, sessionId)),
    [queryClient],
  );
  useEffect(() => followWorkingChats(), []);
  const currentLibraryId = useLibraryNavigationInvalidation() ?? projects[0]?.libraryId ?? null;
  const contentIssueCount = useSyncExternalStore(
    contentEditIssues.subscribe,
    () =>
      contentEditIssues.getSnapshot().filter((issue) => issue.scope.libraryId === currentLibraryId)
        .length,
  );
  const appHandle = useScopeHandle(appScope);
  const workbenchWindow = useWorkbenchWindowState(initialWindowLayoutSnapshot);
  const stableLocation =
    workbenchWindow.location.kind === "settings"
      ? workbenchWindow.location.returnTo
      : workbenchWindow.location;
  const activePlugin = stableLocation.kind === "plugin_app" ? stableLocation.binding : undefined;
  const sceneLocation = getWorkbenchSceneReturnLocation(workbenchWindow.location);
  const activeProjectId =
    sceneLocation.kind === "project"
      ? sceneLocation.projectId
      : sceneLocation.kind === "session"
        ? sceneLocation.projectContextId
        : sceneLocation.kind === "customize"
          ? sceneLocation.projectId
          : null;
  const activeSessionId =
    !activePlugin && sceneLocation.kind === "session" ? sceneLocation.sessionId : null;
  const chatSearchReveal = useWorkbenchChatSearchReveal(activeSessionId);
  const searchByProject = workbenchWindow.databaseSearchByProject;
  const activeSearchQuery = activeProjectId ? (searchByProject[activeProjectId] ?? "") : "";
  const setSearchQuery = useCallback(
    (projectId: string, value: string) => {
      workbenchWindow.setDatabaseSearch(projectId, value);
      observeSearchQueryMutation?.(projectId, value);
    },
    [observeSearchQueryMutation, workbenchWindow],
  );
  const settingsPath =
    workbenchWindow.location.kind === "settings" ? workbenchWindow.location.path : null;
  const automationsPath =
    workbenchWindow.location.kind === "automations" ? workbenchWindow.location.path : null;
  const customizeLocation =
    !isRemoteSpace() && sceneLocation.kind === "customize" ? sceneLocation : null;
  const customizePath =
    workbenchWindow.location.kind === "customize" ? (customizeLocation?.path ?? null) : null;
  const insightsPath =
    workbenchWindow.location.kind === "insights" ? workbenchWindow.location.path : null;
  const settledPath =
    workbenchWindow.location.kind === "settled" ? workbenchWindow.location.path : null;
  const pendingWorktreeClientThreadId =
    workbenchWindow.location.kind === "pending-worktree"
      ? workbenchWindow.location.clientThreadId
      : null;
  const setSettingsPath = useCallback(
    (update: string | null | ((current: string | null) => string | null)) => {
      const next = typeof update === "function" ? update(settingsPath) : update;
      if (next === null) {
        if (workbenchWindow.location.kind === "settings") {
          workbenchWindow.closeRoute();
        }
        return;
      }
      if (workbenchWindow.location.kind === "settings") {
        workbenchWindow.navigate(
          {
            ...workbenchWindow.location,
            path: next,
          },
          { record: false },
        );
        return;
      }
      workbenchWindow.openRoute({ kind: "settings", path: next });
    },
    [settingsPath, workbenchWindow],
  );
  /**
   * Automations, Insights and Settled are path routes over the current Scene. Closing
   * one returns to that Scene before another destination opens.
   */
  const setDestinationRoute = useCallback(
    (kind: "automations" | "insights" | "settled", path: string | null) => {
      const location = workbenchWindow.location;
      if (path === null) {
        if (
          location.kind === "automations" ||
          location.kind === "insights" ||
          location.kind === "settled"
        ) {
          workbenchWindow.closeRoute();
        }
        return;
      }
      if (isRemoteSpace() && kind === "automations") {
        toast.danger(
          getIntl().formatMessage({
            id: "workbench.workbenchRuntime.automationsOnHost",
            defaultMessage: "Automations for this Space run on its host",
          }),
        );
        return;
      }
      if (location.kind === kind) {
        workbenchWindow.navigate({ ...location, path }, { record: false });
        return;
      }
      workbenchWindow.openRoute({ kind, path });
    },
    [workbenchWindow],
  );
  const setAutomationsPath = useCallback(
    (path: string | null) => setDestinationRoute("automations", path),
    [setDestinationRoute],
  );
  const setInsightsPath = useCallback(
    (path: string | null) => setDestinationRoute("insights", path),
    [setDestinationRoute],
  );
  const setSettledPath = useCallback(
    (path: string | null) => setDestinationRoute("settled", path),
    [setDestinationRoute],
  );
  const setPendingWorktreeClientThreadId = useCallback(
    (clientThreadId: string | null, expectedHostId?: string) => {
      if (clientThreadId === null) {
        if (workbenchWindow.location.kind === "pending-worktree") {
          workbenchWindow.closeRoute();
        }
        return;
      }
      if (workbenchWindow.location.kind === "pending-worktree") {
        workbenchWindow.navigate(
          {
            ...workbenchWindow.location,
            clientThreadId,
            expectedHostId,
          },
          { record: false },
        );
        return;
      }
      workbenchWindow.openRoute({
        kind: "pending-worktree",
        clientThreadId,
        expectedHostId,
      });
    },
    [workbenchWindow],
  );
  const sidebarState = useWorkbenchSidebarState({
    projects,
    activeProjectId,
    collapsibleSections: sidebar?.collapsibleSections,
    setCollapsibleSectionCollapsed: setSidebarCollapsibleSectionCollapsed,
    listExtraPages: sidebar?.listExtraPages,
    setListExtraPages: setSidebarListExtraPages,
  });
  const {
    expandedProjectIds,
    toggleProjectExpanded,
    contextMenuSessionId,
    togglePinnedSection: togglePinnedProjectsSectionCollapsed,
    togglePagesSection,
    toggleProjectsSection: toggleProjectsSectionCollapsed,
    toggleChatsSection: toggleChatsSectionCollapsed,
  } = sidebarState;
  const sessionCatalog = useWorkbenchSessionCatalog({
    projects,
    expandedProjectIds,
    window: workbenchWindow,
  });
  useWorkbenchCodexNavigation(
    workbenchWindow.owner,
    (sessionId) =>
      sessionCatalog.findById(sessionId)?.domain ??
      getCachedProjectSessionDetail(queryClient, sessionId),
  );
  const selectedProjectSceneId = sceneLocation.kind === "project" ? sceneLocation.projectId : null;
  const selectedProjectQuery = useQuery({
    ...projectDetailQueryOptions(selectedProjectSceneId ?? ""),
    enabled: selectedProjectSceneId !== null,
  });
  const projectCatalog = useMemo(() => projectCatalogStoreFor(queryClient), [queryClient]);
  useEffect(() => {
    if (
      !selectedProjectSceneId ||
      !selectedProjectQuery.isSuccess ||
      selectedProjectQuery.data !== null
    ) {
      return;
    }
    workbenchWindow.removeScene({
      kind: "project",
      projectId: selectedProjectSceneId,
    });
    workbenchWindow.selectProject(null);
  }, [
    selectedProjectQuery.data,
    selectedProjectQuery.isSuccess,
    selectedProjectSceneId,
    workbenchWindow,
  ]);
  const projectSceneOwner = selectedProjectSceneId
    ? { kind: "project" as const, projectId: selectedProjectSceneId }
    : null;
  const projectSceneKey = projectSceneOwner ? makeWorkbenchSceneKey(projectSceneOwner) : null;
  const activeProjectScene =
    projectSceneOwner && projectSceneKey
      ? (workbenchWindow.scenesByOwnerKey[projectSceneKey] ??
        materializeInitialWorkbenchScene(projectSceneOwner))
      : null;
  useEffect(() => {
    if (!selectedProjectSceneId || !projectSceneKey || !activeProjectScene) return;
    if (workbenchWindow.scenesByOwnerKey[projectSceneKey]) return;
    workbenchWindow.setScene(
      { kind: "project", projectId: selectedProjectSceneId },
      activeProjectScene,
      { recordHistory: false },
    );
  }, [activeProjectScene, projectSceneKey, selectedProjectSceneId, workbenchWindow]);
  const singletonSceneOwner =
    sceneLocation.kind === "library"
      ? LIBRARY_SCENE_OWNER
      : sceneLocation.kind === "inbox"
        ? INBOX_SCENE_OWNER
        : customizeLocation
          ? CUSTOMIZE_SCENE_OWNER
          : null;
  const singletonSceneKey = singletonSceneOwner ? makeWorkbenchSceneKey(singletonSceneOwner) : null;
  const activeSingletonScene =
    singletonSceneOwner && singletonSceneKey
      ? (workbenchWindow.scenesByOwnerKey[singletonSceneKey] ??
        materializeInitialWorkbenchScene(singletonSceneOwner))
      : null;
  useEffect(() => {
    if (!singletonSceneOwner || !singletonSceneKey || !activeSingletonScene) return;
    if (workbenchWindow.scenesByOwnerKey[singletonSceneKey]) return;
    workbenchWindow.setScene(singletonSceneOwner, activeSingletonScene, { recordHistory: false });
  }, [activeSingletonScene, singletonSceneKey, singletonSceneOwner, workbenchWindow]);
  const activeLibraryScene =
    singletonSceneOwner?.kind !== "customize" ? activeSingletonScene : null;
  const librarySceneOwner = activeLibraryScene?.owner;
  const activeOwnedScene = activeProjectScene ?? activeSingletonScene;
  const activeOwnedSceneOwner = projectSceneOwner ?? singletonSceneOwner;
  const activeOwnedSceneKey = projectSceneKey ?? singletonSceneKey;
  const projectAgentDockBoundSessionId =
    activeProjectScene?.agentDock?.binding.kind === "session"
      ? activeProjectScene.agentDock.binding.sessionId
      : null;
  const projectAgentDockSessionQuery = useQuery({
    ...projectSessionDetailQueryOptions(projectAgentDockBoundSessionId ?? ""),
    enabled: projectAgentDockBoundSessionId !== null,
  });
  const projectAgentDockExactSession =
    projectAgentDockSessionQuery.data?.projectId === selectedProjectSceneId &&
    !projectAgentDockSessionQuery.data.archived
      ? projectAgentDockSessionQuery.data
      : null;
  const sidebarChatOrder = sidebar?.chatOrder ?? "activity";
  // The sidebar lists the chats still open for their reader; settled ones share the Settled shelf.
  const sidebarSessionCollections = useWorkbenchSessionCollections({
    projects,
    expandedProjectIds,
    activeProjectId: sessionCatalog.activeProjectId,
    resolveScene: sessionCatalog.resolveScene,
    placementScope: "builtin",
    order: sidebarChatOrder,
    lifecycle: "open",
  });
  const sidebarOrganize = sidebar?.organize ?? "attention";
  // Attention view's tip waits while chats sit under their Projects. A window without the
  // person's own sidebar arrangement neither says nor settles it.
  const attentionViewTip = useAttentionViewTip(sidebar?.organize ?? null);
  // A Project that leaves the list leaves Home's view; the window keeps its choice for when it
  // returns. While more Projects are still to read, a chosen one may simply not be read yet.
  const listedProjectIds = useMemo(
    () =>
      new Set(
        projects.filter((project) => project.lifecycle === "active").map((project) => project.id),
      ),
    [projects],
  );
  const homeScope = useMemo(
    () =>
      hasMoreProjects
        ? workbenchWindow.homeScope
        : resolveHomeScope(workbenchWindow.homeScope, listedProjectIds),
    [hasMoreProjects, listedProjectIds, workbenchWindow.homeScope],
  );
  const everyHomeMember = useMemo(() => [...listedProjectIds, null], [listedProjectIds]);
  const libraryFilter = useMemo(() => homeScopeFilter(homeScope), [homeScope]);
  // New chat starts where the person is when Home shows it, otherwise in the scope's first place.
  useRecordRecentProject(activeProjectId);
  const newChatProjectId = resolveHomeNewChatProjectId(homeScope, activeProjectId, everyHomeMember);
  // A Project the person creates joins the places Home shows, so it never starts out hidden.
  const createProjectInHome = async (input: ProjectCreateInput) => {
    const project = await onCreateProject(input);
    const scope = workbenchWindow.owner.read().windowState.homeScope;
    if (!homeScopeIncludes(scope, project.id))
      workbenchWindow.setHomeScope(
        showInHomeScope(scope, project.id, [...listedProjectIds, project.id, null]),
      );
    return project;
  };
  // Whoever asks for a Project says what follows it: opening it, or moving a chat there.
  const openProjectCreateDialog: OpenProjectCreateDialog = (request) =>
    openModal(appHandle, ProjectCreateDialog, {
      onCreate: async (input) => {
        const project = await createProjectInHome(input);
        request?.onCreated?.(project);
      },
      finalFocus: request?.finalFocus,
    });
  const sidebarAutoSettleDays =
    sidebar?.autoSettleDays === undefined
      ? DEFAULT_SIDEBAR_AUTO_SETTLE_DAYS
      : sidebar.autoSettleDays;
  const sidebarOpenLane = useWorkbenchLibrarySessionLane({
    filter: libraryFilter,
    order: "attention",
    lifecycle: "open",
    // The tip reads the lanes too, to know when Attention view would help.
    enabled: sidebarOrganize === "attention" || attentionViewTip !== null,
    resolveScene: sessionCatalog.resolveScene,
  });
  const sidebarSettledLane = useWorkbenchLibrarySessionLane({
    filter: libraryFilter,
    order: "settlement",
    lifecycle: "settled",
    enabled: sidebar?.collapsibleSections?.settled === false,
    resolveScene: sessionCatalog.resolveScene,
  });
  // An open window keeps the person's lists tidy: chats that asked nothing of them for the days
  // they chose settle. Core skips pinned, unread, snoozed and working chats.
  useEffect(() => {
    if (sidebarAutoSettleDays === null) return;
    const sweep = () =>
      void workspaceSessionCommands
        .settleIdle(resolveAutoSettleIdleBefore(Date.now(), sidebarAutoSettleDays))
        .catch(() => undefined);
    sweep();
    const timer = window.setInterval(sweep, IDLE_CHAT_SWEEP_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [sidebarAutoSettleDays]);
  const sessionCollectionsByProject = sessionCatalog.collectionsByProject;
  const projectlessSessionCollection = sessionCatalog.projectlessCollection;
  const sessionsByProject = useMemo<Record<string, ProjectSession[]>>(
    () => projectSessionProjectionsByProject(sessionCollectionsByProject),
    [sessionCollectionsByProject],
  );
  const projectlessSessions = useMemo(
    () => [...projectlessSessionCollection.projections],
    [projectlessSessionCollection.projections],
  );
  const selectedSessionDetailReady = sessionCatalog.selectedDetailReady;
  const selectedSessionDetailError = sessionCatalog.selectedDetailError;
  // A catalog summary can render the sidebar before the selected scene's detail
  // materializes its lazy surfaces. Missing selections must reconcile first.
  const selectedRouteReady =
    workbenchWindow.location.kind === "session"
      ? selectedSessionDetailReady &&
        (sessionCatalog.active !== null || selectedSessionDetailError !== null)
      : workbenchWindow.location.kind === "project"
        ? !selectedProjectQuery.isPending &&
          (selectedProjectQuery.data != null || selectedProjectQuery.isError) &&
          (!activeProjectScene?.composerOverlay.visible ||
            projectAgentDockBoundSessionId === null ||
            projectAgentDockSessionQuery.isError ||
            projectAgentDockExactSession !== null)
        : true;
  useApplicationReady(selectedRouteReady);
  const loadMoreProjectSessionSummaries = sessionCatalog.loadMore;
  const resolveSessionScene = sessionCatalog.resolveScene;
  const resolveProjectDefaultDatabaseViewId = sessionCatalog.resolveDefaultDatabaseViewId;
  const mutateScene = useCallback(
    (
      owner: WorkbenchSceneOwner,
      mutation: (scene: WorkbenchSceneSnapshot) => WorkbenchSceneSnapshot,
    ): WorkbenchSceneSnapshot => {
      let next = materializeInitialWorkbenchScene(owner);
      workbenchWindow.setScene(owner, (stored) => {
        const previous = stored ?? materializeInitialWorkbenchScene(owner);
        next = mutation(previous);
        return next;
      });
      return next;
    },
    [workbenchWindow],
  );
  const updateSceneSurfacePresentation = useCallback(
    (
      owner: WorkbenchSceneOwner,
      surfaceId: string,
      patch: Parameters<typeof updateWorkbenchSceneSurface>[2],
    ): WorkbenchSceneSnapshot => {
      let next = materializeInitialWorkbenchScene(owner);
      workbenchWindow.setScene(
        owner,
        (stored) => {
          const previous = stored ?? materializeInitialWorkbenchScene(owner);
          next = updateWorkbenchSceneSurface(previous, surfaceId, patch);
          return next;
        },
        { recordHistory: false },
      );
      return next;
    },
    [workbenchWindow],
  );
  const panelController = useWorkbenchPanelController({
    mutateScene,
  });
  const activeSession = sessionCatalog.activeProjection;
  const workbenchCodexControl = useCodexAppServerControl(
    activeSession?.thread?.threadId ?? null,
    activeSession?.thread?.executionHostId ?? null,
  );
  const sceneCommands = useWorkbenchSceneCommands(
    workbenchWindow.owner,
    windowSessionId,
    workbenchCodexControl.discardSideChat,
    panelController.tabOpenerStore,
  );
  const updatePanelCollapsedOverrides = panelController.updatePanelCollapsedOverrides;
  const prunePanelOwner = panelController.pruneOwner;
  useEffect(() => {
    if (
      !selectedProjectSceneId ||
      !selectedProjectQuery.isSuccess ||
      selectedProjectQuery.data !== null
    ) {
      return;
    }
    prunePanelOwner(
      makeWorkbenchSceneKey({
        kind: "project",
        projectId: selectedProjectSceneId,
      }),
    );
  }, [
    prunePanelOwner,
    selectedProjectQuery.data,
    selectedProjectQuery.isSuccess,
    selectedProjectSceneId,
  ]);
  const sceneNavigator = createWorkbenchSceneNavigator({
    getScene: (owner) =>
      workbenchWindow.owner.read().windowState.scenesByOwnerKey[makeWorkbenchSceneKey(owner)],
    presentDurable: (input, surface) => sceneCommands.present(input, surface),
    keepKeyboardInSight: (owner, change) =>
      workbenchWindow.owner.keepKeyboardInSight(owner, change, (tabId) => {
        // Opening an address gives the keyboard to its page, wherever it was opened.
        const surface =
          workbenchWindow.owner.read().windowState.scenesByOwnerKey[makeWorkbenchSceneKey(owner)]
            ?.panelSurfacesById[tabId];
        if (surface?.kind !== "browser" || isBlankBrowserUrl(surface.config.url)) return;
        browserSidebarRendererWebviewManager.focusPage({
          browserConversationId: makeWorkbenchBrowserConversationId(owner),
          browserViewScopeId: windowSessionId,
          browserTabId: surface.config.browserTabId,
        });
      }),
    hasConversation(sessionId) {
      return hasSessionConversation(sessionCatalog.findById(sessionId)?.domain ?? null);
    },
    setScene(owner, update) {
      workbenchWindow.setScene(owner, update);
    },
    setSceneAndSelect(owner, update, location) {
      workbenchWindow.setSceneAndNavigate(owner, update, location);
    },
    selectLocation(location) {
      workbenchWindow.navigate(location);
    },
    preview: {
      prepareReplace: (owner, entry) => prepareWorkbenchSceneSurfaceClose(owner, entry.surface),
      list(owner) {
        const state = workbenchWindow.owner.read();
        const scene =
          state.windowState.scenesByOwnerKey[makeWorkbenchSceneKey(owner)] ??
          materializeInitialWorkbenchScene(owner);
        return listWorkbenchScenePreviewEntries(
          scene,
          state.ephemeralPanels.previewSurfacesByPanel,
          state.ephemeralPanels.tabOrderByPanelGroup,
        );
      },
      set(owner, panelId, leafId, surface, targetIndex) {
        if (surface && targetIndex !== undefined) {
          const scene =
            workbenchWindow.owner.read().windowState.scenesByOwnerKey[makeWorkbenchSceneKey(owner)];
          if (scene)
            panelController.updateTabOrderByPanelGroup((current) =>
              orderWorkbenchScenePreview(scene, panelId, leafId, surface.id, targetIndex, current),
            );
        }
        const slotKey = makeWorkbenchScenePreviewSlotKey(owner, panelId, leafId);
        const next = {
          ...workbenchWindow.owner.read().ephemeralPanels.previewSurfacesByPanel,
        };
        if (surface) {
          next[slotKey] = surface;
        } else {
          delete next[slotKey];
        }
        panelController.updatePreviewSurfacesByPanel(next);
      },
    },
  });
  const {
    previewTabsByPanel,
    previewSurfacesByPanel,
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
    activePlanKeyBySession,
    panelCollapsedOverrides,
    tabOrderByPanelGroup,
  } = panelController;
  const projectScenePresentation = activeProjectScene
    ? projectWorkbenchScenePreviews(
        activeProjectScene,
        previewSurfacesByPanel,
        tabOrderByPanelGroup,
      )
    : null;
  const singletonScenePresentation = activeSingletonScene
    ? projectWorkbenchScenePreviews(
        activeSingletonScene,
        previewSurfacesByPanel,
        tabOrderByPanelGroup,
      )
    : null;
  const libraryScenePresentation = activeLibraryScene ? singletonScenePresentation : null;
  const activeOwnedScenePresentation = projectScenePresentation ?? singletonScenePresentation;
  const sceneTabLocationOf = useContentTabLocations(
    [projectScenePresentation, libraryScenePresentation].flatMap((presentation) =>
      presentation ? listWorkbenchSceneTabSurfaces(presentation.scene) : [],
    ),
    projects,
  );
  const projectScenePresentedPageIds = projectScenePresentation
    ? collectWorkbenchScenePresentedPageIds(projectScenePresentation.scene)
    : new Set<string>();
  const libraryScenePresentedPageIds = libraryScenePresentation
    ? collectWorkbenchScenePresentedPageIds(libraryScenePresentation.scene)
    : new Set<string>();
  const librarySceneNavigation = useLibrarySceneNavigation(libraryScenePresentation?.scene ?? null);
  const [pageTitleStore] = useState(createPageTitleProjectionStore);
  const [panelTabPresentationRegistry] = useState(() => new PanelTabPresentationRegistry());
  const panelTabPresentationControllerKeysRef = useRef(new Set<string>());
  const [headerLeftWidth, setHeaderLeftWidth] = useState(0);
  const [titlebarHost, setTitlebarHost] = useState<HTMLElement | null>(null);
  const [, setHeaderLeftRailWidth] = useState(0);
  const [headerRightWidth, setHeaderRightWidth] = useState(
    RIGHT_PANEL_HEADER_FALLBACK_SPACER_WIDTH_PX,
  );
  const [, setHeaderRightRailWidth] = useState(RIGHT_PANEL_HEADER_FALLBACK_RAIL_WIDTH_PX);
  const [threadScopeIdentityRegistry] = useState(createThreadScopeIdentityRegistry);
  const [projectAgentDockMaterializer] = useState(createProjectAgentDockMaterializer);
  const [projectAgentDockQuery, setProjectAgentDockQuery] = useState("");
  const [projectAgentDockGroupHost] = useState(createRightPanelOverlayHost);
  const terminalSessionVersion = useTerminalSessionStoreVersion();
  const {
    threadSummaryPanelPinnedOpen,
    toggleThreadSummaryPanelPinnedOpen,
    threadQueueFollowUpsEnabled,
    handleThreadQueueFollowUpsEnabledChange,
    composerEnterBehavior,
    handleComposerEnterBehaviorChange,
    worktreeStartMode,
    handleWorktreeStartModeChange,
    worktreeAutoBranchPrefix,
    handleWorktreeAutoBranchPrefixChange,
    taskShorthandPagePromotionEnabled,
    handleTaskShorthandPagePromotionEnabledChange,
  } = useWorkbenchPreferences();
  useEffect(
    () => () => {
      panelTabPresentationRegistry.dispose();
    },
    [panelTabPresentationRegistry],
  );
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  useEffect(() => {
    if (commandPaletteOpen) recordFeatureUsed("command_palette");
  }, [commandPaletteOpen]);
  const [keyboardShortcutHelpOpen, setKeyboardShortcutHelpOpen] = useState(false);
  const [commandPaletteOpenRequest, setCommandPaletteOpenRequest] = useState({
    tick: 0,
    mode: "root" as CommandMenuMode,
    initialQuery: undefined as string | undefined,
  });
  const workbenchRootRef = useRef<HTMLDivElement | null>(null);
  const firstRun = useFirstRunPresentation({
    settingsOpen: workbenchWindow.location.kind === "settings",
  });
  useApplicationPending(firstRun.undecided);
  const pinningPreviewTabIdsRef = useRef<Set<string>>(new Set());
  const focusedPanelGroupRef = workbenchWindow.owner.focusedPanelGroupRef;
  const panelTabShortcutStateRef = useRef<WorkbenchPanelTabShortcutState | null>(null);
  const panelGroupTabsRef = useRef<PanelGroupTabsByPanel>({
    right: { itemsByLeafId: {}, activeTabIdsByLeafId: {} },
    bottom: { itemsByLeafId: {}, activeTabIdsByLeafId: {} },
  });
  const pendingWorkbenchCommandInvocationsRef = useRef<WorkbenchCommandInvocation[]>([]);
  const presentedSessionRef = useRef<ProjectSession | null>(null);
  const activeThreadWaitersRef = useRef(
    new Set<{
      threadId: string;
      resolve: (session: ProjectSession | null) => void;
    }>(),
  );
  const noticeActionChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const shellAtMediumWidthRef = useRef(false);
  const shellAtNarrowWidthRef = useRef(false);
  const pinnedProjectsSectionCollapsed = sidebarState.sections.pinned;
  const pagesSectionCollapsed = sidebarState.sections.pages;
  const projectsSectionCollapsed = sidebarState.sections.projects;
  const chatsSectionCollapsed = sidebarState.sections.chats;
  const [pendingWorktrees, setPendingWorktrees] = useState<CodexPendingWorktreeEntry[]>([]);
  const [pendingStableWorktrees, setPendingStableWorktrees] = useState<StableWorktreeEntry[]>([]);
  const [reopenStableWorktreeAfterSettingsId, setReopenStableWorktreeAfterSettingsId] = useState<
    string | null
  >(null);
  const [
    reopenPendingWorktreeAfterSettingsClientThreadId,
    setReopenPendingWorktreeAfterSettingsClientThreadId,
  ] = useState<string | null>(null);
  const closePendingWorktreeRoute = useCallback(() => {
    setPendingWorktreeClientThreadId(null);
  }, [setPendingWorktreeClientThreadId]);
  useEffect(() => {
    // Worktrees still being prepared belong to this desktop's own chats; a hosted chat's host
    // prepares its own.
    if (isHostedChat()) return undefined;
    let disposed = false;
    let receivedSubscription = false;
    const applyEntries = (entries: readonly CodexPendingWorktreeEntry[]) => {
      if (disposed) return;
      setPendingWorktrees([...entries]);
      setPendingStableWorktrees(listStableWorktrees(entries));
    };
    const unsubscribe = pendingWorktreeRouteTransport.subscribe((entries) => {
      receivedSubscription = true;
      applyEntries(entries);
    });
    void listPendingWorktrees()
      .then((entries) => {
        if (receivedSubscription) return;
        applyEntries(entries);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);
  useEffect(
    () =>
      subscribeCodexPendingWorktreeWarnings((event) => {
        toast.danger(event.message);
      }),
    [],
  );
  const [localEnvironmentSettingsInitial, setLocalEnvironmentSettingsInitial] = useState<{
    projectId: string | null;
    configPath: string | null;
  } | null>(null);
  const [processManagerOpen, setProcessManagerOpen] = useState(false);
  const codexAccount = useLocalConversationAccount();
  const codexConnection = useLocalConversationConnection();
  const codexAccountActions = useCodexAccountActions();
  const reducedMotion = useResolvedReducedMotion();
  const sidebarChrome = useWorkbenchSidebarChrome({
    routeHostsSidebar: workbenchWindow.location.kind !== "settings" && !activePlugin,
    persistedCollapsed: sidebar?.collapsed,
    persistedWidth: sidebar?.width,
    reducedMotion,
    workbenchRootRef,
    onCollapsedChange: setSidebarCollapsed,
    onWidthChange: setSidebarWidth,
  });
  const {
    applySidebarWidth,
    floatingSidebarResizing,
    getWindowZoom,
    motion: realSidebarMotion,
    peekArea,
    peekDestination,
    setFloatingSidebarResizing,
    setPeekHeld,
    setSidebarCollapsed: setSidebarCollapsedWithCodexState,
    setSidebarClickInFlight,
    sidebarAnimating,
    sidebarClickInFlight,
    sidebarLogicalCollapsed,
    sidebarOpen,
    sidebarWidth,
    toggleSidebarCollapsed,
  } = sidebarChrome;

  const activeProject = selectedProjectSceneId
    ? selectedProjectQuery.isSuccess
      ? projectCatalog.project(selectedProjectQuery.data)
      : (projects.find((project) => project.id === selectedProjectSceneId) ?? null)
    : sessionCatalog.activeProject;
  // Read only the current destination's schema, shared with Move to. Removing Status turns
  // the Project's primary Source into a collection and keeps its database vocabulary.
  const destinationStages = useProjectDestinationStages(
    activeProject?.defaultDatabaseViewId ? [activeProject] : [],
  );
  const taskProject =
    activeProject && destinationStages.optionsByProjectId.get(activeProject.id)?.length
      ? activeProject
      : null;
  const panelActions = taskProject ? PROJECT_TASK_PANEL_ACTIONS : PANEL_NEW_TAB_ACTIONS;
  const projectAgentDockCollection = selectedProjectSceneId
    ? (sessionCollectionsByProject[selectedProjectSceneId] ?? null)
    : null;
  const projectAgentDockPendingWorktree = resolveProjectAgentDockPendingWorktree(
    pendingWorktrees,
    projectAgentDockBoundSessionId,
    Boolean(projectAgentDockExactSession?.thread),
  );
  const projectAgentDockPendingWorktreeModel = projectAgentDockPendingWorktree
    ? buildProjectAgentDockPendingWorktreeModel(projectAgentDockPendingWorktree)
    : null;
  const projectAgentDockModel = (() => {
    if (!selectedProjectSceneId || !activeProjectScene?.agentDock || !projectAgentDockCollection) {
      return null;
    }
    return buildProjectAgentDockModel(
      {
        projectId: selectedProjectSceneId,
        dock: activeProjectScene.agentDock,
        summaries: projectAgentDockCollection.presentations.map((presentation) =>
          projectSessionToSummary(presentation.domain),
        ),
        exactSelectedSession: projectAgentDockExactSession
          ? projectSessionToSummary(projectAgentDockExactSession)
          : null,
        collectionState: projectAgentDockCollection.state,
        hasMore: projectAgentDockCollection.hasMore,
        query: projectAgentDockQuery,
      },
      intl,
    );
  })();
  const projectAgentDockSession = (() => {
    if (!activeProjectScene?.agentDock || !selectedProjectSceneId) return null;
    if (activeProjectScene.agentDock.binding.kind === "new") {
      const domain = createProjectAgentDockDraftSession(
        selectedProjectSceneId,
        activeProjectScene.agentDock.newDraftId,
      );
      return presentWorkbenchSession({
        domain,
        scene: materializeInitialWorkbenchScene({
          kind: "session",
          sessionId: domain.id,
        }),
      });
    }
    if (!projectAgentDockExactSession) return null;
    return presentWorkbenchSession({
      domain: projectAgentDockExactSession,
      scene: resolveSessionScene(projectAgentDockExactSession),
    });
  })();
  const projectAgentDockThreadScope = (() => {
    if (!activeProjectScene?.agentDock) return null;
    if (activeProjectScene.agentDock.binding.kind === "new") {
      return resolveProjectDraftThreadScopeDescriptor(
        threadScopeIdentityRegistry,
        activeProjectScene.agentDock.newDraftId,
      );
    }
    if (!projectAgentDockExactSession) return null;
    return resolveProjectSessionThreadScopeDescriptor(
      threadScopeIdentityRegistry,
      projectAgentDockExactSession,
      projectAgentDockPendingWorktree?.clientThreadId ?? null,
    );
  })();
  const updateProjectAgentDock = useCallback(
    (
      projectId: string,
      update: (
        dock: NonNullable<WorkbenchSceneSnapshot["agentDock"]>,
      ) => NonNullable<WorkbenchSceneSnapshot["agentDock"]>,
    ) => {
      const owner = { kind: "project", projectId } as const;
      workbenchWindow.setScene(
        owner,
        (stored) => {
          const scene = stored ?? materializeInitialWorkbenchScene(owner);
          if (!scene.agentDock) return scene;
          return {
            ...scene,
            agentDock: update(scene.agentDock),
          };
        },
        { recordHistory: false },
      );
    },
    [workbenchWindow],
  );
  const updateComposerOverlay = useCallback(
    (owner: WorkbenchSceneOwner, patch: Partial<WorkbenchComposerOverlayState>) => {
      workbenchWindow.setScene(
        owner,
        (stored) => {
          const scene = stored ?? materializeInitialWorkbenchScene(owner);
          const current = scene.composerOverlay;
          const next = { ...current, ...patch };
          if (
            next.visible === current.visible &&
            next.dock === current.dock &&
            next.minimizedDock === current.minimizedDock
          ) {
            return scene;
          }
          return { ...scene, composerOverlay: next };
        },
        { recordHistory: false },
      );
    },
    [workbenchWindow],
  );
  const updateProjectAgentDockOverlay = (patch: Partial<WorkbenchComposerOverlayState>) => {
    if (!selectedProjectSceneId) return;
    updateComposerOverlay({ kind: "project", projectId: selectedProjectSceneId }, patch);
  };
  const selectProjectAgentDockTarget = (row: ProjectAgentDockTargetRow) => {
    if (!selectedProjectSceneId || row.selected) return;
    const draftId = activeProjectScene?.agentDock?.newDraftId;
    const chat = row.sessionId
      ? { kind: "session" as const, sessionId: row.sessionId }
      : draftId
        ? { kind: "project-draft" as const, projectId: selectedProjectSceneId, draftId }
        : null;
    const focus = beginWorkbenchFocus();
    updateProjectAgentDock(selectedProjectSceneId, (dock) => ({
      ...dock,
      binding:
        row.kind === "new" ? { kind: "new" } : { kind: "session", sessionId: row.sessionId! },
    }));
    if (chat)
      workbenchWindow.focusLanding.request(
        { kind: "dock", projectId: selectedProjectSceneId, chat },
        focus,
      );
  };
  const materializeProjectAgentDockDraft = async (input: {
    readonly projectId: string;
    readonly draftId: string;
  }): Promise<ProjectSessionDomain> =>
    projectAgentDockMaterializer.materialize(input, {
      ensureDefaultDraft: async (projectId) =>
        (await sessionCatalog.ensureDefaultDraft(projectId)).domain,
    });
  const commitMaterializedProjectAgentDockDraft = (input: {
    readonly projectId: string;
    readonly draftId: string;
    readonly sessionId: string;
  }) => {
    composerDraftIntents.materializeProjectDraft(
      { kind: "project-draft", projectId: input.projectId, draftId: input.draftId },
      input.sessionId,
    );
    const owner = { kind: "project", projectId: input.projectId } as const;
    workbenchWindow.setScene(
      owner,
      (stored) => {
        const scene = stored ?? materializeInitialWorkbenchScene(owner);
        const dock = scene.agentDock;
        if (!dock || dock.newDraftId !== input.draftId) return scene;
        return {
          ...scene,
          agentDock: {
            ...dock,
            newDraftId: createProjectAgentDockDraftId(),
            binding:
              dock.binding.kind === "new"
                ? { kind: "session", sessionId: input.sessionId }
                : dock.binding,
          },
        };
      },
      { recordHistory: false },
    );
  };
  useEffect(() => {
    if (!selectedProjectSceneId || !projectAgentDockBoundSessionId) return;
    if (!projectAgentDockSessionQuery.isSuccess) return;
    if (projectAgentDockExactSession) return;
    updateProjectAgentDock(selectedProjectSceneId, (dock) => ({
      ...dock,
      binding: { kind: "new" },
    }));
  }, [
    projectAgentDockBoundSessionId,
    projectAgentDockExactSession,
    projectAgentDockSessionQuery.isSuccess,
    selectedProjectSceneId,
    updateProjectAgentDock,
  ]);
  const [previousDockProjectId, setPreviousDockProjectId] = useState(selectedProjectSceneId);
  if (previousDockProjectId !== selectedProjectSceneId) {
    setPreviousDockProjectId(selectedProjectSceneId);
    setProjectAgentDockQuery("");
  }
  const activeSessions = useMemo(
    () => (activeProject ? (sessionsByProject[activeProject.id] ?? []) : []),
    [activeProject, sessionsByProject],
  );
  // Runtime-bound Sessions name their root through execution, not a native Thread link.
  const activeThreadId = sessionExecutionThreadId(activeSession);
  useLayoutEffect(() => {
    presentedSessionRef.current = activeSession;
  }, [activeSession]);
  useEffect(() => {
    const session = presentedSessionRef.current;
    if (!activeThreadId || !session) return;
    for (const waiter of [...activeThreadWaitersRef.current]) {
      if (waiter.threadId !== activeThreadId) continue;
      activeThreadWaitersRef.current.delete(waiter);
      waiter.resolve(session);
    }
  }, [activeThreadId]);
  useEffect(
    () => () => {
      for (const waiter of activeThreadWaitersRef.current) waiter.resolve(null);
      activeThreadWaitersRef.current.clear();
    },
    [],
  );
  /** The Session presenting `threadId` once navigation commits, or null if it never does. */
  const waitForThreadSession = useCallback((threadId: string): Promise<ProjectSession | null> => {
    const presented = presentedSessionRef.current;
    if (presented && sessionExecutionThreadId(presented) === threadId)
      return Promise.resolve(presented);
    return new Promise((resolve) => {
      let settled = false;
      const waiter = {
        threadId,
        resolve: (session: ProjectSession | null) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeoutId);
          resolve(session);
        },
      };
      const timeoutId = window.setTimeout(() => {
        activeThreadWaitersRef.current.delete(waiter);
        waiter.resolve(null);
      }, 10_000);
      activeThreadWaitersRef.current.add(waiter);
    });
  }, []);
  const createSessionViewTab = async (
    input: WorkbenchTabCreateInput,
  ): Promise<WorkbenchTabProjection | null> => {
    if (!activeSession || input.sessionId !== activeSession.id) return null;
    const commands = sceneCommands;
    if (!commands) return null;
    const surface = workbenchSurfaceFromCreateInput(input);
    const sceneOwner = { kind: "session" as const, sessionId: input.sessionId };
    const scene =
      workbenchWindow.owner.read().windowState.scenesByOwnerKey[makeWorkbenchSceneKey(sceneOwner)];
    if (!scene) return null;
    const { id, state: _state, stateKey: _stateKey, ...opening } = surface;
    const receipt = await commands.execute(
      sceneOwner,
      {
        kind: "open_tab",
        panelId: input.panelId,
        groupId: input.targetLeafId ?? scene.panels[input.panelId].layout.activeLeafId,
        surface: opening,
      },
      {
        surfaceId: id,
        open: {
          presentation: input.presentation,
          targetIndex: input.targetIndex,
          openerTabId: input.openerTabId,
        },
      },
    );
    if (receipt.error || !receipt.tabId) return null;
    const next =
      workbenchWindow.owner.read().windowState.scenesByOwnerKey[makeWorkbenchSceneKey(sceneOwner)];
    return next
      ? (presentWorkbenchSessionDomainWithScene(activeSession, next).tabs.find(
          (candidate) => candidate.id === receipt.tabId,
        ) ?? null)
      : null;
  };
  const openSideChatSurface = async (input: SideChatSurfaceOpenInput): Promise<string | null> => {
    const commands = sceneCommands;
    if (!commands) return null;
    const sceneOwner = { kind: "session" as const, sessionId: input.sourceSessionId };
    const scene =
      workbenchWindow.owner.read().windowState.scenesByOwnerKey[makeWorkbenchSceneKey(sceneOwner)];
    if (!scene) return null;
    const panelId = input.panelId ?? "right";
    const layout = scene.panels[panelId].layout;
    const panelHadTabs = listWorkbenchPanelLeaves(layout).some((leaf) =>
      leaf.tabIds.some((tabId) => tabId !== scene.primary?.id),
    );
    const receipt = await commands.execute(
      sceneOwner,
      {
        kind: "open_tab",
        panelId,
        groupId:
          input.leafId && findWorkbenchPanelLeaf(layout, input.leafId)
            ? input.leafId
            : layout.activeLeafId,
        surface: {
          kind: "side_chat",
          titleSnapshot: input.title,
          config: { sessionId: input.sideChatSessionId },
        },
      },
      input.presentation === "background" ? { open: { presentation: "background" } } : undefined,
    );
    if (receipt.error || !receipt.tabId) return null;
    const placed = readWorkbenchAgentContext(workbenchWindow.owner.read(), sceneOwner)?.tabs.find(
      (tab) => tab.tabId === receipt.tabId,
    );
    // A tab that returns on its own leaves a panel the person hid with tabs in it hidden; a panel
    // that closed because it had nothing left to show opens again with it.
    if (placed?.panelId && (input.presentation !== "background" || !panelHadTabs))
      panelController.updatePanelCollapsedOverrides((current) => {
        const slotKey = makeWorkbenchSessionPanelSlotKey(input.sourceSessionId, placed.panelId!);
        return current[slotKey] === false ? current : { ...current, [slotKey]: false };
      });
    return receipt.tabId;
  };
  const updateSessionViewTab = (
    tabId: string,
    patch: WorkbenchSurfaceUpdatePatch,
  ): WorkbenchTabProjection | null => {
    if (!activeSession) return null;
    const current = resolveSessionScene(activeSession);
    const surface = current.panelSurfacesById[tabId];
    if (!surface) return null;
    const nextSurface = applyWorkbenchSurfacePatch(surface, patch);
    const next = panelController.durable.updateTab(activeSession, tabId, nextSurface);
    return (
      presentWorkbenchSessionDomainWithScene(activeSession, next).tabs.find(
        (candidate) => candidate.id === tabId,
      ) ?? null
    );
  };
  const activeRenderSession = activeSession;
  const activeSessionScene = activeSession ? resolveSessionScene(activeSession) : null;
  const presentedScene = activeSessionScene ?? activeOwnedScene;
  useEffect(() => {
    recordPresentedSurfaces(presentedScene);
  }, [presentedScene]);
  const updateActiveSessionComposerOverlay = useCallback(
    (patch: Partial<WorkbenchComposerOverlayState>) => {
      if (!activeSession) return;
      updateComposerOverlay({ kind: "session", sessionId: activeSession.id }, patch);
    },
    [activeSession, updateComposerOverlay],
  );
  const automations = useAutomations();
  const [pageAutomation, setPageAutomation] = useState<PageAutomationRequest | null>(null);
  const {
    applySnapshot: applySidebarThreadSnapshot,
    model: sidebarThreadModel,
    refresh: refreshSidebarThreadSnapshot,
    setPinned: setSidebarThreadPinned,
  } = useSidebarThreadSyncModel({
    projects,
  });
  const sidebarArchivePendingKeys = sidebarState.archivePendingKeys;
  const knownSessions = useMemo(
    () => [...Object.values(sessionsByProject).flat(), ...projectlessSessions],
    [projectlessSessions, sessionsByProject],
  );
  // The open chat can be older than the loaded catalog, yet it is the first one a Page joins.
  const pageStageRelatedChatCandidates = useMemo(
    () =>
      presentPageStageRelatedChatCandidates(
        activeSession ? [...knownSessions, activeSession] : knownSessions,
        projects,
        intl,
      ),
    [activeSession, intl, knownSessions, projects],
  );
  const processManagerThreads = useMemo<CodexBackgroundTerminalProcessThreadRef[]>(() => {
    const seen = new Set<string>();
    const refs: CodexBackgroundTerminalProcessThreadRef[] = [];
    for (const session of knownSessions) {
      const threadId = session.thread?.threadId;
      if (!threadId || seen.has(threadId)) {
        continue;
      }
      seen.add(threadId);
      refs.push({
        threadId,
        title: presentSessionTitle(session, intl),
      });
    }
    return refs;
  }, [intl, knownSessions]);
  const processManagerThreadIds = useMemo(
    () => processManagerThreads.map((thread) => thread.threadId),
    [processManagerThreads],
  );
  const processManagerConversationsById = useConversationSubset(processManagerThreadIds);
  const executeSceneCommand = sceneCommands.execute;
  useWorkbenchAgentBridge(
    workbenchWindow.owner,
    {
      resolveSessionProjectId: (sessionId) => sessionCatalog.findById(sessionId)?.domain.projectId,
    },
    sceneCommands.executor,
  );
  const codexAppServerRegistry = useCodexAppServerRegistry();
  const [pageStageHistoryModal, setPageStageHistoryModal] =
    useState<PageStageHistoryModalContext | null>(null);
  const activeSessionPanelModel = useMemo(
    () =>
      activeRenderSession
        ? buildSessionPanelRenderModel({
            session: activeRenderSession,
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
            tabOrderByPanelGroup,
          })
        : null,
    [
      activePlanKeyBySession,
      tabOrderByPanelGroup,
      activeRenderSession,
      automationActiveTabByPanel,
      automationTabsBySession,
      backgroundAgentActiveTabByPanel,
      backgroundAgentTabsBySession,
      mcpAppActiveTabByPanel,
      mcpAppTabsBySession,
      panelCollapsedOverrides,
      planActiveTabByPanel,
      planTabsBySession,
      previewTabsByPanel,
      processOutputActiveTabByPanel,
      processOutputTabsBySession,
      imageEditorActiveTabByPanel,
      imageEditorTabsBySession,
      sideChatActiveTabByPanel,
      sideChatTabsBySession,
    ],
  );
  const activePanelOwnerKey =
    activeOwnedSceneKey ??
    (activeSession
      ? makeWorkbenchSceneKey({
          kind: "session",
          sessionId: activeSession.id,
        })
      : null);
  const rightPanel = activeOwnedScene?.panels.right ?? activeSessionPanelModel?.rightPanel ?? null;
  const bottomPanel =
    activeOwnedScene?.panels.bottom ?? activeSessionPanelModel?.bottomPanel ?? null;
  const rightPanelCollapsed =
    rightPanel && activePanelOwnerKey
      ? (panelCollapsedOverrides[makeWorkbenchPanelSlotKey(activePanelOwnerKey, "right")] ??
        rightPanel.collapsed)
      : true;
  const bottomPanelCollapsed =
    bottomPanel && activePanelOwnerKey
      ? (panelCollapsedOverrides[makeWorkbenchPanelSlotKey(activePanelOwnerKey, "bottom")] ??
        bottomPanel.collapsed)
      : true;
  const sidePanelOpen = !rightPanelCollapsed;
  const bottomPanelOpen = !bottomPanelCollapsed;
  if (pageStageHistoryModal) {
    const historyTab =
      presentedScene &&
      (presentedScene.panelSurfacesById[pageStageHistoryModal.surfaceId] ??
        listWorkbenchScenePreviewEntries(presentedScene, previewSurfacesByPanel).find(
          (entry) => entry.surface.id === pageStageHistoryModal.surfaceId,
        )?.surface);
    if (
      historyTab?.kind !== "page_stage" ||
      !presentedScene ||
      !matchesPageStageHistory(
        pageStageHistoryModal,
        presentedScene.owner,
        historyTab.id,
        historyTab.config.pageId,
      )
    )
      setPageStageHistoryModal(null);
  }
  const closePageStageHistoryModal = useCallback(() => {
    setPageStageHistoryModal(null);
  }, []);
  const rightActiveRenderableTab = activeSessionPanelModel?.rightActiveRenderableTab ?? null;
  const rightPanelFullWidth = sidePanelOpen && (rightPanel?.size.fullWidth ?? false);
  const { preferredSide: preferredSessionContentSide, update: updatePreferredSessionContentSide } =
    useSessionContentSidePreference();
  // Only a Session places its content beside its Conversation; other Scenes are full-width stacks.
  const sessionWorkspace =
    !activeOwnedSceneOwner && activeSessionPanelModel
      ? resolveSessionWorkspacePresentation({
          collapsed: rightPanelCollapsed,
          fullWidth: activeSessionPanelModel.rightPanel.size.fullWidth ?? false,
          side: activeSessionPanelModel.rightPanel.side,
          preferredSide: preferredSessionContentSide,
        })
      : null;
  /** Full view, whichever surface fills it; the content panel's tab strip stays in the titlebar. */
  const rightPanelFullView = sessionWorkspace
    ? sessionWorkspace.layout === "full"
    : rightPanelFullWidth;
  const sessionConversationFillsFullView = sessionWorkspace?.fullViewSurface === "conversation";
  const sessionContentSide = sessionWorkspace?.contentSide ?? "right";
  const activeImageEditorOwnsRootComposer = Boolean(
    rightActiveRenderableTab &&
    isRootThreadRightPanelComposerOverlayEligibleTab(rightActiveRenderableTab) &&
    ("kind" in rightActiveRenderableTab
      ? rightActiveRenderableTab.kind === "image_editor"
      : "imageEditor" in rightActiveRenderableTab),
  );
  const rightPanelComposerOverlayEnabled = Boolean(
    activeSession &&
    sidePanelOpen &&
    rightPanelFullWidth &&
    (activeImageEditorOwnsRootComposer || hasSessionConversation(activeSession)) &&
    isRootThreadRightPanelComposerOverlayEligibleTab(rightActiveRenderableTab),
  );
  const shellCanNavigateBack = workbenchWindow.canNavigateBack;
  const shellCanNavigateForward = workbenchWindow.canNavigateForward;
  /** Back always leaves Settings, even when it was the window's first destination. */
  const windowCanNavigateBack = shellCanNavigateBack || settingsPath !== null;
  const isMacPlatform =
    typeof navigator !== "undefined" && navigator.platform.toUpperCase().includes("MAC");
  const applicationMenuBarEnabled =
    typeof document !== "undefined" &&
    document.documentElement.dataset.codexOs === "win32" &&
    document.documentElement.dataset.codexWindowType === "electron";
  const {
    appShellHeaderEdgeScroll,
    appShellMainContentLayout,
    bottomPanelAnimatedHeightCss,
    bottomPanelHeight,
    bottomPanelMotion,
    bottomPanelRequestedHeight,
    effectiveHeaderLeftWidth,
    headerLeftFallbackRailWidth,
    headerLeftFallbackWidth,
    headerLeftShellSlotMinWidth,
    headerLeftShellSlotWidth,
    leftHeaderContentWidth,
    mainContentTargetWidth,
    realSidebarMounted,
    regularRightPanelWidth,
    rightHeaderShellSlotWidth,
    rightPanelMotion,
    rightPanelRequestedWidth,
    rightPanelTargetWidth,
    safeHeaderLeftWidth,
    safeHeaderRightWidth,
    shellBodySize,
    workspaceHeaderLeft,
    shellMainContentWidth,
    shellWidthClass,
    threadSummaryPanelLayoutMode,
  } = useWorkbenchChromeLayout({
    panelOwnerKey: activePanelOwnerKey,
    hasActiveSession: Boolean(activeSession),
    destinationRouteOpen: Boolean(activePlugin ?? automationsPath ?? insightsPath ?? settledPath),
    bottomPanelOpen,
    bottomPanelRequestedHeight: bottomPanel?.size.heightPx ?? null,
    headerLeftWidth,
    isMacPlatform,
    applicationMenuBarEnabled,
    reducedMotion,
    rightPanelFullWidth,
    rightPanelFullView,
    rightPanelSide: sessionContentSide,
    rightPanelOpen: sidePanelOpen,
    rightPanelRequestedWidth: rightPanel?.size.widthPx ?? null,
    rootRef: workbenchRootRef,
    sidebarLogicalCollapsed,
    sidebarMotion: realSidebarMotion,
    sidebarOpen,
    settingsSidebarWidth: settingsPath === null ? null : sidebarWidth,
  });
  useEffect(() => {
    onNavigationStateChange?.({
      canNavigateBack: windowCanNavigateBack,
      canNavigateForward: shellCanNavigateForward,
    });
  }, [onNavigationStateChange, windowCanNavigateBack, shellCanNavigateForward]);

  const [previousPendingWorktreeId, setPreviousPendingWorktreeId] = useState(
    pendingWorktreeClientThreadId,
  );
  if (previousPendingWorktreeId !== pendingWorktreeClientThreadId) {
    setPreviousPendingWorktreeId(pendingWorktreeClientThreadId);
    if (pendingWorktreeClientThreadId) setLocalEnvironmentSettingsInitial(null);
  }

  const handleCodexAccountLogout = useCallback(async () => {
    await codexAccountActions.logout();
  }, [codexAccountActions]);
  const handleCodexAccountErrorMessage = useCallback((message: string | null) => {
    if (!message) return;
    toast.danger(message);
  }, []);
  useEffect(() => {
    if (!activePanelOwnerKey || !rightPanel || !bottomPanel) {
      updatePanelCollapsedOverrides((current) =>
        Object.keys(current).length === 0 ? current : {},
      );
      return;
    }

    const rightKey = makeWorkbenchPanelSlotKey(activePanelOwnerKey, "right");
    const bottomKey = makeWorkbenchPanelSlotKey(activePanelOwnerKey, "bottom");
    updatePanelCollapsedOverrides((current) => {
      const rightMatches = current[rightKey] === rightPanel.collapsed;
      const bottomMatches = current[bottomKey] === bottomPanel.collapsed;
      if (!rightMatches && !bottomMatches) {
        return current;
      }

      const next = { ...current };
      if (rightMatches) delete next[rightKey];
      if (bottomMatches) delete next[bottomKey];
      return next;
    });
  }, [activePanelOwnerKey, bottomPanel, rightPanel, updatePanelCollapsedOverrides]);

  const openSettings = useCallback(() => {
    closePendingWorktreeRoute();
    setAutomationsPath(null);
    setReopenStableWorktreeAfterSettingsId(null);
    setReopenPendingWorktreeAfterSettingsClientThreadId(null);
    setLocalEnvironmentSettingsInitial(null);
    setSettingsPath(buildSettingsPath("general-settings"));
  }, [closePendingWorktreeRoute, setAutomationsPath, setSettingsPath]);

  const openBrowserSettings = useCallback(
    (destination: BrowserSettingsDestination) => {
      closePendingWorktreeRoute();
      setAutomationsPath(null);
      setReopenStableWorktreeAfterSettingsId(null);
      setReopenPendingWorktreeAfterSettingsClientThreadId(null);
      setLocalEnvironmentSettingsInitial(null);
      setSettingsPath(resolveBrowserSettingsDestination(destination));
    },
    [closePendingWorktreeRoute, setAutomationsPath, setSettingsPath],
  );

  const openSettingsPath = useCallback(
    (path: string) => {
      closePendingWorktreeRoute();
      setAutomationsPath(null);
      setReopenStableWorktreeAfterSettingsId(null);
      setReopenPendingWorktreeAfterSettingsClientThreadId(null);
      setLocalEnvironmentSettingsInitial(null);
      setSettingsPath(path);
    },
    [closePendingWorktreeRoute, setAutomationsPath, setSettingsPath],
  );

  const openSettingsAt = useCallback(
    (sectionId: Parameters<typeof buildSettingsPath>[0], anchor?: string) =>
      openSettingsPath(
        anchor ? buildSettingsAnchorPath(sectionId, anchor) : buildSettingsPath(sectionId),
      ),
    [openSettingsPath],
  );

  const openAgentSettings = useCallback(
    (kind?: AgentSettingsKind, instanceId?: string) =>
      openSettingsPath(buildAgentSettingsPath(kind, instanceId)),
    [openSettingsPath],
  );

  const openKeyboardShortcutsSettings = useCallback(() => {
    closePendingWorktreeRoute();
    setAutomationsPath(null);
    setReopenStableWorktreeAfterSettingsId(null);
    setReopenPendingWorktreeAfterSettingsClientThreadId(null);
    setLocalEnvironmentSettingsInitial(null);
    setSettingsPath(buildSettingsPath("keyboard-shortcuts"));
  }, [closePendingWorktreeRoute, setAutomationsPath, setSettingsPath]);

  const openVoiceSettings = useCallback(
    (recordingId?: string) => {
      closePendingWorktreeRoute();
      setAutomationsPath(null);
      setReopenStableWorktreeAfterSettingsId(null);
      setReopenPendingWorktreeAfterSettingsClientThreadId(null);
      setLocalEnvironmentSettingsInitial(null);
      const path = buildSettingsPath("voice");
      setSettingsPath(recordingId ? `${path}?recording=${encodeURIComponent(recordingId)}` : path);
    },
    [closePendingWorktreeRoute, setAutomationsPath, setSettingsPath],
  );

  useEffect(() => subscribeDictationRecordingNavigation(openVoiceSettings), [openVoiceSettings]);

  const openKeyboardShortcutHelp = () => {
    setCommandPaletteOpen(false);
    setKeyboardShortcutHelpOpen(true);
  };

  const toggleSettings = useCallback(() => {
    setAutomationsPath(null);
    setReopenStableWorktreeAfterSettingsId(null);
    setReopenPendingWorktreeAfterSettingsClientThreadId(null);
    setLocalEnvironmentSettingsInitial(null);
    setSettingsPath((current) => (current ? null : buildSettingsPath("general-settings")));
  }, [setAutomationsPath, setSettingsPath]);

  const openLocalEnvironmentsSettings = useCallback(
    (input?: {
      projectId?: string | null;
      configPath?: string | null;
      reopenStableWorktreeId?: string | null;
      reopenPendingWorktreeClientThreadId?: string | null;
    }) => {
      closePendingWorktreeRoute();
      setAutomationsPath(null);
      setReopenStableWorktreeAfterSettingsId(input?.reopenStableWorktreeId ?? null);
      setReopenPendingWorktreeAfterSettingsClientThreadId(
        input?.reopenPendingWorktreeClientThreadId ?? null,
      );
      setLocalEnvironmentSettingsInitial({
        projectId: input?.projectId ?? null,
        configPath: input?.configPath ?? null,
      });
      setSettingsPath(ENVIRONMENTS_SETTINGS_PATH);
    },
    [closePendingWorktreeRoute, setAutomationsPath, setSettingsPath],
  );

  const openStableWorktreeStatus = useCallback(
    (pendingWorktreeId: string) => {
      openModal(appHandle, StableWorktreeStatusDialog, {
        pendingWorktreeId,

        transport: ELECTRON_STABLE_WORKTREE_STATUS_TRANSPORT,
        onEditEnvironment: (entry) => {
          const sourceProject =
            projects.find(
              (project) =>
                project.primaryWorkspaceRoot === entry.sourceWorkspaceRoot ||
                localProjectSourceRoots(project.sources).includes(entry.sourceWorkspaceRoot),
            ) ?? null;
          openLocalEnvironmentsSettings({
            projectId: sourceProject?.id ?? null,
            configPath: entry.localEnvironmentConfigPath ?? null,
            reopenStableWorktreeId: entry.id,
          });
        },
        onOpenPendingWorktree: (clientThreadId) => {
          setSettingsPath(null);
          setLocalEnvironmentSettingsInitial(null);
          setAutomationsPath(null);
          setPendingWorktreeClientThreadId(clientThreadId);
        },
        onActionError: (error) => {
          toast.danger(
            error instanceof Error
              ? error.message
              : getIntl().formatMessage({
                  id: "workbench.workbenchRuntime.worktreeActionFailed",
                  defaultMessage: "Worktree action failed",
                }),
          );
        },
      });
    },
    [
      appHandle,
      openLocalEnvironmentsSettings,
      projects,
      setAutomationsPath,
      setPendingWorktreeClientThreadId,
      setSettingsPath,
    ],
  );

  const createStableWorktree = useCallback(
    async (project: Project, projectName: string) => {
      const isSourceCurrent = workbenchWindow.owner.holdPlace();
      const sourceWorkspaceRoot = project.primaryWorkspaceRoot?.trim();
      if (!sourceWorkspaceRoot) {
        throw new Error(
          getIntl().formatMessage({
            id: "workbench.workbenchRuntime.workspaceRootMissing",
            defaultMessage: "This project has no source workspace root.",
          }),
        );
      }
      const result = await createPendingWorktree(
        buildStableWorktreeCreateInput({
          sourceWorkspaceRoot,
          sourceWorkspaceRoots: localProjectSourceRoots(project.sources),
          label: projectName,
        }),
      );
      if (isSourceCurrent()) openStableWorktreeStatus(result.pendingWorktreeId);
    },
    [openStableWorktreeStatus, workbenchWindow.owner],
  );

  const openHooksSettings = useCallback(
    (target: CodexHooksSettingsTarget) => {
      closePendingWorktreeRoute();
      setAutomationsPath(null);
      setReopenStableWorktreeAfterSettingsId(null);
      setReopenPendingWorktreeAfterSettingsClientThreadId(null);
      setLocalEnvironmentSettingsInitial(null);
      setSettingsPath(buildCodexHooksSettingsPath(target));
    },
    [closePendingWorktreeRoute, setAutomationsPath, setSettingsPath],
  );

  const closeSettings = useCallback(() => {
    setSettingsPath(null);
    setLocalEnvironmentSettingsInitial(null);
    setReopenStableWorktreeAfterSettingsId(null);
    setReopenPendingWorktreeAfterSettingsClientThreadId(null);
    if (
      reopenStableWorktreeAfterSettingsId &&
      pendingStableWorktrees.some((entry) => entry.id === reopenStableWorktreeAfterSettingsId)
    ) {
      openStableWorktreeStatus(reopenStableWorktreeAfterSettingsId);
      return;
    }
    if (
      reopenPendingWorktreeAfterSettingsClientThreadId &&
      pendingWorktrees.some(
        (entry) =>
          "clientThreadId" in entry &&
          entry.clientThreadId === reopenPendingWorktreeAfterSettingsClientThreadId,
      )
    ) {
      setPendingWorktreeClientThreadId(reopenPendingWorktreeAfterSettingsClientThreadId);
    }
  }, [
    openStableWorktreeStatus,
    pendingStableWorktrees,
    pendingWorktrees,
    reopenPendingWorktreeAfterSettingsClientThreadId,
    reopenStableWorktreeAfterSettingsId,
    setPendingWorktreeClientThreadId,
    setSettingsPath,
  ]);

  // Explicit Inbox opens select Home even when another tab was active in that Scene.
  const openInbox = useCallback(
    async (focusComposer = true) => {
      const focus = beginWorkbenchFocus();
      closePendingWorktreeRoute();
      const home =
        workbenchWindow.scenesByOwnerKey[makeWorkbenchSceneKey(INBOX_SCENE_OWNER)]?.primary;
      if (!home) workbenchWindow.selectInbox();
      else
        await executeSceneCommand(
          INBOX_SCENE_OWNER,
          { kind: "activate_tab", tabId: home.id },
          { location: { kind: "inbox" } },
        );
      if (focusComposer && workbenchWindow.owner.read().windowState.location.kind === "inbox")
        workbenchWindow.focusLanding.request(inboxFocusTarget(LIBRARY_INBOX), focus);
    },
    [closePendingWorktreeRoute, executeSceneCommand, workbenchWindow],
  );
  /** The Inbox a capture from here lands in, named as the capture shows it. */
  const resolveInboxCaptureDestination = useCallback((): InboxCaptureDestination => {
    const scope = resolveInboxCaptureScope(workbenchWindow.location);
    const project =
      scope.kind === "project"
        ? (projects.find((candidate) => candidate.id === scope.projectId) ?? null)
        : null;
    return project
      ? {
          scope,
          project: {
            name:
              project.name.trim() ||
              getIntl().formatMessage({
                id: "workbench.workbenchRuntime.untitledProject",
                defaultMessage: "Untitled",
              }),
            appearance: project.appearance,
          },
        }
      : { scope: LIBRARY_INBOX, project: null };
  }, [projects, workbenchWindow.location]);
  /** Shows a Project's Inbox Home, even when another tab was active in that Scene. */
  const openProjectInbox = useCallback(
    async (projectId: string, focusComposer = true) => {
      const focus = beginWorkbenchFocus();
      closePendingWorktreeRoute();
      const owner = { kind: "project", projectId } as const;
      const home = workbenchWindow.scenesByOwnerKey[makeWorkbenchSceneKey(owner)]?.primary;
      if (home?.kind !== "inbox") workbenchWindow.selectProject(projectId);
      else
        await executeSceneCommand(
          owner,
          { kind: "activate_tab", tabId: home.id },
          { location: owner },
        );
      const location = workbenchWindow.owner.read().windowState.location;
      if (focusComposer && location.kind === "project" && location.projectId === projectId)
        workbenchWindow.focusLanding.request(inboxFocusTarget(owner), focus);
    },
    [closePendingWorktreeRoute, executeSceneCommand, workbenchWindow],
  );
  const openInboxScope = useCallback(
    (scope: InboxScope, focusComposer = true) =>
      scope.kind === "project"
        ? openProjectInbox(scope.projectId, focusComposer)
        : openInbox(focusComposer),
    [openInbox, openProjectInbox],
  );
  // Capture where you are: in a Project or one of its chats, that Project's own Inbox.
  const captureInbox = useCallback(() => {
    void openInboxScope(resolveInboxCaptureDestination().scope);
  }, [openInboxScope, resolveInboxCaptureDestination]);
  const [inboxQuickCapture, setInboxQuickCapture] = useState<InboxQuickCaptureRequest | null>(null);
  /**
   * Writes a message to the Inbox where the user is without leaving. When that Inbox's own
   * composer is already on screen, the capture simply focuses it.
   */
  const captureToInbox = (source: WorkbenchCommandInvocation["source"]): boolean => {
    const destination = resolveInboxCaptureDestination();
    const seed =
      source === "keyboard_shortcut"
        ? (readCaptureSelection(window.getSelection()) ??
          readPageKeyboardSelection(document.activeElement))
        : null;
    const homeOwner: WorkbenchSceneOwner =
      destination.scope.kind === "project"
        ? { kind: "project", projectId: destination.scope.projectId }
        : INBOX_SCENE_OWNER;
    const home = workbenchWindow.scenesByOwnerKey[makeWorkbenchSceneKey(homeOwner)]?.primary;
    const { location } = workbenchWindow;
    const homeSceneShowing =
      homeOwner.kind === "project"
        ? location.kind === "project" && location.projectId === homeOwner.projectId
        : location.kind === "inbox";
    const homeShowing =
      homeSceneShowing &&
      home?.kind === "inbox" &&
      readWorkbenchAgentContext(workbenchWindow.owner.read(), homeOwner)?.groups.some(
        (group) => group.visible && group.selectedTabId === home.id,
      ) === true;
    if (homeShowing && seed === null) {
      workbenchWindow.focusLanding.request(inboxFocusTarget(destination.scope));
      return true;
    }
    setInboxQuickCapture({ destination, seed, origin: beginWorkbenchFocus().origin });
    return true;
  };
  const inboxCounts = useInboxCounts();
  useInboxInvalidation();
  useExecutionHoldInvalidation();
  useEffect(() => {
    const keymap =
      commandKeymapState ?? createCommandKeymapState({}, resolveCodexRendererCommandPlatform());
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesKeyboardActionCommand(event, keymap, "openInbox")) return;
      event.preventDefault();
      captureInbox();
    };
    return listenForAppShortcuts(keymap.platform, onKeyDown);
  }, [captureInbox, commandKeymapState]);

  const openAutomations = useCallback(
    (path = buildAutomationsPath()) => {
      closePendingWorktreeRoute();
      setSettingsPath(null);
      setReopenStableWorktreeAfterSettingsId(null);
      setReopenPendingWorktreeAfterSettingsClientThreadId(null);
      setAutomationsPath(path);
    },
    [closePendingWorktreeRoute, setAutomationsPath, setSettingsPath],
  );

  const openInsights = useCallback(() => {
    closePendingWorktreeRoute();
    setSettingsPath(null);
    setReopenStableWorktreeAfterSettingsId(null);
    setReopenPendingWorktreeAfterSettingsClientThreadId(null);
    setInsightsPath(INSIGHTS_ROOT_PATH);
  }, [closePendingWorktreeRoute, setInsightsPath, setSettingsPath]);

  const openSettledChats = useCallback(() => {
    closePendingWorktreeRoute();
    setSettingsPath(null);
    setReopenStableWorktreeAfterSettingsId(null);
    setReopenPendingWorktreeAfterSettingsClientThreadId(null);
    setSettledPath(SETTLED_CHATS_ROOT_PATH);
  }, [closePendingWorktreeRoute, setSettledPath, setSettingsPath]);

  const presentExistingDatabaseView = useCallback(
    async (projectId: string, databaseViewId: string): Promise<boolean> => {
      const result = await sceneNavigator.presentPanelSurface({
        owner: { kind: "project", projectId },
        request: {
          kind: "db_view",
          config: {
            routingContext: { kind: "project", projectId },
            target: { kind: "database-view", databaseViewId },
          },
        },
        target: { panelId: "right" },
        mode: "durable",
        navigation: "select-owner",
      });
      return result.status === "presented";
    },
    [sceneNavigator],
  );

  const presentLibraryTarget = useCallback(
    async (
      target: LibraryRouteTarget,
      options: {
        readonly owner?: WorkbenchSceneOwner;
        readonly blockId?: string;
        readonly reveal?: import("@/lib/page-search-reveal").PageSearchReveal;
        readonly titleSnapshot?: string;
        readonly placement?: PresentWorkbenchPanelSurfaceInput["target"]["placement"];
        readonly targetLeafId?: string;
        readonly targetPanelId?: PanelId;
        readonly mode?: PresentWorkbenchPanelSurfaceInput["mode"];
        readonly navigation?: PresentWorkbenchPanelSurfaceInput["navigation"];
        readonly tab?: PresentWorkbenchPanelSurfaceInput["tab"];
        readonly isCurrent?: () => boolean;
      } = {},
    ): Promise<boolean> => {
      return await runWithCleanup(
        async () => {
          const request: WorkbenchSurfaceOpenRequest =
            target.kind === "page"
              ? {
                  kind: "page_stage",
                  config: {
                    pageId: target.pageId,
                    ...(options.titleSnapshot ? { titleSnapshot: options.titleSnapshot } : {}),
                  },
                  titleSnapshot: options.titleSnapshot,
                  reveal: options.reveal,
                }
              : target.kind === "canvas"
                ? {
                    kind: "canvas_stage",
                    config: {
                      routingContext: { kind: "library" },
                      canvasBlockId: target.canvasId,
                      ...(options.titleSnapshot ? { titleSnapshot: options.titleSnapshot } : {}),
                    },
                    titleSnapshot: options.titleSnapshot,
                  }
                : target.kind === "database"
                  ? {
                      kind: "db_view",
                      config: {
                        routingContext: { kind: "library" },
                        target: {
                          kind: "database-default",
                          databaseId: target.databaseId,
                        },
                      },
                      titleSnapshot: options.titleSnapshot,
                    }
                  : {
                      kind: "db_view",
                      config: {
                        routingContext: { kind: "library" },
                        target: {
                          kind: "database-view",
                          databaseViewId: target.viewId,
                        },
                      },
                      titleSnapshot: options.titleSnapshot,
                    };
          const presented = await sceneNavigator.presentPanelSurface({
            owner: options.owner ?? LIBRARY_SCENE_OWNER,
            request,
            target: {
              panelId: options.targetPanelId ?? "right",
              ...(options.targetLeafId ? { leafId: options.targetLeafId } : {}),
              ...(options.placement ? { placement: options.placement } : {}),
            },
            mode: options.mode ?? "durable",
            navigation: options.navigation ?? "select-owner",
            ...(options.tab ? { tab: options.tab } : {}),
            ...(options.isCurrent ? { isCurrent: options.isCurrent } : {}),
          });
          if (presented.status !== "presented") return false;
          if (target.kind === "page" && options.blockId) {
            requestPageBlockFocus({
              editorSurfaceId: workbenchPageEditorKey(
                options.owner ?? LIBRARY_SCENE_OWNER,
                presented.surfaceId,
              ),
              pageId: target.pageId,
              blockId: options.blockId,
            });
          }
          return true;
        },
        {
          onError: (error) => {
            toast.danger(
              error instanceof Error
                ? error.message
                : getIntl().formatMessage({
                    id: "workbench.workbenchRuntime.openResourceFailed",
                    defaultMessage: "Resource could not be opened",
                  }),
            );
            return false;
          },
        },
      );
    },
    [sceneNavigator],
  );
  const openResourceTarget = useCallback(
    async (target: LibraryPlacedResourceTarget) => {
      await presentLibraryTarget(target);
    },
    [presentLibraryTarget],
  );
  const { createPage: createSpacePage } = useLibraryCreateCommands();
  const sessionPageCreateInFlightRef = useRef(new Set<string>());
  const linkedPageStatus = useMemo<LinkedPageStatusPort>(
    () => ({
      loadOptions: (pageId) => loadLinkedPageStatusOptions(pageId),
      updateStatus: async (pageId, statusOptionId) => {
        const result = await updateLinkedPageStatus({ pageId, statusOptionId });
        await queryClient.invalidateQueries({
          queryKey: queryKeys.library.pageDetail(pageId),
          exact: true,
        });
        if (result.status === "updated") return;
        if (result.status === "conflict") {
          throw new Error(
            getIntl().formatMessage({
              id: "workbench.workbenchRuntime.updatePageStatusConflict",
              defaultMessage: "Page status changed elsewhere. Try again.",
            }),
          );
        }
        if (result.status === "not_found") {
          throw new Error(
            getIntl().formatMessage({
              id: "workbench.workbenchRuntime.updatePageStatusNotFound",
              defaultMessage: "Page is no longer available",
            }),
          );
        }
        throw new Error(result.error);
      },
    }),
    [queryClient],
  );
  /**
   * Creates a Page where the owner's work lives and opens it in the owner's panel group: a
   * Project's Pages join its primary Database, a projectless chat's and Space's join Space, and a
   * chat's Page is linked to it and defaults to the chat's title (falling back to Untitled for
   * unnamed drafts). Foreground opens focus the title once; background pre-opens leave focus alone.
   */
  const openNewPage = useCallback(
    async (
      owner: WorkbenchSceneOwner,
      placement: {
        readonly panelId: PanelId;
        readonly leafId?: string;
        readonly navigation?: PresentWorkbenchPanelSurfaceInput["navigation"];
        readonly session?: {
          readonly displayTitle?: string | null;
          readonly noThreadFallbackTitle?: string | null;
        };
        readonly isCurrent?: () => boolean;
      },
    ): Promise<boolean> => {
      const title =
        owner.kind === "session"
          ? resolveNewPageTitleForSession(
              placement.session ??
                (activeSession?.id === owner.sessionId ? activeSession : null) ??
                sessionCatalog.findById(owner.sessionId)?.domain ??
                getCachedProjectSessionDetail(queryClient, owner.sessionId),
            )
          : DEFAULT_NEW_PAGE_TITLE;
      // The Page opens at once under the id it is created with; its reads wait for that commit.
      let created: { readonly pageId: string };
      if (owner.kind === "project" || owner.kind === "session") {
        const pageOwner =
          owner.kind === "project"
            ? { kind: "project" as const, projectId: owner.projectId }
            : { kind: "session" as const, sessionId: owner.sessionId };
        created = { pageId: createUuidV7() };
        const creation = createPageFor({ for: pageOwner, title }, created.pageId);
        trackPageCreation(created.pageId, creation);
        void creation.catch((error: unknown) => {
          toast.danger(
            error instanceof Error
              ? error.message
              : getIntl().formatMessage({
                  id: "workbench.workbenchRuntime.createPageFailed",
                  defaultMessage: "Could not create Page",
                }),
          );
        });
      } else {
        // Space and the Library Inbox hold Library content, so their Pages enter Space.
        created = createSpacePage();
      }
      // The Page stays where it was created when the user moved on in the meantime.
      if (placement.isCurrent?.() === false) return false;
      const navigation = placement.navigation ?? "select-owner";
      const currentLocation = workbenchWindow.owner.read().windowState.location;
      const presentsInCurrentScene =
        navigation !== "background" ||
        (owner.kind === "session" &&
          currentLocation.kind === "session" &&
          currentLocation.sessionId === owner.sessionId);
      if (presentsInCurrentScene) {
        requestPageTitleFocus(created.pageId);
      }
      return await presentLibraryTarget(
        { kind: "page", pageId: created.pageId },
        {
          owner,
          titleSnapshot: title,
          targetPanelId: placement.panelId,
          navigation,
          ...(placement.leafId ? { targetLeafId: placement.leafId } : {}),
          ...(placement.isCurrent ? { isCurrent: placement.isCurrent } : {}),
        },
      );
    },
    [
      activeSession,
      createSpacePage,
      presentLibraryTarget,
      queryClient,
      sessionCatalog,
      workbenchWindow.owner,
    ],
  );
  /** The palette's New page: the Scene the user is in decides where the Page lives. */
  const newPageOwner: WorkbenchSceneOwner | null =
    workbenchWindow.location.kind === "session"
      ? { kind: "session", sessionId: workbenchWindow.location.sessionId }
      : workbenchWindow.location.kind === "project"
        ? { kind: "project", projectId: workbenchWindow.location.projectId }
        : workbenchWindow.location.kind === "library"
          ? LIBRARY_SCENE_OWNER
          : workbenchWindow.location.kind === "inbox"
            ? INBOX_SCENE_OWNER
            : null;

  useRegisterFileLocationNavigator(presentLibraryTarget);

  const sidebarController = useWorkbenchSidebarController({
    homeScope,
    everyHomeMember,
    onHomeScopeChange: workbenchWindow.setHomeScope,
    projects,
    knownSessions,
    activeSessionId,
    activeSessions,
    pendingWorktreeClientThreadId,
    catalog: sessionCatalog,
    sidebarCollections: sidebarSessionCollections,
    window: workbenchWindow,
    panelController,
    codexControl: workbenchCodexControl,
    sidebarState,
    sidebarSync: {
      applySnapshot: applySidebarThreadSnapshot,
      refresh: refreshSidebarThreadSnapshot,
      setPinned: setSidebarThreadPinned,
    },
    sidebarThreadModel,
    queryClient,
    appHandle,
    setSettingsPath,
    setAutomationsPath,
    setPendingWorktreeClientThreadId,
    setLocalEnvironmentSettingsInitial,
    closePendingWorktreeRoute,
    openArchivedChats: () => openSettingsAt("archived-chats"),
    onOpenProjectSessionInNewWindow,
  });
  const {
    archiveSession,
    archiveSidebarThreadItem,
    archiveSidebarThreadItemQuiet,
    handlePendingWorktreeTitleDoubleClick,
    handleSessionTitleDoubleClick,
    markSidebarThreadItemRead,
    moveSidebarThreadForSidebar,
    openRenameSessionDialog,
    openSessionContextMenu,
    forkSession,
    openFork,
    prefetchSidebarSession,
    refreshProjectSessions,
    resolveForkLocalEnvironmentConfigPath,
    selectProject,
    selectSession,
    selectSessionAndFocus,
    selectSidebarThread,
    setSessionSnooze,
    openNextChatNeedingReader,
    reportVisibleChats,
    stepChat,
    settleSessions,
    acceptSessionWork,
    toggleSessionSettled,
    toggleSessionPin,
    toggleSessionUnread,
    toggleSidebarThreadPinned,
  } = sidebarController;
  const changeSidebarOrganize = setSidebarOrganize ?? ignoreSidebarOrganizeChange;
  const [homeScopePickerOpen, setHomeScopePickerOpen] = useState(false);
  // The scope list lives in Home's sidebar, so asking for it brings that sidebar into view.
  const chooseHomeScope = () => {
    const destination = getWorkbenchPrimaryDestination(workbenchWindow.location);
    if (destination !== "home" && destination !== "insights") workbenchWindow.selectHome();
    if (sidebarLogicalCollapsed) setSidebarCollapsedWithCodexState(false);
    setHomeScopePickerOpen(true);
  };
  const homeScopeNarrowed = !homeScopeShowsAll(homeScope);
  const reviewDecisions = useReviewDecisions();
  const toggleHomeScope = () => {
    if (homeScopeNarrowed) workbenchWindow.setHomeScope(ALL_HOME_SCOPE);
    else if (workbenchWindow.lastHomeScope)
      workbenchWindow.setHomeScope(workbenchWindow.lastHomeScope);
  };
  // The chat on screen keeps a row while the scope leaves its place out, until it settles.
  const visitingSession =
    activeSession &&
    !activeSession.archived &&
    activeSession.settledAt == null &&
    !settledByReviewDecision(reviewDecisions, activeSession) &&
    !homeScopeIncludes(homeScope, activeSession.projectId)
      ? activeSession
      : null;
  // React Compiler keeps these stable; a manual memo here would name a dependency it cannot hold.
  const chatLifecycleCommands = {
    toggleSessionSettled,
    stepChat,
    openNextChatNeedingReader,
    toggleAttentionView: () =>
      changeSidebarOrganize(sidebarOrganize === "attention" ? "project" : "attention"),
    chooseHomeScope,
    toggleHomeScope,
  };
  const sidebarChatLifecycle: SidebarChatLifecycle = {
    organize: sidebarOrganize,
    onOrganizeChange: changeSidebarOrganize,
    homeScope,
    onHomeScopeChange: workbenchWindow.setHomeScope,
    recentHomeSolos: sidebar?.recentHomeSolos ?? NO_RECENT_HOME_SOLOS,
    onRememberHomeScope: rememberHomeSolo ?? ignoreRememberHomeSolo,
    homeScopePickerOpen,
    onHomeScopePickerOpenChange: setHomeScopePickerOpen,
    homeScopeShortcutLabel: formatCommandShortcutLabel(
      commandKeymapState ?? createCommandKeymapState({}, isMacPlatform ? "macOS" : "windows"),
      "chooseHomeScope",
      "CmdOrCtrl+Alt+K",
    ),
    homeScopeAllShortcutLabel: formatCommandShortcutLabel(
      commandKeymapState ?? createCommandKeymapState({}, isMacPlatform ? "macOS" : "windows"),
      "toggleHomeScope",
      "CmdOrCtrl+Alt+0",
    ),
    visitingSession,
    hiddenShelves: sidebar?.hiddenShelves ?? NO_HIDDEN_SHELVES,
    onHiddenShelvesChange: setSidebarHiddenShelves ?? ignoreSidebarHiddenShelvesChange,
    previewLines: sidebar?.previewLines ?? DEFAULT_SIDEBAR_CHAT_PREVIEW_LINES,
    onPreviewLinesChange: setSidebarPreviewLines ?? ignoreSidebarPreviewLinesChange,
    soloMute: sidebar?.soloMute ?? false,
    onSoloMuteChange: setSidebarSoloMute ?? ignoreSidebarSoloMuteChange,
    autoSettleDays: sidebarAutoSettleDays,
    onAutoSettleDaysChange: setSidebarAutoSettleDays ?? ignoreSidebarAutoSettleDaysChange,
    openLane: sidebarOpenLane,
    settledLane: sidebarSettledLane,
    // Setup holds the window first.
    attentionViewTip: firstRun.undecided || firstRun.workbenchInert ? null : attentionViewTip,
    onToggleSessionSettled: toggleSessionSettled,
    onSnoozeSession: setSessionSnooze,
    onSettleSessions: settleSessions,
    onAcceptSessionWork: acceptSessionWork,
    onOpenSettledChats: openSettledChats,
    onVisibleChatsChange: reportVisibleChats,
    snoozeShortcutLabel: formatCommandShortcutLabel(
      commandKeymapState ?? createCommandKeymapState({}, isMacPlatform ? "macOS" : "windows"),
      "snoozeThread",
      "CmdOrCtrl+Alt+Z",
    ),
    settleShortcutLabel: formatCommandShortcutLabel(
      commandKeymapState ?? createCommandKeymapState({}, isMacPlatform ? "macOS" : "windows"),
      "settleThread",
      "CmdOrCtrl+Alt+E",
    ),
    organizeShortcutLabel: formatCommandShortcutLabel(
      commandKeymapState ?? createCommandKeymapState({}, isMacPlatform ? "macOS" : "windows"),
      "toggleAttentionView",
      "CmdOrCtrl+Alt+U",
    ),
  };

  useEffect(() => {
    if (
      !activePlugin &&
      activeProjectId !== null &&
      !projects.some((project) => project.id === activeProjectId)
    ) {
      workbenchWindow.selectProject(null);
    }
  }, [activePlugin, activeProjectId, projects, workbenchWindow]);

  const panelLifecycle = useWorkbenchPanelLifecycle({
    executeSceneCommand,
    windowOwner: workbenchWindow.owner,
    activeSession,
    controller: panelController,
    createSessionViewTab,
    pinningPreviewTabIdsRef,
  });
  const {
    updateActivePanel,
    setActivePanelCollapsed,
    setActivePanelTab,
    pinPreviewTab,
    selectPanelTab,
    closePanelTab,
    closePlanSidePanel,
  } = panelLifecycle;
  const updateActiveWorkbenchPanel = async (
    panelId: PanelId,
    input: Partial<WorkbenchSceneSnapshot["panels"][PanelId]>,
  ) => {
    if (!activeOwnedSceneOwner) {
      return await updateActivePanel(panelId, input);
    }
    const receipt = await executeSceneCommand(activeOwnedSceneOwner, {
      kind: "set_panel_state",
      panelId,
      ...(input.collapsed === undefined ? {} : { collapsed: input.collapsed }),
      ...(input.size === undefined ? {} : { size: input.size }),
    });
    return receipt.error
      ? null
      : (workbenchWindow.owner.read().windowState.scenesByOwnerKey[
          makeWorkbenchSceneKey(activeOwnedSceneOwner)
        ] ?? null);
  };
  const setActiveWorkbenchPanelCollapsed = async (panelId: PanelId, collapsed: boolean) => {
    if (activeOwnedSceneOwner && panelId === "right" && collapsed) {
      return activeOwnedScene?.panels.right ?? null;
    }
    if (!activeOwnedSceneOwner) {
      return await setActivePanelCollapsed(panelId, collapsed);
    }
    return await updateActiveWorkbenchPanel(panelId, { collapsed });
  };
  const agentsTabScene =
    workbenchWindow.location.kind === "project" || workbenchWindow.location.kind === "inbox"
      ? activeOwnedScene
      : workbenchWindow.location.kind === "session" ||
          (workbenchWindow.location.kind === "automations" &&
            resolveAutomationsRouteState(workbenchWindow.location.path).runSessionId ===
              activeSession?.id)
        ? activeSessionScene
        : null;
  const openAgentsTab: OpenOrFocusAgentsTab = async (options) => {
    if (!agentsTabScene) return false;
    return await openOrFocusAgentsTab(
      sceneNavigator,
      agentsTabScene,
      activeSession?.projectId ?? null,
      options,
    );
  };
  const showAgentsTab = () => void openAgentsTab();

  const presentProjectSceneSurface = useCallback(
    async (
      projectId: string,
      request: WorkbenchSurfaceOpenRequest,
      options: {
        readonly panelId?: PanelId;
        readonly targetLeafId?: string;
        readonly placement?: PresentWorkbenchPanelSurfaceInput["target"]["placement"];
        readonly mode?: PresentWorkbenchPanelSurfaceInput["mode"];
      } = {},
    ): Promise<boolean> => {
      // A View selected inside a tab has an explicit identity. Reuse that tab when it
      // already shows the default instead of opening a second copy via project-default.
      const owner = { kind: "project", projectId } as const;
      if (request.kind === "db_view" && request.config.target.kind === "project-default") {
        const project = projects.find((candidate) => candidate.id === projectId);
        const scene =
          workbenchWindow.owner.read().windowState.scenesByOwnerKey[makeWorkbenchSceneKey(owner)];
        const existing = Object.values(scene?.panelSurfacesById ?? {}).find(
          (surface) => surface.kind === "db_view" && isProjectDefaultView(surface.config, project),
        );
        if (existing?.kind === "db_view") request = { kind: "db_view", config: existing.config };
      }
      const result = await sceneNavigator.presentPanelSurface({
        owner,
        request,
        target: {
          panelId: options.panelId ?? "right",
          ...(options.targetLeafId ? { leafId: options.targetLeafId } : {}),
          ...(options.placement ? { placement: options.placement } : {}),
        },
        mode: options.mode ?? "durable",
        navigation: "background",
      });
      return result.status === "presented";
    },
    [sceneNavigator, projects, workbenchWindow.owner],
  );
  const openProjectScenePage = useCallback<OpenPageTabHandler>(
    async (projectId, pageId, titleSnapshot, options) => {
      await presentProjectSceneSurface(
        projectId,
        {
          kind: "page_stage",
          config: {
            pageId,
            ...(titleSnapshot ? { titleSnapshot } : {}),
          },
          titleSnapshot,
        },
        {
          mode: options?.openMode ?? "durable",
          ...(options?.placement ? { placement: options.placement } : {}),
        },
      );
    },
    [presentProjectSceneSurface],
  );
  const openProjectSceneCanvas: OpenCanvasStageHandler = useCallback(
    async (projectId, canvasBlockId, titleSnapshot = "Canvas", options) =>
      await presentProjectSceneSurface(
        projectId,
        {
          kind: "canvas_stage",
          config: {
            routingContext: { kind: "project", projectId },
            canvasBlockId,
            ...(titleSnapshot ? { titleSnapshot } : {}),
          },
          titleSnapshot,
        },
        {
          panelId: options?.targetPanelId,
          targetLeafId: options?.targetLeafId,
          placement: options?.placement,
        },
      ),
    [presentProjectSceneSurface],
  );
  const openProjectSceneManualSurface = useCallback(
    async (
      projectId: string,
      kind: "browser" | "files" | "terminal",
      options: {
        readonly panelId: PanelId;
        readonly targetLeafId?: string;
        readonly path?: string;
        readonly url?: string;
        readonly hostId?: string;
        readonly cwd?: string | null;
        readonly workspaceRoot?: string | null;
      },
    ): Promise<boolean> => {
      const project = projects.find((candidate) => candidate.id === projectId);
      if (!project) return false;
      const panelOptions = {
        panelId: options.panelId,
        targetLeafId: options.targetLeafId,
      };
      if (kind === "browser") {
        return await presentProjectSceneSurface(
          projectId,
          {
            kind,
            config: {
              ...(options.url ? { url: options.url } : {}),
            },
          },
          panelOptions,
        );
      }
      if (kind === "terminal") {
        const terminal = {
          kind,
          config: {
            context: { kind: "project", projectId },
            terminalSessionId: createSecureRuntimeId("terminal"),
          },
        } as const;
        const presented = await presentProjectSceneSurface(projectId, terminal, panelOptions);
        if (presented) requestTerminalFocus(terminal);
        return presented;
      }
      const hostId = options.hostId ?? "local";
      const workspaceRoot =
        options.workspaceRoot ?? (hostId === "local" ? projectWorkspaceRootOrNull(project) : null);
      return await presentProjectSceneSurface(
        projectId,
        {
          kind,
          titleSnapshot: options.path?.split(/[\\/]/).pop() || "Files",
          config: {
            projectId,
            hostId,
            workspaceRoot,
            cwd: options.cwd ?? workspaceRoot,
            ...(options.path ? { path: options.path } : {}),
          },
        },
        panelOptions,
      );
    },
    [presentProjectSceneSurface, projects],
  );
  /** Opens a panel action in a Project Scene group; resolves false when nothing opened. */
  const openProjectScenePanelAction = useCallback(
    async (
      projectId: string,
      action: PanelNewTabActionKind,
      placement: { readonly panelId: PanelId; readonly leafId?: string },
    ): Promise<boolean> => {
      const panelOptions = { panelId: placement.panelId, targetLeafId: placement.leafId };
      if (action === "new_page") {
        return await openNewPage({ kind: "project", projectId }, placement);
      }
      if (action === "canvas_stage") {
        return await openProjectSceneCanvas(projectId, primaryCanvasBlockId(projectId), "Canvas", {
          targetPanelId: placement.panelId,
          targetLeafId: placement.leafId,
        });
      }
      if (action === "browser" || action === "files" || action === "terminal") {
        return await openProjectSceneManualSurface(projectId, action, panelOptions);
      }
      if (action !== "db_view") return false;
      if (!projects.find((project) => project.id === projectId)?.defaultDatabaseViewId) {
        return false;
      }
      return await presentProjectSceneSurface(
        projectId,
        {
          kind: "db_view",
          config: {
            routingContext: { kind: "project", projectId },
            target: { kind: "project-default" },
          },
        },
        panelOptions,
      );
    },
    [
      openNewPage,
      openProjectSceneCanvas,
      openProjectSceneManualSurface,
      presentProjectSceneSurface,
      projects,
    ],
  );
  const openProjectSceneDestination = useCallback(
    async (
      projectId: string,
      destination: PanelDestination,
      placement: { readonly panelId: PanelId; readonly leafId?: string },
    ): Promise<boolean> =>
      await presentProjectSceneSurface(
        projectId,
        destination.kind === "page"
          ? {
              kind: "page_stage",
              config: {
                pageId: destination.pageId,
                ...(destination.titleSnapshot ? { titleSnapshot: destination.titleSnapshot } : {}),
              },
              titleSnapshot: destination.titleSnapshot,
            }
          : {
              kind: "db_view",
              config: {
                routingContext: { kind: "project", projectId: destination.projectId },
                target: { kind: "database-view", databaseViewId: destination.databaseViewId },
              },
            },
        { panelId: placement.panelId, targetLeafId: placement.leafId },
      ),
    [presentProjectSceneSurface],
  );
  const browserUsePresentation = useBrowserUsePresentationCoordinator({
    activeSession,
    catalog: sessionCatalog,
    controller: panelController,
    createSessionViewTab,
    pinPreviewTab,
    readScene: (owner) =>
      workbenchWindow.owner.read().windowState.scenesByOwnerKey[makeWorkbenchSceneKey(owner)],
    setActivePanelCollapsed,
    setActivePanelTab,
    windowSessionId,
  });

  const presentPanelApp = async (
    owner: WorkbenchSceneOwner,
    binding: Exclude<PluginAppBinding, { kind: "global" }>,
    target: PresentWorkbenchPanelSurfaceInput["target"],
    navigation: PresentWorkbenchPanelSurfaceInput["navigation"] = "background",
    title?: string,
  ) => {
    const result = await sceneNavigator.presentPanelSurface({
      owner,
      request: {
        kind: "plugin_app",
        config: binding,
        titleSnapshot: title ?? binding.presentation?.entryTitle ?? "App",
      },
      target,
      mode: "durable",
      navigation,
    });
    if (result.status !== "presented") throw new Error(result.reason);
  };
  const openPluginFile = (
    owner: WorkbenchSceneOwner,
    panelId: PanelId,
    sourceSurfaceId: string,
    binding: Extract<PluginAppBinding, { kind: "file" }>,
    title: string,
  ) => {
    void presentPanelApp(
      owner,
      binding,
      { panelId, placement: { kind: "same-group", sourceSurfaceId } },
      "background",
      title,
    ).catch(() =>
      toast.danger(
        getIntl().formatMessage({
          id: "workbench.workbenchRuntime.openPluginViewerFailed",
          defaultMessage: "The Mod viewer could not be opened.",
        }),
      ),
    );
  };
  const handleOpenPageApp = (
    owner: WorkbenchSceneOwner,
    panelId: PanelId,
    surfaceId: string,
    binding: Extract<PluginAppBinding, { kind: "page" }>,
  ) => {
    void presentPanelApp(owner, binding, {
      panelId,
      placement: { kind: "adjacent-right", sourceSurfaceId: surfaceId },
    }).catch(() =>
      toast.danger(
        getIntl().formatMessage({
          id: "workbench.workbenchRuntime.openAppFailed",
          defaultMessage: "The app could not be opened.",
        }),
      ),
    );
  };
  const presentOwnedSceneFile: FileReferenceRouterPort["openWorkspaceFileTab"] = async (input) => {
    if (!activeOwnedSceneOwner) return false;
    const location = getWorkbenchSceneReturnLocation(workbenchWindow.location);
    return openWorkbenchSceneFile({
      owner: activeOwnedSceneOwner,
      navigator: sceneNavigator,
      projects,
      input: {
        ...input,
        isCurrent: () =>
          input.isCurrent?.() !== false &&
          JSON.stringify(
            getWorkbenchSceneReturnLocation(workbenchWindow.owner.read().windowState.location),
          ) === JSON.stringify(location),
      },
    });
  };
  const linkWindowOwner = workbenchWindow.owner;
  const linkBrowserAvailable = linkBrowserOwner(workbenchWindow.location) !== null;
  const linkPresenterForOwner = useCallback(
    (owner: WorkbenchSceneOwner | null) =>
      createWorkbenchLinkPresenter({
        getOwner: () => owner,
        windowOwner: linkWindowOwner,
        getBrowserState: (owner) => {
          const state = browserSidebarRendererStateStore.getSnapshot();
          const browserConversationId = makeWorkbenchBrowserConversationId(owner);
          const scope = { browserViewScopeId: windowSessionId, browserConversationId };
          return {
            tabs: state.state.tabs.filter(
              (tab) =>
                tab.browserViewScopeId === windowSessionId &&
                tab.browserConversationId === browserConversationId,
            ),
            agentActiveTabId:
              state.browserUseState.activeBrowserTabIdsByConversationScope[
                makeBrowserSidebarConversationScopeKey(scope)
              ],
          };
        },
        navigator: sceneNavigator,
        openWindow: (url) => openWorkbenchWindow({ browserUrl: url }),
      }),
    [linkWindowOwner, sceneNavigator, windowSessionId],
  );
  /** A Browser page asked for a tab; it opens in the opener's Scene even when that is not shown. */
  const openBrowserTabRequest = useCallback(
    async (request: BrowserSidebarOpenNewTabRequest) => {
      const owner = resolveWorkbenchBrowserOwner(request.browserConversationId);
      if (!owner || request.browserViewScopeId !== windowSessionId) return;
      await linkPresenterForOwner(owner)(
        {
          url: request.url,
          source: "manual",
          initiator: "window_open",
          target: "in-app-browser",
          disposition: request.background ? "new-background-tab" : "new-tab",
          download: false,
          ...(request.openInNewWindow ? { presentationIntent: "new-window" as const } : {}),
        },
        request,
      );
    },
    [linkPresenterForOwner, windowSessionId],
  );
  const linkRouter = useMemo(() => {
    const getOwner = () => linkBrowserOwner(linkWindowOwner.read().windowState.location);
    return createLinkRouter({
      ...desktopLinkOpeningAdapter,
      browserAvailable: linkBrowserAvailable,
      github: () => {
        const location = getWorkbenchSceneReturnLocation(
          linkWindowOwner.read().windowState.location,
        );
        const owner =
          location.kind === "library" || location.kind === "inbox"
            ? location
            : linkBrowserOwner(location);
        if (!owner) return null;
        return async ({ ref, kind, reveal }) => {
          const result = await sceneNavigator.presentPanelSurface({
            owner,
            request: {
              kind: "github_thread",
              config: { thread: ref, kind },
              reveal: { kind: "github_thread", ...reveal },
            },
            mode: "durable",
            target: { panelId: "right" },
            navigation: "background",
          });
          return result.status === "presented";
        };
      },
      browser: () => {
        const owner = getOwner();
        return { available: owner !== null, open: linkPresenterForOwner(owner) };
      },
    });
  }, [linkBrowserAvailable, linkWindowOwner, linkPresenterForOwner, sceneNavigator]);
  useEffect(
    () =>
      resolveRendererTransport().subscribeLinkOpenRequests?.((request) => {
        void linkRouter.openLink(request).catch(() =>
          toast.danger(
            getIntl().formatMessage({
              id: "workbench.workbenchRuntime.openLinkFailed",
              defaultMessage: "Unable to open link",
            }),
          ),
        );
      }),
    [linkRouter],
  );
  useEffect(
    () =>
      resolveRendererTransport().subscribeBrowserTabOpenRequests?.((request) => {
        void openBrowserTabRequest(request).catch(() =>
          toast.danger(
            getIntl().formatMessage({
              id: "workbench.workbenchRuntime.openLinkFailed",
              defaultMessage: "Unable to open link",
            }),
          ),
        );
      }),
    [openBrowserTabRequest],
  );
  const presentOwnedScenePageFile: import("@/lib/workbench-page-file-opener").OpenPageFileTabHandler =
    async (input) => {
      if (!activeOwnedSceneOwner) return false;
      const result = await sceneNavigator.presentPanelSurface({
        owner: activeOwnedSceneOwner,
        request: {
          kind: "page_file",
          titleSnapshot: input.title,
          config: {
            pageId: input.pageId,
            fileId: input.fileId,
            logicalPath: input.logicalPath,
            titleSnapshot: input.title,
          },
        },
        target: { panelId: "right", placement: input.placement },
        mode: input.openMode ?? "durable",
        navigation: "background",
      });
      return result.status === "presented";
    };
  const panelOpeners = useWorkbenchPanelOpeners({
    preparePageFilePreviewClose: prepareWorkbenchSceneSurfaceClose,
    presentOwnedScenePageFile,
    presentOwnedSceneFile,
    activeProjectId,
    activeSession,
    controller: panelController,
    lifecycle: panelLifecycle,
    codexControl: workbenchCodexControl,
    projects,
    rightPanelFullWidth,
    createSessionViewTab,
    updateTab: updateSessionViewTab,
    openSideChatSurface,
    refreshProjectSessions,
    requestPageStageNavigation: openPageStage,
    presentProjectScenePage: openProjectScenePage,
    presentPageSearchHit: async (projectId, pageId, titleSnapshot, options) => {
      const session = activeSession;
      const result = await sceneNavigator.presentPanelSurface({
        owner: session
          ? { kind: "session", sessionId: session.id }
          : { kind: "project", projectId },
        request: {
          kind: "page_stage",
          config: { pageId, titleSnapshot },
          titleSnapshot,
          reveal: options?.reveal,
        },
        target: { panelId: "right", placement: options?.placement },
        mode: "durable",
        navigation: session ? "background" : "select-owner",
      });
      if (result.status === "unavailable") toast.danger(result.reason);
    },
    presentSessionPageBeside: async (sessionId, page, placement) => {
      const result = await sceneNavigator.presentPanelSurface({
        owner: { kind: "session", sessionId },
        request: { kind: "page_stage", config: page, titleSnapshot: page.titleSnapshot },
        target: { panelId: "right", placement },
        mode: "durable",
        navigation: "background",
      });
      if (result.status === "unavailable") toast.danger(result.reason);
    },
    pendingPageDeepLinkOpen,
    onPageDeepLinkHandled,
  });
  useEffect(
    () => registerUserAttachmentImagePreviewOpener(panelOpeners.openImagePreview),
    [panelOpeners.openImagePreview],
  );
  const {
    openSideChat,
    openExistingSideChat,
    openMcpAppSidePanel,
    openPlanSidePanel,
    openAutomationSidePanel,
    openWorkspaceFileTab,
    openPageFileTab,
  } = panelOpeners;

  const sessionCommands = useWorkbenchSessionCommands({
    activeProject,
    newChatProjectId,
    activeSession,
    projects,
    sessionsByProject,
    projectlessSessions,
    knownSessions,
    catalog: sessionCatalog,
    controller: panelController,
    lifecycle: panelLifecycle,
    panelOpeners,
    sceneNavigator,
    createSessionViewTab,
    codexControl: workbenchCodexControl,
    processManagerConversationsById,
    threadScopeIdentityRegistry,
    selectSession,
    openFork,
    archiveSession,
    toggleSessionPin,
    toggleSessionUnread,
    chatLifecycle: chatLifecycleCommands,
    refreshProjectSessions,
    resolveForkLocalEnvironmentConfigPath,
    closePendingWorktreeRoute,
    setPendingWorktreeClientThreadId,
    setSettingsPath,
    setAutomationsPath,
    onOpenProjectSessionInNewWindow,
    commandKeymapState,
    setCommandPaletteOpen,
    setCommandPaletteOpenRequest,
    setLocalEnvironmentSettingsInitial,
    setProcessManagerOpen,
  });
  const pageChatCommands = useMemo<PageChatCommands>(
    () => ({
      candidates: pageStageRelatedChatCandidates,
      openChat: sessionCommands.openLinkedChat,
      linkPage: sessionCommands.linkPageToChat,
    }),
    [
      pageStageRelatedChatCandidates,
      sessionCommands.linkPageToChat,
      sessionCommands.openLinkedChat,
    ],
  );
  const {
    ensureDefaultDraftSessionForProject,
    startNewChatInProject,
    startNewChatWithPrompt,
    openSidebarCommandPalette,
    openCommandPalette,
    activateReviewTab,
    openSubagentsPanelTab,
    openAttachedThreadSession,
    openAttachedThreadSessionById,
    openResolvedPendingThreadSession,
    presentAutomationChat,
    replyAboutAutomation,
    openProcessOutputInCurrentSession,
    openProcessManagerOutput,
    openTurnDiffFileInSidePanel,
    forkSessionFromTurn,
    forkSessionFromTurnIntoWorktree,
  } = sessionCommands;
  const automationsRouteState = automationsPath
    ? resolveAutomationsRouteState(automationsPath)
    : null;
  // A run or Heartbeat chat opened from Automations is the route's active Session.
  const automationRunPresented =
    automationsRouteState?.runSessionId != null &&
    automationsRouteState.runSessionId === activeSessionId;
  const navigateAutomations = useCallback(
    (path: string, options?: { readonly replace?: boolean }) => {
      if (workbenchWindow.location.kind !== "automations") {
        openAutomations(path);
        return;
      }
      workbenchWindow.navigate(
        { ...workbenchWindow.location, path },
        { record: options?.replace !== true },
      );
    },
    [openAutomations, workbenchWindow],
  );
  const openAutomationChat = useCallback(
    (task: Automation) => {
      if (!task.targetSessionId) return;
      void presentAutomationChat(task.targetSessionId, (sessionId) =>
        buildAutomationsPath({ automationId: task.id, runSessionId: sessionId }),
      );
    },
    [presentAutomationChat],
  );
  const replyAboutAutomationInPlace = useCallback(
    (task: Automation, message: string) =>
      replyAboutAutomation({
        projectId: task.projectId,
        prompt: buildAutomationReplyPrompt(task, message),
        scheduledPath: (sessionId) =>
          buildAutomationsPath({ automationId: task.id, runSessionId: sessionId }),
      }),
    [replyAboutAutomation],
  );
  const automationChatOptions = useMemo<AutomationChatOption[]>(() => {
    const projectNames = new Map(projects.map((project) => [project.id, project.name]));
    return knownSessions
      .filter((session) => !session.archived && hasSessionConversation(session))
      .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .map((session) => ({
        id: session.id,
        title: presentSessionTitle(session, intl),
        projectName: session.projectId ? (projectNames.get(session.projectId) ?? null) : null,
      }));
  }, [intl, knownSessions, projects]);
  const customizeSearchContext: CustomizeContext = {
    hostId: activeSession?.thread?.executionHostId ?? "local",
    projectId: activeSession ? activeSession.projectId : (activeProject?.id ?? activeProjectId),
  };
  const homeForCustomizeItem = (item: CustomizeItem): string => {
    if (item.kind === "skill") return buildSkillsPath();
    if (item.kind === "plugin") return buildPluginDirectoryPath();
    return buildInstructionsPath();
  };
  const customizeOpenRequestRef = useRef(0);
  const showCustomizeHome = (
    path: string,
    options?: {
      readonly replace?: boolean;
      readonly activate?: boolean;
      readonly projectId?: string | null;
    },
  ) => {
    if (isRemoteSpace()) return null;
    const { location } = workbenchWindow.owner.read().windowState;
    const origin = getWorkbenchSceneReturnLocation(location);
    const projectId =
      options?.projectId !== undefined
        ? options.projectId
        : origin.kind === "customize" || origin.kind === "project"
          ? origin.projectId
          : origin.kind === "session"
            ? origin.projectContextId
            : null;
    const destination = { kind: "customize" as const, path, projectId };
    if (location.kind === "customize" && !options?.activate) {
      workbenchWindow.navigate(destination, { record: options?.replace !== true });
    } else {
      const selectHomeTab = (stored: WorkbenchSceneSnapshot | undefined) => {
        const scene = stored ?? materializeInitialWorkbenchScene(CUSTOMIZE_SCENE_OWNER);
        const home = scene.primary
          ? findWorkbenchPanelLeafForTab(scene.panels.right.layout, scene.primary.id)
          : null;
        const layout = scene.panels.right.layout;
        const restored =
          layout.maximizedLeafId === null
            ? scene
            : maximizeWorkbenchSceneLeaf(scene, { panelId: "right", leafId: null });
        return home
          ? activateWorkbenchSceneSurface(restored, "right", home.id, scene.primary?.id)
          : restored;
      };
      workbenchWindow.setSceneAndNavigate(CUSTOMIZE_SCENE_OWNER, selectHomeTab, destination, {
        record: options?.replace !== true,
      });
    }
    return destination;
  };
  /** Moves the keyboard to an opened item, unless the person has moved on meanwhile. */
  const focusCustomizeItem = (
    owner: WorkbenchSceneOwner,
    surfaceId: string,
    attempt: WorkbenchFocusAttempt,
  ) => {
    const ownerKey = makeWorkbenchSceneKey(owner);
    const scene = workbenchWindow.owner.read().windowState.scenesByOwnerKey[ownerKey];
    if (!scene) return;
    for (const panelId of ["right", "bottom"] as const) {
      const leaf = findWorkbenchPanelLeafForTab(scene.panels[panelId].layout, surfaceId);
      if (!leaf) continue;
      workbenchWindow.focusLanding.request(
        panelTabFocusTarget(ownerKey, panelId, leaf.id, surfaceId),
        attempt,
      );
      return;
    }
  };
  const presentCustomizeItem = async (
    item: CustomizeItem,
    options: CustomizeOpenOptions = {},
    source?: {
      readonly owner: Extract<WorkbenchSceneOwner, { kind: "session" }>;
      readonly context: CustomizeContext;
    },
    homePage?: {
      readonly path: string;
      readonly replace?: boolean;
      readonly projectId?: string | null;
    },
  ) => {
    if (isRemoteSpace()) return false;
    const focus = options.mode === "durable" ? beginWorkbenchFocus() : undefined;
    const { location } = workbenchWindow.owner.read().windowState;
    if (source && item.kind !== "plugin") {
      const origin = getWorkbenchSceneReturnLocation(location);
      if (origin.kind !== "session" || origin.sessionId !== source.owner.sessionId) return false;
      const isCurrent = () => workbenchWindow.owner.read().windowState.location === location;
      const result = await sceneNavigator.presentPanelSurface({
        owner: source.owner,
        request: customizeSurfaceRequest(item, options.context ?? source.context, options.title),
        target: { panelId: "right" },
        mode: "durable",
        navigation: "background",
        isCurrent,
      });
      if (result.status !== "presented") return false;
      if (focus && isCurrent()) focusCustomizeItem(source.owner, result.surfaceId, focus);
      return true;
    }

    const destination =
      homePage || location.kind !== "customize"
        ? showCustomizeHome(homePage?.path ?? homeForCustomizeItem(item), homePage)
        : location;
    if (!destination) return false;
    const state = workbenchWindow.owner.read().windowState;
    const home = state.scenesByOwnerKey[makeWorkbenchSceneKey(CUSTOMIZE_SCENE_OWNER)]?.primary;
    if (!home) return false;
    const request = ++customizeOpenRequestRef.current;
    const isCurrent = () =>
      customizeOpenRequestRef.current === request &&
      workbenchWindow.owner.read().windowState.location === state.location;
    const result = await sceneNavigator.presentPanelSurface({
      owner: CUSTOMIZE_SCENE_OWNER,
      request: customizeSurfaceRequest(
        item,
        options.context ?? { hostId: "local", projectId: destination.projectId },
        options.title,
      ),
      target: { panelId: "right", placement: inboxPagePeek(home.id).placement },
      mode: options.mode ?? "preview",
      navigation: "background",
      isCurrent,
    });
    if (result.status !== "presented") return false;
    if (focus && isCurrent()) focusCustomizeItem(CUSTOMIZE_SCENE_OWNER, result.surfaceId, focus);
    return true;
  };
  const navigateCustomize: CustomizeNavigation["onNavigate"] = (path, options) => {
    const { home, item } = resolveCustomizeAddress(path);
    if (item)
      void presentCustomizeItem(item, undefined, undefined, {
        path: home,
        replace: options?.replace,
      });
    else showCustomizeHome(home, options);
  };
  const openCustomize = (path = buildPluginDirectoryPath()) => navigateCustomize(path);
  const openInstructions = isRemoteSpace()
    ? undefined
    : () => openCustomize(buildInstructionsPath());
  const openCustomizeItem: OpenCustomizeItem = (item, options) => {
    void presentCustomizeItem(item, options, undefined, {
      path: homeForCustomizeItem(item),
      projectId: customizeSearchContext.projectId,
    });
  };
  /** Beside the chat it was asked for from, so the person writes it where it will be used. */
  const openSystemPrompt = isRemoteSpace()
    ? undefined
    : (systemPromptId: string) => {
        const item = { kind: "system_prompt" as const, systemPromptId };
        const { location } = workbenchWindow.owner.read().windowState;
        const origin = getWorkbenchSceneReturnLocation(location);
        if (origin.kind !== "session") {
          openCustomizeItem(item, { mode: "durable" });
          return;
        }
        void presentCustomizeItem(
          item,
          { mode: "durable" },
          {
            owner: { kind: "session", sessionId: origin.sessionId },
            context: customizeSearchContext,
          },
        );
      };
  const openSkill = async (input: OpenSkillInput): Promise<boolean> => {
    if (isRemoteSpace()) return false;
    const { location } = workbenchWindow.owner.read().windowState;
    const origin = getWorkbenchSceneReturnLocation(location);
    const context = {
      hostId: input.hostId ?? activeSession?.thread?.executionHostId ?? "local",
      projectId:
        input.projectId === undefined
          ? activeSession
            ? activeSession.projectId
            : activeProjectId
          : input.projectId,
    };
    const skill = await resolveLocalSkill(context, input);
    if (!skill || workbenchWindow.owner.read().windowState.location !== location) return false;
    const item = { kind: "skill" as const, skillId: skill.id, manifestPath: skill.manifestPath };
    if (input.destination === undefined && origin.kind === "session") {
      return presentCustomizeItem(
        item,
        { title: skill.name },
        {
          owner: { kind: "session", sessionId: origin.sessionId },
          context,
        },
      );
    }
    // Inside Customize, a skill opens beside whichever list the Home shows.
    if (location.kind === "customize")
      return presentCustomizeItem(item, { title: skill.name, context });
    return presentCustomizeItem(item, { title: skill.name }, undefined, {
      path: buildSkillsPath(),
      projectId: context.projectId,
    });
  };
  const customizeNavigation: CustomizeNavigation = {
    path: customizePath,
    projectId: customizeLocation
      ? customizeLocation.projectId
      : sceneLocation.kind === "session"
        ? (activeSession?.projectId ?? null)
        : activeProjectId,
    projects: projects.filter(({ lifecycle }) => lifecycle === "active"),
    onNavigate: navigateCustomize,
    openItem: (item, options) => void presentCustomizeItem(item, options),
    activeItem: activeCustomizeItem(
      customizePath ? (singletonScenePresentation?.scene ?? null) : null,
    ),
    onStartChat: (prompt, options) =>
      void startNewChatWithPrompt({
        projectId: customizeLocation?.projectId ?? activeProjectId,
        prompt,
        ...options,
      }),
    onOpenSettings: (target) =>
      openSettingsPath(target == null ? PLUGINS_SETTINGS_PATH : buildPluginSettingsPath(target)),
    onOpenAgentsSettings: () => openAgentSettings("codex"),
    onOpenHooksSettings: () => openSettingsPath(CODEX_HOOKS_SETTINGS_PATH),
  };
  const renderCustomizeItem = (
    sceneOwner: WorkbenchSceneOwner,
    surface: WorkbenchSurfaceDescriptor | undefined,
  ) => {
    if (isRemoteSpace() || !isCustomizeItemSurface(surface)) return null;
    const context = {
      hostId: activeSession?.thread?.executionHostId ?? "local",
      projectId: activeSession?.projectId ?? null,
    };
    const navigation: CustomizeNavigation =
      sceneOwner.kind === "session"
        ? {
            ...customizeNavigation,
            projectId: context.projectId,
            onStartChat: (prompt, options) =>
              void startNewChatWithPrompt({ projectId: context.projectId, prompt, ...options }),
            openItem: (item, options) =>
              void presentCustomizeItem(item, options, { owner: sceneOwner, context }),
          }
        : customizeNavigation;
    return (
      <WorkbenchCustomizeItemSurface
        surface={surface}
        sceneOwner={sceneOwner}
        navigation={navigation}
        hostId={context.hostId}
        onClose={() =>
          void executeSceneCommand(sceneOwner, { kind: "close_tab", tabId: surface.id })
        }
      />
    );
  };
  // Pages and Inboxes reach Automations through this, wherever they are shown.
  const openAutomationRun = (automationId: string, sessionId: string) =>
    void presentAutomationChat(sessionId, (presented) =>
      buildAutomationsPath({ automationId, runSessionId: presented }),
    );
  const automationsNavigation: AutomationsNavigation = {
    openTask: (automationId) => navigateAutomations(buildAutomationsPath({ automationId })),
    editTask: (automationId, field) =>
      navigateAutomations(
        buildAutomationsPath({ automationId, automationMode: "edit", automationField: field }),
      ),
    openRun: openAutomationRun,
    createForPage: (page, role) => setPageAutomation({ ...page, role }),
    suggestForPage: (page, suggestion) =>
      void sessionCommands.startPageChat({
        projectId: page.projectId,
        pageId: page.pageId,
        titleSnapshot: page.title,
        prompt: buildPageAutomationSuggestionPrompt(suggestion, page, intl),
      }),
  };
  // A tip leads to the Inbox of where the person is, as the Inbox shortcut does.
  const tipsNavigation: TipsNavigation = { openInbox: captureInbox };
  const automationsSidebarNavigation: AutomationsSidebarNavigation = {
    tasks: automations,
    selectedTaskId: automationsRouteState?.automationId ?? null,
    activeRunSessionId: automationRunPresented
      ? (automationsRouteState?.runSessionId ?? null)
      : null,
    onSelectTask: (task) => {
      if (task.kind === "heartbeat") {
        openAutomationChat(task);
        return;
      }
      navigateAutomations(buildAutomationsPath({ automationId: task.id }));
    },
    onOpenRun: (task, run) => {
      if (run.sessionId) openAutomationRun(task.id, run.sessionId);
    },
    onOpenInbox: (projectId) => {
      setAutomationsPath(null);
      if (projectId === null) void openInbox();
      else selectProject(projectId);
    },
    onCreateTask: () => navigateAutomations(buildAutomationsPath({ automationMode: "create" })),
    onEditTask: (task) =>
      navigateAutomations(buildAutomationsPath({ automationId: task.id, automationMode: "edit" })),
    onTaskDeleted: (task) => {
      if (automationsRouteState?.automationId === task.id)
        navigateAutomations(buildAutomationsPath(), { replace: true });
    },
  };
  const openImportedPage = useCallback(
    (pageId: string) => {
      void presentLibraryTarget({ kind: "page", pageId }).then((opened) => {
        if (opened) setSettingsPath(null);
      });
    },
    [presentLibraryTarget, setSettingsPath],
  );
  const startImportTidyChat = (prompt: string) =>
    void startNewChatWithPrompt({ projectId: activeProjectId, prompt });
  const openSettingsThreadSessionById = useCallback<SettingsOpenThread>(
    async (threadId, context) => {
      const opened = await openAttachedThreadSessionById(threadId, context);
      if (!opened) return;

      setSettingsPath(null);
    },
    [openAttachedThreadSessionById, setSettingsPath],
  );
  const openAgentsChat = (sessionId: string, dockProjectId: string | null = null) => {
    const open = async () => {
      if (dockProjectId && !isRemoteSpace()) {
        const chat = await sessionCatalog.prefetch(sessionId);
        const location = workbenchWindow.owner.read().windowState.location;
        if (location.kind !== "project" || location.projectId !== dockProjectId) return;
        if (chat?.projectId === dockProjectId && !chat.archived) {
          updateProjectAgentDock(dockProjectId, (dock) => ({
            ...dock,
            binding: { kind: "session", sessionId },
          }));
          return;
        }
      }
      closePendingWorktreeRoute();
      setAutomationsPath(null);
      await sessionCommands.openProjectSessionById(sessionId);
    };
    void open().catch(() => {
      toast.danger(
        intl.formatMessage({
          id: "workbench.workbenchRuntime.agentsChatUnavailable",
          defaultMessage: "Couldn’t open chat",
        }),
      );
    });
  };
  /** The Scene a reference opens relative to when its surface names none: the selected one. */
  const readSelectedSceneOwner = (): WorkbenchSceneOwner | null => {
    const location = workbenchWindow.owner.read().windowState.location;
    if (location.kind === "project") return { kind: "project", projectId: location.projectId };
    if (location.kind === "session") return { kind: "session", sessionId: location.sessionId };
    if (location.kind === "library") return LIBRARY_SCENE_OWNER;
    if (location.kind === "inbox") return INBOX_SCENE_OWNER;
    if (location.kind === "customize") return CUSTOMIZE_SCENE_OWNER;
    return null;
  };
  const nodexReferenceRouter = createWorkbenchNodexReferenceRouter({
    selectedSceneOwner: readSelectedSceneOwner,
    presentLibraryContent: presentLibraryTarget,
    presentProjectView: presentExistingDatabaseView,
    readingSession: () => activeSession,
    openSideChat: panelOpeners.openExistingSideChat,
    readSession: sessionCatalog.prefetch,
    bindProjectAgentDock: (projectId, sessionId) =>
      updateProjectAgentDock(projectId, (dock) => ({
        ...dock,
        binding: { kind: "session", sessionId },
      })),
    selectSession: async (sessionId) => {
      closePendingWorktreeRoute();
      setAutomationsPath(null);
      await sessionCommands.openProjectSessionById(sessionId);
    },
    ...(onOpenPageInNewWindow ? { openPageInNewWindow: onOpenPageInNewWindow } : {}),
    ...(onOpenProjectSessionInNewWindow
      ? {
          openSessionInNewWindow: async (sessionId: string) => {
            const session = await sessionCatalog.prefetch(sessionId);
            if (!session || session.archived) return false;
            await onOpenProjectSessionInNewWindow(
              presentWorkbenchSession({
                domain: session,
                scene: sessionCatalog.resolveScene(session),
              }),
            );
            return true;
          },
        }
      : {}),
    openInSpace: openSpaceLink,
  });
  const panelCommands = useWorkbenchPanelCommandRouter({
    activeSession,
    activePanelOwnerKey,
    activeProjectSceneId: activeProjectScene ? selectedProjectSceneId : null,
    openProjectScenePanelAction,
    projects,
    windowSessionId,
    sidePanelOpen,
    bottomPanelOpen,
    controller: panelController,
    lifecycle: panelLifecycle,
    panelOpeners,
    sessionCommands,
    createSessionViewTab,
    resolveProjectDefaultDatabaseViewId,
    openPageStage,
    openLibraryPage: async (pageId, titleSnapshot, panelId, leafId) => {
      await presentLibraryTarget(
        { kind: "page", pageId },
        { titleSnapshot, targetPanelId: panelId, targetLeafId: leafId },
      );
    },
    commandKeymapState,
    openAgentsTab,
    openNewPage: async (placement) =>
      activeSession
        ? await openNewPage({ kind: "session", sessionId: activeSession.id }, placement)
        : false,
    focusedPanelGroupRef,
    panelTabShortcutStateRef,
  });
  const {
    cycleFocusedPanelTab,
    closeFocusedPanelTab,
    dispatchPanelAction,
    resolveActivePanelCapabilities,
  } = panelCommands;

  // A link from the system, a reminder or another window opens once, like a reference clicked here.
  const openIncomingNodexLink = useEffectEvent((link: WorkbenchIncomingNodexLink) => {
    closePendingWorktreeRoute();
    setAutomationsPath(null);
    setSettingsPath(null);
    void nodexReferenceRouter.open(link.destination, {
      source: { surface: "workbench" },
      gesture: { kind: "menu", action: "open" },
      homeProjectId: link.projectId,
    });
  });
  useEffect(() => {
    if (incomingNodexLink) openIncomingNodexLink(incomingNodexLink);
  }, [incomingNodexLink]);

  const chromeCommands = useWorkbenchChromeCommands({
    activePanelOwner:
      activePanelOwnerKey && rightPanel && bottomPanel
        ? {
            key: activePanelOwnerKey,
            panels: { right: rightPanel, bottom: bottomPanel },
          }
        : null,
    controller: panelController,
    lifecycle: {
      setActivePanelCollapsed: setActiveWorkbenchPanelCollapsed,
      updateActivePanel: updateActiveWorkbenchPanel,
    },
    navigateBack: workbenchWindow.navigateBack,
    navigateForward: workbenchWindow.navigateForward,
    landOnScene: workbenchWindow.landOnScene,
    workbenchRootRef,
    shellMainContentWidth,
    shellBodyHeight: shellBodySize.height,
    regularRightPanelWidth,
    rightPanelRequestedWidth,
    bottomPanelHeight,
    bottomPanelRequestedHeight,
    rightPanelSide: sessionContentSide,
  });
  const {
    showActiveRightPanel,
    hideActiveRightPanel,
    showActiveBottomPanel,
    hideActiveBottomPanel,
    setActiveRightPanelFullWidth,
    executeShellNavigation,
    resizeRightPanel,
    resizeBottomPanel,
  } = chromeCommands;
  // Back from Settings closes it like Escape, so its return hooks run and history steps back.
  const navigateWindowHistory = (direction: "back" | "forward") => {
    if (direction === "back" && settingsPath !== null) {
      closeSettings();
      return;
    }
    executeShellNavigation(direction);
  };
  const activeSessionRightPanel = activeSessionPanelModel?.rightPanel ?? null;
  /** Shows the Chat in place of the content panel, keeping full view and every content tab. */
  const presentSessionConversationInFullView = () => {
    if (!activeSessionRightPanel) return;
    void updateActiveWorkbenchPanel("right", {
      collapsed: true,
      size: { ...activeSessionRightPanel.size, fullWidth: true },
    });
  };
  /** Places the Chat in the pane on `side`, its content beside it, and remembers the choice. */
  const moveSessionConversationToSide = (side: WorkbenchPanelSide) => {
    if (!activeSessionRightPanel) return;
    const contentSide = oppositeWorkbenchPanelSide(side);
    updatePreferredSessionContentSide(contentSide);
    void updateActiveWorkbenchPanel("right", {
      collapsed: false,
      side: contentSide,
      size: { ...activeSessionRightPanel.size, fullWidth: false },
    });
  };
  const rightPanelComposerOverlayPlacement: FloatingComposerPlacement | undefined =
    activeSessionScene && activeSession
      ? {
          control: {
            state: activeSessionScene.composerOverlay,
            attention: "none",
            onStateChange: updateActiveSessionComposerOverlay,
          },
          // Browser pages own their full height; other surfaces scroll clear of the composer.
          reserveContent:
            !rightActiveRenderableTab ||
            !("kind" in rightActiveRenderableTab) ||
            (rightActiveRenderableTab.kind !== "browser" &&
              rightActiveRenderableTab.kind !== "plugin_app"),
          title: presentSessionTitle(activeSession, intl),
          menuItems: [
            {
              id: "full-view",
              label: intl.formatMessage({
                id: "workbench.workbenchRuntime.openInFullView",
                defaultMessage: "Open in full view",
              }),
              icon: <EnterFullViewIcon />,
              onSelect: presentSessionConversationInFullView,
            },
            {
              id: "left",
              label: intl.formatMessage({
                id: "workbench.workbenchRuntime.moveToLeftPane",
                defaultMessage: "Move to left pane",
              }),
              icon: <MoveToLeftPaneIcon />,
              onSelect: () => moveSessionConversationToSide("left"),
            },
            {
              id: "right",
              label: intl.formatMessage({
                id: "workbench.workbenchRuntime.moveToRightPane",
                defaultMessage: "Move to right pane",
              }),
              icon: <MoveToRightPaneIcon />,
              onSelect: () => moveSessionConversationToSide("right"),
            },
          ],
          onDropBesideContent: (side) => moveSessionConversationToSide(side),
        }
      : undefined;
  const browserSidebarState = useBrowserSidebarRendererState();
  const browserTabSnapshotByKey = useMemo(
    () =>
      new Map(
        browserSidebarState.state.tabs.map((snapshot) => [
          makeBrowserSidebarTabKey(snapshot),
          snapshot,
        ]),
      ),
    [browserSidebarState.state.tabs],
  );

  const { panelGroupTabs, browserRetentionTabs, visibleBrowserTabIds } =
    useWorkbenchPanelProjection({
      openWebLink: linkRouter.openLink,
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
      lifecycle: panelLifecycle,
      openers: panelOpeners,
      sessionCommands,
      panelCommands,
      controller: panelController,
      surface: {
        activeSearchQuery,
        browserViewScopeId: windowSessionId,
        onOpenBrowserSettings: openBrowserSettings,
        onOpenPageInNewWindow,
        onOpenLibraryTarget: (target, { sourceSurfaceId, placement, ...options }) =>
          presentLibraryTarget(target, {
            ...options,
            placement: placement ?? { kind: "same-group", sourceSurfaceId },
          }),
        windowSessionId,
        onLeavePageStage,
        pageStageCloseRef,
        pageStagePersistRef,
        pageStageSessionSnapshotRef,
        searchByProject,
        setSearchQuery,
        taskSearchOpenTick,
        onSearchInFiles: () => openCommandPalette({ mode: "text" }),
        onOpenPageApp:
          isRemoteSpace() || !activeRenderSession
            ? undefined
            : (panelId, sourceSurfaceId, binding) =>
                handleOpenPageApp(
                  { kind: "session", sessionId: activeRenderSession.id },
                  panelId,
                  sourceSurfaceId,
                  binding,
                ),
        onOpenPlugins: openCustomize,
        renderCustomizeItem: (tabId) =>
          activeSessionScene
            ? renderCustomizeItem(
                activeSessionScene.owner,
                activeSessionScene.panelSurfacesById[tabId],
              )
            : null,
        onOpenPluginFile: isRemoteSpace()
          ? undefined
          : (panelId, sourceSurfaceId, binding, title) => {
              if (isRemoteSpace() || activeRenderSession?.projectId !== binding.projectId) return;
              openPluginFile(
                { kind: "session", sessionId: activeRenderSession.id },
                panelId,
                sourceSurfaceId,
                binding,
                title,
              );
            },
      },
      conversation: {
        composerEnterBehavior,
        threadQueueFollowUpsEnabled,
        onOpenHooksSettings: openHooksSettings,
        onQueueingEnabledChange: handleThreadQueueFollowUpsEnabledChange,
        onRefreshSessions: refreshProjectSessions,
      },
      automation: {
        chats: automationChatOptions,
        onOpenAutomations: openAutomations,
        onOpenLocalEnvironmentsSettings: openLocalEnvironmentsSettings,
      },
      onOpenPageStageHistoryModal: setPageStageHistoryModal,
      onUpdateSessionViewTab: updateSessionViewTab,
      onOpenAgentsChat: openAgentsChat,
    });
  const mountedBrowserTabIds = useMemo(
    () =>
      activeRenderSession && activeSessionPanelModel
        ? collectMountedBrowserTabIds(activeRenderSession, activeSessionPanelModel, {
            right: rightPanelMotion.mounted,
            bottom: bottomPanelMotion.mounted,
          })
        : new Set<string>(),
    [
      activeRenderSession,
      activeSessionPanelModel,
      bottomPanelMotion.mounted,
      rightPanelMotion.mounted,
    ],
  );
  const projectBrowserRetentionTabs: WorkbenchTabProjection[] = (() => {
    if (!activeProjectScene || !activeProject || !projectSceneKey) return [];
    return Object.values(activeProjectScene.panelSurfacesById).flatMap((surface, index) =>
      surface.kind === "browser"
        ? [
            {
              id: surface.id,
              sessionId: projectSceneKey,
              projectId: activeProject.id,
              panelId: findWorkbenchPanelLeafForTab(
                activeProjectScene.panels.right.layout,
                surface.id,
              )
                ? ("right" as const)
                : ("bottom" as const),
              title: surface.titleSnapshot,
              order: index,
              stateKey: surface.stateKey,
              state: surface.state,
              createdAt: activeProjectScene.touchedAt,
              updatedAt: activeProjectScene.touchedAt,
              kind: "browser" as const,
              browserTabId: surface.config.browserTabId,
              config: {
                projectId: activeProject.id,
                ...surface.config,
              },
            },
          ]
        : [],
    );
  })();
  const visibleProjectBrowserTabIds = (() => {
    const visible = new Set<string>();
    if (!activeProjectScene) return visible;
    for (const panelId of ["right", "bottom"] as const) {
      const panel = activeProjectScene.panels[panelId];
      if (panel.collapsed) continue;
      for (const leaf of listWorkbenchPanelLeaves(panel.layout)) {
        const surface = leaf.activeTabId
          ? activeProjectScene.panelSurfacesById[leaf.activeTabId]
          : null;
        if (surface?.kind === "browser") visible.add(surface.id);
      }
    }
    return visible;
  })();

  useEffect(() => {
    if (settingsPath !== null) return;
    const atMediumWidth = shellWidthClass !== "wide";
    const atNarrowWidth = shellWidthClass === "narrow";
    const crossedMediumWidth = atMediumWidth !== shellAtMediumWidthRef.current;
    const crossedNarrowWidth = atNarrowWidth !== shellAtNarrowWidthRef.current;
    if (!crossedMediumWidth && !crossedNarrowWidth) return;

    shellAtMediumWidthRef.current = atMediumWidth;
    shellAtNarrowWidthRef.current = atNarrowWidth;

    if (!activePanelOwnerKey || !rightPanel) return;

    const shouldClearRightPanel =
      !activeOwnedSceneOwner &&
      ((crossedMediumWidth && atMediumWidth && sidebarOpen && sidePanelOpen) ||
        (crossedNarrowWidth && atNarrowWidth && sidePanelOpen));
    if (shouldClearRightPanel) {
      const overrideKey = makeWorkbenchPanelSlotKey(activePanelOwnerKey, "right");
      updatePanelCollapsedOverrides((current) => ({
        ...current,
        [overrideKey]: true,
      }));
      void updateActivePanel("right", {
        collapsed: true,
        size: {
          ...rightPanel.size,
          fullWidth: false,
        },
      })
        .catch((error) => {
          toast.danger(
            error instanceof Error
              ? error.message
              : getIntl().formatMessage({
                  id: "workbench.workbenchRuntime.updatePanelFailed",
                  defaultMessage: "Unable to update panel",
                }),
          );
        })
        .finally(() => {
          updatePanelCollapsedOverrides((current) => {
            if (!(overrideKey in current)) return current;
            const next = { ...current };
            delete next[overrideKey];
            return next;
          });
        });
    }

    if (crossedNarrowWidth && atNarrowWidth && sidebarOpen) {
      setSidebarCollapsedWithCodexState(true, { animate: false });
    }
  }, [
    updatePanelCollapsedOverrides,
    activePanelOwnerKey,
    activeOwnedSceneOwner,
    rightPanel,
    setSidebarCollapsedWithCodexState,
    settingsPath,
    sidePanelOpen,
    sidebarOpen,
    shellWidthClass,
    updateActivePanel,
  ]);

  const toggleThreadSummaryPanel = useCallback(() => {
    toggleThreadSummaryPanelPinnedOpen();
  }, [toggleThreadSummaryPanelPinnedOpen]);
  const threadSummaryCommands: WorkbenchThreadSummaryCommands = (() => ({
    selectPanelTab,
    setPanelCollapsed: setActivePanelCollapsed,
    openAutomationSidePanel,
    openAutomations,
    setAutomationStatus: async (automationId, status) => {
      const task = automations.tasks.find((candidate) => candidate.id === automationId);
      if (task) await automations.setTaskStatus(task, status);
    },
    openProcessOutput: openProcessOutputInCurrentSession,
    openProcessManager: () => {
      setProcessManagerOpen(true);
    },
    presentBrowserTab: browserUsePresentation.presentBrowserTab,
    openSessionSideChat: async (sideChatSessionId) => {
      const parentThreadId = sessionExecutionThreadId(activeSession);
      if (!activeSession || !parentThreadId) return;
      await openExistingSideChat(
        { kind: "runtime", sessionId: sideChatSessionId, parentThreadId },
        activeSession,
        beginWorkbenchFocus(),
      );
    },
    restoreSessionSideChatTab: async (sideChatSessionId, title) => {
      if (!activeSession) return;
      await openSideChatSurface({
        sourceSessionId: activeSession.id,
        sideChatSessionId,
        title: title.trim() || getSideChatTabTitle(1),
        presentation: "background",
      });
    },
  }))();
  const threadSummary = useWorkbenchThreadSummary({
    activeSession,
    windowSessionId,
    layoutMode: threadSummaryPanelLayoutMode,
    mainContentWidth: mainContentTargetWidth,
    rightPanelFullWidth,
    pinnedOpen: threadSummaryPanelPinnedOpen,
    sideChatTabs: activeSession ? (sideChatTabsBySession[activeSession.id] ?? []) : [],
    previewTabsByPanel,
    automations: automations.tasks,
    commands: threadSummaryCommands,
  });
  const {
    mounted: threadSummaryPanelMounted,
    open: threadSummaryPanelOpen,
    hideImmediately: threadSummaryPanelHideImmediately,
    contentShift: threadSummaryPanelContentShift,
    sideChatRows: threadSummarySideChatRows,
    browserRows: threadSummaryBrowserRows,
    heartbeats: threadSummaryHeartbeats,
    onOpenSideChatRow: openSummarySideChatRow,
    onOpenBrowserRow: openSummaryBrowserRow,
    onOpenAutomation: openSummaryAutomation,
    onOpenProcessManager: openSummaryProcessManager,
    onOpenBackgroundTerminalOutput: openSummaryBackgroundTerminalOutput,
  } = threadSummary;
  const threadSummaryHeaderAction = (
    <WorkbenchThreadSummaryHeader
      activeSession={activeSession}
      pinnedOpen={threadSummaryPanelPinnedOpen}
      onTogglePinnedOpen={toggleThreadSummaryPanel}
      summary={threadSummary}
      onOpenSubagentsPanel={() => {
        const rootThreadId =
          activeSession?.executionRef?.threadId ?? activeSession?.thread?.threadId;
        if (rootThreadId) void openSubagentsPanelTab(rootThreadId);
      }}
    />
  );

  const toggleActiveSidePanel = () => {
    if (!activePanelOwnerKey || activeOwnedSceneOwner) return;
    if (!sidePanelOpen) {
      void showActiveRightPanel();
      return;
    }
    void hideActiveRightPanel();
  };

  const sessionContentTabCount = activeSessionPanelModel
    ? Object.values(activeSessionPanelModel.renderableTabsByPanelLeaf.right).reduce(
        (count, tabs) => count + tabs.length,
        0,
      )
    : 0;
  /**
   * Enters full view showing the selected content, or returns a full view to split view. Without
   * content, it opens a New tab to show.
   */
  const setSessionWorkspaceFullView = (fullView: boolean) => {
    if (!sessionWorkspace) return;
    if (sessionContentTabCount > 0) {
      setActiveRightPanelFullWidth(fullView);
      return;
    }
    if (!resolveActivePanelCapabilities("right").actions.browser.available) return;
    // Settle the layout first, so the New tab appears in place without a passing layout.
    setActiveRightPanelFullWidth(fullView);
    void dispatchPanelAction("browser", { panelId: "right" });
  };
  const toggleActiveWorkspaceFullView = () => {
    if (!sessionWorkspace) return;
    setSessionWorkspaceFullView(sessionWorkspace.layout !== "full");
  };

  /** What the bottom panel presents when it opens. */
  const resolveActiveBottomSurface = () => {
    if (activeOwnedScene) {
      const tabId = getWorkbenchPanelActiveLeaf(activeOwnedScene.panels.bottom.layout).activeTabId;
      return tabId ? activeOwnedScene.panelSurfacesById[tabId] : null;
    }
    if (!activeSession) return null;
    const tabId = resolveSessionPanelActiveTabId(activeSession, "bottom");
    return activeSession.tabs.find((tab) => tab.id === tabId) ?? null;
  };

  const toggleActiveBottomPanel = () => {
    if (!activePanelOwnerKey) return;
    if (bottomPanelOpen) {
      returnFocusFromPanel("bottom", (focus) => workbenchWindow.landOnScene("composer", focus));
      void hideActiveBottomPanel();
      return;
    }

    const hasBottomPanelContent = activeOwnedScene
      ? listWorkbenchPanelLeaves(activeOwnedScene.panels.bottom.layout).some(
          (leaf) => leaf.tabIds.length > 0,
        )
      : (activeSessionPanelModel?.bottomRenderableTabs.length ?? 0) > 0;
    if (hasBottomPanelContent) {
      const surface = resolveActiveBottomSurface();
      void showActiveBottomPanel().then(() => requestTerminalFocus(surface));
      return;
    }

    if (projectSceneOwner && activeProject) {
      const workspaceRoot = projectWorkspaceRootOrNull(activeProject);
      if (!workspaceRoot) {
        void showActiveBottomPanel();
        return;
      }
      void openProjectSceneManualSurface(activeProject.id, "terminal", {
        panelId: "bottom",
        targetLeafId: activeProjectScene?.panels.bottom.layout.activeLeafId,
      }).then((opened) => {
        if (!opened) void showActiveBottomPanel();
      });
      return;
    }

    if (activeOwnedSceneOwner) {
      void showActiveBottomPanel();
      return;
    }

    const terminalAvailable = resolveActivePanelCapabilities("bottom").actions.terminal.available;
    if (activeSession && terminalAvailable) {
      void dispatchPanelAction("terminal", {
        panelId: "bottom",
      });
      return;
    }

    void showActiveBottomPanel();
  };

  const resolveNewTabOwnerContext = useCallback(
    (owner: WorkbenchSceneOwner, panelId: PanelId): WorkbenchNewTabOwnerContext | null => {
      const canOpenBottomTerminal = (terminalAvailable: boolean) =>
        panelId === "right" && !bottomPanelOpen && terminalAvailable;
      if (owner.kind === "session") {
        if (activeSession?.id !== owner.sessionId) return null;
        const project = projects.find((candidate) => candidate.id === activeSession.projectId);
        // Singletons stay listed: choosing one that is already open switches to it.
        return {
          taskProject,
          actions: filterAvailablePanelActions(
            panelActions,
            [],
            panelId,
            sessionPanelOwner(activeSession, project ?? null),
          ),
          currentProjectId: activeSession.projectId,
          canOpenBottomTerminal: canOpenBottomTerminal(
            resolveActivePanelCapabilities("bottom").actions.terminal.available,
          ),
        };
      }
      if (owner.kind !== "project" || activeProject?.id !== owner.projectId) return null;
      const projectWorkspaceRoot = projectWorkspaceRootOrNull(activeProject);
      return {
        taskProject,
        actions: filterAvailablePanelActions(panelActions, [], panelId, {
          kind: "project",
          projectId: activeProject.id,
          projectWorkspaceRoot,
        }),
        currentProjectId: activeProject.id,
        canOpenBottomTerminal: canOpenBottomTerminal(projectWorkspaceRoot !== null),
      };
    },
    [
      activeProject,
      activeSession,
      bottomPanelOpen,
      projects,
      resolveActivePanelCapabilities,
      panelActions,
      taskProject,
    ],
  );
  const { createManualTab: createSessionManualTab } = sessionCommands;
  const runNewTabAction = async (
    action: PanelNewTabActionKind,
    { owner, panelId, leafId, isCurrent }: WorkbenchNewTabPlacement,
  ) => {
    if (action === "agents") {
      return await openAgentsTab({ panelId, leafId, isCurrent });
    }
    if (action === "new_page") {
      return await openNewPage(owner, { panelId, leafId, isCurrent });
    }
    if (owner.kind === "project") {
      return await openProjectScenePanelAction(owner.projectId, action, { panelId, leafId });
    }
    if (owner.kind !== "session" || activeSession?.id !== owner.sessionId) return false;
    // Review is a singleton: an open Review is revealed instead of duplicated.
    if (action === "review") return await createSessionManualTab("review", panelId, leafId);
    return await dispatchPanelAction(action, { panelId, leafId });
  };
  const openNewTabLibraryTarget = useCallback(
    async (
      target: LibraryRouteTarget,
      placement: WorkbenchNewTabPlacement & { readonly title?: string },
    ) =>
      await presentLibraryTarget(target, {
        owner: placement.owner,
        ...(placement.title ? { titleSnapshot: placement.title } : {}),
        targetPanelId: placement.panelId,
        targetLeafId: placement.leafId,
        isCurrent: placement.isCurrent,
      }),
    [presentLibraryTarget],
  );
  const newTabPort = useWorkbenchNewTabPortValue({
    windowOwner: workbenchWindow.owner,
    executeSceneCommand,
    isMac: isMacPlatform,
    commandKeymapState: commandKeymapState ?? null,
    commands: {
      resolveOwnerContext: resolveNewTabOwnerContext,
      runAction: runNewTabAction,
      openLibraryTarget: openNewTabLibraryTarget,
    },
  });

  /**
   * Opens the conversation a notice is about: its chat, then the side-chat tab inside it when a
   * side chat spoke. Desktop notifications and Readbacks share this route.
   */
  const presentNoticeConversation = async (
    notice: DesktopNotificationTargetSource,
    focus: WorkbenchFocusAttempt,
  ): Promise<DesktopNotificationTarget | null> => {
    const target = resolveDesktopNotificationTarget(notice);
    if (!target) return null;

    const opened = await openAttachedThreadSessionById(
      target.threadId,
      target.kind === "runtime" ? { runtimeSessionId: target.sessionId } : undefined,
    );
    if (!opened) return null;
    const openedLocation = workbenchWindow.owner.read().windowState.location;
    // Side chats open in the Session navigation presented, not the one this action started in.
    const presented = await waitForThreadSession(target.threadId);
    if (!presented) return null;

    const sideChat =
      target.kind === "runtime"
        ? target.sideChatSessionId && {
            kind: "runtime" as const,
            sessionId: target.sideChatSessionId,
            parentThreadId: target.threadId,
          }
        : target.sideChatThreadId && {
            kind: "native" as const,
            threadId: target.sideChatThreadId,
            parentThreadId: target.threadId,
            parentNavigationPath: notice.navigationPath ?? `thread:${target.threadId}`,
          };
    if (workbenchWindow.owner.read().windowState.location !== openedLocation) return null;
    if (sideChat) {
      if (!(await openExistingSideChat(sideChat, presented, focus))) return null;
    } else {
      workbenchWindow.landOnScene("composer", focus);
    }
    return target;
  };

  /** Opens the Inbox row a notice is about, or its Page once the row has left the Inbox. */
  const presentNoticeInboxEntry = async (
    { pageId, turnEpisode, scope }: NonNullable<DesktopNotificationActionInvocation["inboxEntry"]>,
    focus: WorkbenchFocusAttempt,
  ): Promise<void> => {
    const entry = await readInboxEntry(pageId);
    if (!entry || (turnEpisode && entry.turn?.turn.episode !== turnEpisode)) {
      await presentLibraryTarget({ kind: "page", pageId }, {});
      return;
    }
    const inboxScope = scope.kind === "all" ? scope : entry.scope;
    requestInboxEntryOpen({
      pageId: entry.pageId,
      scope: inboxScope,
      view: entry.rowKind === "turn" || entry.waiting ? entry.place : "activity",
    });
    await openInboxScope(inboxScope, false);
    workbenchWindow.focusLanding.request(inboxEntryFocusTarget(inboxScope, entry.pageId), focus);
  };

  const handleDesktopNotificationAction = async (
    invocation: DesktopNotificationActionInvocation,
    focus: WorkbenchFocusAttempt,
  ): Promise<void> => {
    if (invocation.automationId) {
      automationsNavigation.openTask(invocation.automationId);
      return;
    }
    const isInPlace = workbenchWindow.owner.holdPlace();
    const target = await presentNoticeConversation(invocation, focus).catch((error: unknown) => {
      // Opening a chat that is archived or gone fails; its Page's row still stands for it.
      if (!invocation.inboxEntry) throw error;
      return null;
    });
    if (!target) {
      // Without a chat to open, the notice opens its Page's row, unless the person has moved on.
      if (invocation.inboxEntry && isInPlace())
        await presentNoticeInboxEntry(invocation.inboxEntry, focus);
      return;
    }

    if (target.kind === "runtime") {
      await executeRuntimeDesktopNotificationAction(
        invocation,
        target.sideChatSessionId ?? target.sessionId,
        (input) =>
          agentRuntimeRuntime.message({
            sessionId: input.sessionId,
            message: { messageId: createUuidV7(), text: input.text },
          }),
      );
      return;
    }

    const manager = codexAppServerRegistry.getForHostId(invocation.hostId);
    await executeDesktopNotificationAction(invocation, manager);
  };

  /** Notices act one at a time, so a later click never lands before an earlier navigation. */
  const runNoticeAction = (run: () => Promise<unknown>): Promise<void> => {
    const action = noticeActionChainRef.current
      .catch(() => undefined)
      .then(run)
      .then(() => undefined);
    noticeActionChainRef.current = action;
    return action;
  };

  const openDesktopNotification = (invocation: DesktopNotificationActionInvocation) => {
    const focus = beginWorkbenchFocus();
    return runNoticeAction(() => handleDesktopNotificationAction(invocation, focus));
  };

  const openReadback = (readback: Readback) => {
    const focus = beginWorkbenchFocus();
    void runNoticeAction(() => presentNoticeConversation(readback.navigation, focus));
  };

  const executeWorkbenchCommand = ({
    commandId,
    source,
    browserTab,
    inboxScope,
  }: WorkbenchCommandInvocation): boolean => {
    switch (commandId) {
      case "focusBrowserAddressBar":
        return panelCommands.focusActiveBrowserAddress(browserTab);
      case "openBrowserTab":
        return panelCommands.openBrowserTab(browserTab);
      case "closeTab":
        return panelCommands.closeBrowserTab(browserTab);
      case "settings":
        openSettings();
        return true;
      case "openInbox":
        if (!inboxScope) return false;
        void openInboxScope(inboxScope, false);
        return true;
      case CAPTURE_TO_INBOX_COMMAND_ID:
        return captureToInbox(source);
      case TOGGLE_BOTTOM_PANEL_COMMAND_ID:
        toggleActiveBottomPanel();
        return true;
      case TOGGLE_SIDE_PANEL_COMMAND_ID:
        toggleActiveSidePanel();
        return true;
      case TOGGLE_FULL_VIEW_COMMAND_ID:
        toggleActiveWorkspaceFullView();
        return true;
      case "newThread":
        void sessionCommands.pressNewChat(newChatProjectId);
        return true;
      case "chooseNewChatProject":
        void sessionCommands.chooseNewChatProject(newChatProjectId);
        return true;
    }
  };

  const commandPort: WorkbenchCommandPort = (() => ({
    navigate: navigateWindowHistory,
    toggleSidebar: () => {
      toggleSidebarCollapsed();
    },
    renameThread: () => {
      if (!activeSession) return;
      openRenameSessionDialog(activeSession);
    },
    cyclePanelTab: (direction) => {
      cycleFocusedPanelTab(panelTabCycleRequestDirectionToOffset(direction), null, {
        respectActiveElementGuard: true,
      });
    },
    closePanelTab: () => {
      closeFocusedPanelTab(null, { respectActiveElementGuard: true });
    },
    execute: (invocation) => {
      // Panel commands act on the selected chat's panels, so they wait for its details.
      if (
        !selectedSessionDetailReady &&
        (invocation.commandId === TOGGLE_BOTTOM_PANEL_COMMAND_ID ||
          invocation.commandId === TOGGLE_SIDE_PANEL_COMMAND_ID ||
          invocation.commandId === TOGGLE_FULL_VIEW_COMMAND_ID)
      ) {
        pendingWorkbenchCommandInvocationsRef.current.push(invocation);
        return true;
      }
      return executeWorkbenchCommand(invocation);
    },
    openCommandPalette,
    goToPages: workbenchWindow.selectLibrary,
    goToInsights: openInsights,
    goToSettled: openSettledChats,
    goToSettings: openSettings,
    toggleSettings,
    openKeyboardShortcuts: openKeyboardShortcutHelp,
    openDesktopNotification,
  }))();

  // While setup holds the window, shortcuts and menu commands have nothing to act on.
  const commandsAvailable = !firstRun.workbenchInert;
  useEffect(() => {
    if (!onRegisterCommandPort || !commandsAvailable) return undefined;
    return onRegisterCommandPort(commandPort);
  }, [commandPort, commandsAvailable, onRegisterCommandPort]);

  const executePendingWorkbenchCommands = useEffectEvent(() => {
    const pending = pendingWorkbenchCommandInvocationsRef.current.splice(0);
    for (const invocation of pending) executeWorkbenchCommand(invocation);
  });
  useEffect(() => {
    if (!selectedSessionDetailReady) return;
    executePendingWorkbenchCommands();
  }, [selectedSessionDetailReady]);

  const sidebarCollapseControlLabel = sidebarLogicalCollapsed
    ? intl.formatMessage({
        id: "workbench.workbenchRuntime.showSidebar",
        defaultMessage: "Show sidebar",
      })
    : intl.formatMessage({
        id: "workbench.workbenchRuntime.hideSidebar",
        defaultMessage: "Hide sidebar",
      });
  const sidebarCollapseControlButton = (
    <NodexTooltip
      delayOpen
      tooltipContent={intl.formatMessage(
        commandTitleMessage({ id: "toggleSidebar", title: "Toggle sidebar" }),
      )}
      shortcutLabel={formatCommandShortcutLabel(
        commandKeymapState ?? createCommandKeymapState({}, isMacPlatform ? "macOS" : "windows"),
        "toggleSidebar",
        "CmdOrCtrl+Shift+S",
      )}
      side="bottom"
      disabled={sidebarAnimating || sidebarClickInFlight}
    >
      <button
        type="button"
        onClick={() => {
          setSidebarClickInFlight(true);
          toggleSidebarCollapsed();
        }}
        onPointerLeave={() => setSidebarClickInFlight(false)}
        aria-label={sidebarCollapseControlLabel}
        className={SIDEBAR_COLLAPSED_CHROME_BUTTON_CLASS}
        style={{ viewTransitionName: "sidebar-trigger" }}
      >
        {sidebarLogicalCollapsed ? (
          <SidebarHiddenIcon className="icon-xs" />
        ) : (
          <SidebarVisibleIcon className="icon-xs" />
        )}
      </button>
    </NodexTooltip>
  );
  const backCommand = WORKBENCH_NAVIGATION_COMMANDS.back;
  const forwardCommand = WORKBENCH_NAVIGATION_COMMANDS.forward;
  const backShortcutLabel = resolveWorkbenchNavigationShortcutLabel("back", isMacPlatform);
  const forwardShortcutLabel = resolveWorkbenchNavigationShortcutLabel("forward", isMacPlatform);
  const windowHistoryButtons = (
    <>
      <WindowNavigationToolbarButton
        label={intl.formatMessage(
          commandTitleMessage({ id: backCommand.id, title: backCommand.label }),
        )}
        shortcutLabel={backShortcutLabel}
        disabled={!windowCanNavigateBack}
        onClick={() => navigateWindowHistory("back")}
      >
        <BackIcon className="icon-xs" />
      </WindowNavigationToolbarButton>
      <WindowNavigationToolbarButton
        label={intl.formatMessage(
          commandTitleMessage({ id: forwardCommand.id, title: forwardCommand.label }),
        )}
        shortcutLabel={forwardShortcutLabel}
        disabled={!shellCanNavigateForward}
        onClick={() => navigateWindowHistory("forward")}
      >
        <BackIcon className="icon-xs -scale-x-100" />
      </WindowNavigationToolbarButton>
    </>
  );
  // The Windows application row carries the toggle and history together.
  const windowNavigationChrome = (
    <div className="flex items-center gap-1.5" data-testid="workbench-window-navigation-chrome">
      {sidebarCollapseControlButton}
      {windowHistoryButtons}
    </div>
  );
  // A left content pane extends the left titlebar slot to the Conversation's edge.
  const leftContentPaneExtendsTitlebar =
    sessionWorkspace?.contentSide === "left" && sidePanelOpen && !rightPanelFullView;

  // The toggle keeps its place beside the window controls; history and the collapsed sidebar's
  // New chat close the slot. A docked sidebar spreads the slot to its edge, so history ends the
  // sidebar's row, even when a left content pane extends the slot further; a collapsed sidebar
  // leaves the slot at its natural width, packing the controls together.
  const sidebarHeaderActions = (
    <>
      {applicationMenuBarEnabled ? null : (
        <>
          <HeaderAction
            actionId="workbench-sidebar-toggle"
            slotPosition="left"
            align="start"
            order={100}
          >
            {sidebarCollapseControlButton}
          </HeaderAction>
          <HeaderAction
            actionId="workbench-window-history"
            slotPosition="left"
            align="end"
            order={105}
          >
            <motion.div
              className={cn("flex items-center", sidebarLogicalCollapsed ? "gap-0" : "gap-1.5")}
              data-testid="workbench-window-navigation-chrome"
              style={{
                marginInlineEnd: sidebarLogicalCollapsed ? 0 : leftHeaderContentWidth,
              }}
            >
              {windowHistoryButtons}
            </motion.div>
          </HeaderAction>
        </>
      )}
      {sidebarLogicalCollapsed ? (
        <HeaderAction
          actionId="workbench-sidebar-new-chat"
          slotPosition="left"
          align={applicationMenuBarEnabled ? "start" : "end"}
          order={110}
        >
          <SidebarCompactNewChatButton
            label={intl.formatMessage(commandTitleMessage({ id: "newThread", title: "New chat" }))}
            onClick={() => void startNewChatInProject(newChatProjectId)}
          />
        </HeaderAction>
      ) : null}
    </>
  );

  const fullViewShortcutLabel = formatToggleFullViewShortcutLabel(commandKeymapState);
  // Split view offers moving the Chat to the content's side; the content then takes the Chat's.
  const titlebarThreadHeaderSlot: ThreadStageHeaderSlot = (() => ({
    variant: "titlebar",
    paneMove:
      sessionWorkspace?.layout === "split"
        ? {
            side: sessionWorkspace.contentSide,
            onSelect: () => moveSessionConversationToSide(sessionWorkspace.contentSide),
          }
        : null,
  }))();
  // The Chat tab carries the chat's live status while content hides the conversation.
  const sessionChatStatus = useSessionRowStatus(
    sessionWorkspace?.fullViewSurface === "content" ? activeSession : null,
  );
  const sessionChatTab: AppShellLeadingTab | null =
    sessionWorkspace?.layout === "full" && activeSession
      ? {
          id: "session-chat",
          title: presentSessionTitle(activeSession, intl),
          icon: <ChatStatusIcon status={sessionChatStatus} />,
          statusLabel: sessionChatStatus ? chatStatusLabel(sessionChatStatus, intl) : undefined,
          selected: sessionConversationFillsFullView,
          actions: (
            <ThreadStageHeaderSlotContext.Provider value={CHAT_TAB_THREAD_HEADER_SLOT}>
              <SelectedAppShellHeaderContent />
            </ThreadStageHeaderSlotContext.Provider>
          ),
          contextMenuItems:
            sessionContentTabCount > 0
              ? [
                  {
                    id: "move-chat-left",
                    label: intl.formatMessage({
                      id: "workbench.workbenchRuntime.moveToLeftPane",
                      defaultMessage: "Move to left pane",
                    }),
                    iconKey: "moveLeft",
                    onSelect: () => moveSessionConversationToSide("left"),
                  },
                  {
                    id: "move-chat-right",
                    label: intl.formatMessage({
                      id: "workbench.workbenchRuntime.moveToRightPane",
                      defaultMessage: "Move to right pane",
                    }),
                    iconKey: "moveRight",
                    onSelect: () => moveSessionConversationToSide("right"),
                  },
                ]
              : undefined,
          onSelect: presentSessionConversationInFullView,
          onDoubleClick: () => setSessionWorkspaceFullView(false),
        }
      : null;
  const panelHeaderActions = activePanelOwnerKey ? (
    <>
      <HeaderAction
        actionId="workbench-bottom-panel-toggle"
        slotPosition="right"
        align="end"
        order={200}
      >
        <ToolbarIconButton
          label={intl.formatMessage(
            commandTitleMessage({
              id: TOGGLE_BOTTOM_PANEL_COMMAND_ID,
              title: "Toggle bottom panel",
            }),
          )}
          pressed={bottomPanelOpen}
          className={CONVERSATION_HEADER_CONTROL_CLASS}
          onClick={() =>
            executeWorkbenchCommand({
              commandId: TOGGLE_BOTTOM_PANEL_COMMAND_ID,
              source: "toolbar",
            })
          }
        >
          {bottomPanelOpen ? (
            <PanelBottomVisibleIcon className="icon-sm" />
          ) : (
            <PanelBottomHiddenIcon className="icon-sm" />
          )}
        </ToolbarIconButton>
      </HeaderAction>
      {!activeOwnedSceneOwner ? (
        <HeaderAction
          actionId="workbench-workspace-tabs"
          slotPosition="right"
          align="end"
          order={300}
        >
          <WorkspaceTabsControl
            mode={sessionWorkspace?.layout ?? "chat"}
            tabs={Object.values(panelGroupTabs.right.itemsByLeafId).flat()}
            activeTabId={
              rightPanel
                ? panelGroupTabs.right.activeTabIdsByLeafId[rightPanel.layout.activeLeafId]
                : null
            }
            onFullViewChange={setSessionWorkspaceFullView}
            fullViewToggleInGroup={
              sessionWorkspace?.contentSide !== "left" || sessionWorkspace.layout !== "split"
            }
            fullViewShortcutLabel={fullViewShortcutLabel}
            onToggle={() => {
              if (sessionWorkspace?.layout === "split") {
                void hideActiveRightPanel();
                return;
              }
              if (sessionWorkspace?.layout === "full") {
                setSessionWorkspaceFullView(false);
                return;
              }
              // With no tabs to show, `New tab` opens one beside the Chat.
              if (
                !sidePanelOpen &&
                Object.values(panelGroupTabs.right.itemsByLeafId).flat().length === 0 &&
                resolveActivePanelCapabilities("right").actions.browser.available
              ) {
                void dispatchPanelAction("browser", { panelId: "right" });
                return;
              }
              if (!rightPanel) return;
              void updateActiveWorkbenchPanel("right", {
                collapsed: false,
                size: { ...rightPanel.size, fullWidth: false },
              });
            }}
            onSelect={(tabId, mode) => {
              if (!activeSession) return;
              const owner = { kind: "session", sessionId: activeSession.id } as const;
              const scene =
                workbenchWindow.owner.read().windowState.scenesByOwnerKey[
                  makeWorkbenchSceneKey(owner)
                ];
              if (!scene) return;
              void executeSceneCommand(
                owner,
                { kind: "activate_tab", tabId },
                {
                  preparedScene: {
                    ...scene,
                    panels: {
                      ...scene.panels,
                      right: {
                        ...scene.panels.right,
                        collapsed: false,
                        size: { ...scene.panels.right.size, fullWidth: mode === "full" },
                      },
                    },
                  },
                },
              );
            }}
          />
        </HeaderAction>
      ) : null}
    </>
  ) : null;

  const headerActions = (
    <>
      {sidebarHeaderActions}
      {threadSummaryHeaderAction ? (
        // Full view hides the Chat's title row; its compact summary control joins the workspace
        // controls, whichever surface fills the view.
        <HeaderAction
          actionId="local-thread-summary-panel-toggle"
          slotPosition={rightPanelFullView ? "right" : "center"}
          align="end"
          order={rightPanelFullView ? 150 : 250}
        >
          <ThreadSummaryToggleDensityContext.Provider
            value={rightPanelFullView ? "compact" : "toolbar"}
          >
            {threadSummaryHeaderAction}
          </ThreadSummaryToggleDensityContext.Provider>
        </HeaderAction>
      ) : null}
      {panelHeaderActions}
    </>
  );

  // A content strip starting at the window's leading edge clears the collapsed sidebar's controls.
  const rightPanelHeaderStartInsetWidth =
    activePanelOwnerKey &&
    !applicationMenuBarEnabled &&
    sidebarLogicalCollapsed &&
    (rightPanelFullView || sessionWorkspace?.contentSide === "left")
      ? Math.max(0, effectiveHeaderLeftWidth - WORKBENCH_NAVIGATION_RAIL_WIDTH_PX)
      : 0;
  const bottomPanelGlobalHeaderInsetWidth = activePanelOwnerKey ? 40 : 0;

  // A content pane on the right ends under the global controls; one on the left ends at the
  // Chat, carrying its own full-view toggle.
  const rightPanelHeaderAfterList = !activePanelOwnerKey ? null : sessionWorkspace?.contentSide ===
      "left" && sessionWorkspace.layout === "split" ? (
    <div className="flex h-full shrink-0 items-center ps-1.5">
      <WorkspaceFullViewToggle
        full={false}
        shortcutLabel={fullViewShortcutLabel}
        onFullViewChange={setSessionWorkspaceFullView}
      />
    </div>
  ) : (
    <div
      aria-hidden="true"
      data-testid="right-panel-tab-bar-header-spacer"
      className="pointer-events-none h-full shrink-0"
      style={{ width: `calc(${headerRightWidth}px)` }}
    />
  );

  const bottomPanelGlobalHeaderControls = activePanelOwnerKey ? (
    <div className="pointer-events-auto flex h-full shrink-0 items-center">
      <ToolbarIconButton
        label={intl.formatMessage({
          id: "workbench.workbenchRuntime.close",
          defaultMessage: "Close",
        })}
        onClick={hideActiveBottomPanel}
      >
        <CloseIcon className="icon-xs" />
      </ToolbarIconButton>
    </div>
  ) : null;

  const primaryDestination = getWorkbenchPrimaryDestination(workbenchWindow.location);
  const showFloatingSidebar =
    !activePlugin &&
    sidebarLogicalCollapsed &&
    !realSidebarMounted &&
    (peekArea !== null || floatingSidebarResizing);
  const floatingSidebarDestination = peekDestination ?? primaryDestination;
  const showInlineSidebar = !activePlugin && realSidebarMounted;

  const floatingSidebarOuterClassName =
    getCodexSidebarFloatingOuterClassName(applicationMenuBarEnabled);
  const openResourceTargetInProject = useCallback(
    async (projectId: string, target: ActionableLibraryResourceTarget, title: string) => {
      selectProject(projectId);
      if (target.kind === "page") {
        await openProjectScenePage(projectId, target.pageId, title);
        return;
      }
      const window = await readDatabaseViewWindow(projectId, {
        databaseId: target.databaseId,
        first: 1,
      });
      const opened = await presentExistingDatabaseView(projectId, window.query.view.viewId);
      if (!opened)
        toast.danger(
          getIntl().formatMessage({
            id: "workbench.workbenchRuntime.databaseViewUnavailableInProject",
            defaultMessage: "Database View is unavailable in this Project",
          }),
        );
    },
    [openProjectScenePage, presentExistingDatabaseView, selectProject],
  );
  const openContentLocation = async ({
    libraryId,
    routingContext,
    target,
    label,
  }: ContentEditLocation) => {
    if (libraryId !== currentLibraryId) return;
    try {
      if (routingContext.kind === "library") {
        await presentLibraryTarget(target, { titleSnapshot: label });
        return;
      }
      const { projectId } = routingContext;
      if (!projects.some((project) => project.id === projectId)) {
        toast.danger(
          getIntl().formatMessage({
            id: "workbench.workbenchRuntime.projectUnavailable",
            defaultMessage: "This Project is no longer available.",
          }),
        );
        return;
      }
      selectProject(projectId);
      if (target.kind === "page") await openProjectScenePage(projectId, target.pageId, label);
      else if (target.kind === "canvas")
        await openProjectSceneCanvas(projectId, target.canvasId, label);
      else if (target.kind === "view") {
        if (!(await presentExistingDatabaseView(projectId, target.viewId)))
          toast.danger(
            getIntl().formatMessage({
              id: "workbench.workbenchRuntime.viewUnavailable",
              defaultMessage: "This View is no longer available.",
            }),
          );
      } else await openResourceTargetInProject(projectId, target, label);
    } catch (error) {
      toast.danger(
        error instanceof Error
          ? error.message
          : getIntl().formatMessage({
              id: "workbench.workbenchRuntime.openContentFailed",
              defaultMessage: "The content could not be opened.",
            }),
      );
    }
  };
  useContentHistoryNotices(openContentLocation);
  const handOffCancelledPendingWorktree = useCallback(
    async (
      entry: CodexPendingWorktreeEntry,
      { isSourceCurrent }: { isSourceCurrent: () => boolean },
    ) => {
      const targetProjectId = resolveCancelledPendingWorktreeProjectId(
        entry,
        new Set(projects.map((project) => project.id)),
      );
      await ensureDefaultDraftSessionForProject(targetProjectId, {
        isSourceCurrent,
        onSelected: (session) => {
          setSettingsPath(null);
          setAutomationsPath(null);
          composerDraftIntents.set(
            { kind: "session", sessionId: session.id },
            buildCancelledPendingWorktreeComposerIntent(entry, Date.now()),
          );
        },
      });
    },
    [ensureDefaultDraftSessionForProject, projects, setAutomationsPath, setSettingsPath],
  );
  const {
    automationsRouteShell,
    insightsRouteShell,
    settledRouteShell,
    pendingWorktreeRouteShell,
    settingsRouteShell,
  } = useWorkbenchRouteSurfaces({
    settings: {
      path: settingsPath,
      props: {
        onPathChange: setSettingsPath,
        onBackToApp: closeSettings,
        onAddProject: () => openProjectCreateDialog(),
        onOpenThread: openSettingsThreadSessionById,
        onOpenCustomize: openCustomize,
        onOpenAutomations: openAutomations,
        onStartChat: (prompt: string) =>
          void startNewChatWithPrompt({ projectId: activeProjectId, prompt }),
        projects,
        activeProjectId: activeProject?.id ?? activeProjectId,
        initialLocalEnvironmentProjectId: localEnvironmentSettingsInitial?.projectId ?? null,
        initialLocalEnvironmentConfigPath: localEnvironmentSettingsInitial?.configPath ?? null,
        threadQueueFollowUpsEnabled,
        onThreadQueueFollowUpsEnabledChange: handleThreadQueueFollowUpsEnabledChange,
        composerEnterBehavior,
        onComposerEnterBehaviorChange: handleComposerEnterBehaviorChange,
        worktreeStartMode,
        onWorktreeStartModeChange: handleWorktreeStartModeChange,
        worktreeAutoBranchPrefix,
        onWorktreeAutoBranchPrefixChange: handleWorktreeAutoBranchPrefixChange,
        taskShorthandPagePromotionEnabled,
        onTaskShorthandPagePromotionEnabledChange: handleTaskShorthandPagePromotionEnabledChange,
      },
    },
    automations: {
      path: automationRunPresented ? null : automationsPath,
      props: {
        tasks: automations,
        projects,
        chats: automationChatOptions,
        onNavigate: navigateAutomations,
        onOpenHeartbeatChat: openAutomationChat,
        onReplyAboutTask: replyAboutAutomationInPlace,
        onOpenLocalEnvironmentsSettings: openLocalEnvironmentsSettings,
      },
    },
    insights: { path: insightsPath },
    settled: {
      path: settledPath,
      props: {
        scope: homeScope,
        projects,
        resolveScene: sessionCatalog.resolveScene,
        onOpenSession: (session) => {
          closePendingWorktreeRoute();
          selectSession(session);
        },
        onReopenSession: toggleSessionSettled,
        onOpenSessionContextMenu: openSessionContextMenu,
      },
    },
    pendingWorktree: {
      clientThreadId: pendingWorktreeClientThreadId,
      props: {
        expectedHostId:
          workbenchWindow.location.kind === "pending-worktree"
            ? workbenchWindow.location.expectedHostId
            : undefined,
        externalHeader: true,
        onClose: closePendingWorktreeRoute,
        onOpenThread: async (threadId, { isSourceCurrent }) => {
          if (!pendingWorktreeClientThreadId) return false;
          return await openResolvedPendingThreadSession(
            pendingWorktreeClientThreadId,
            threadId,
            workbenchWindow.location.kind === "pending-worktree"
              ? workbenchWindow.location.expectedHostId
              : undefined,
            isSourceCurrent,
          );
        },
        onOpenPendingWorktree: setPendingWorktreeClientThreadId,
        onCancelToSource: handOffCancelledPendingWorktree,
        onEditEnvironment: (entry) => {
          void openLocalEnvironmentsSettings({
            projectId:
              entry.launchMode === "start-conversation"
                ? (entry.startConversationParamsInput.projectAssignment?.projectId ?? null)
                : entry.launchMode === "fork-conversation"
                  ? (entry.projectAssignment?.projectId ?? null)
                  : null,
            configPath: entry.localEnvironmentConfigPath ?? null,
            reopenPendingWorktreeClientThreadId: pendingWorktreeClientThreadId,
          });
        },
      },
    },
  });
  // Automations, Insights and Settled are page routes over the Scene; they own the
  // title row.
  const pluginAppRouteShell =
    workbenchWindow.location.kind === "plugin_app" ? (
      <WorkbenchSessionScopePath
        thread={APP_SHELL_ROUTE_THREAD_SCOPE_DESCRIPTOR}
        route={{ routeKey: "/plugin-app", kind: "plugin-app" }}
        selected
      >
        <PluginAppBreadcrumb binding={workbenchWindow.location.binding} />
        <PluginAppView binding={workbenchWindow.location.binding} onOpenPlugins={openCustomize} />
      </WorkbenchSessionScopePath>
    ) : null;
  const destinationRouteShell =
    pluginAppRouteShell ?? automationsRouteShell ?? insightsRouteShell ?? settledRouteShell;
  // A full-width Scene panel covers the title row only while its Scene is showing,
  // never under a route such as Automations opened over it.
  const appShellHeaderCoveredByScene = rightPanelFullView && destinationRouteShell == null;
  const appShellHeaderCenterVisible =
    settingsRouteShell == null &&
    (activePanelOwnerKey != null ||
      destinationRouteShell != null ||
      pendingWorktreeRouteShell != null);
  const workspaceHeaderVisible =
    appShellHeaderCenterVisible || (!settingsPath && contentIssueCount > 0);
  // The titlebar's hairline belongs to the content dock. It closes the row while a Scene's
  // content tabs share the titlebar: a Project, Inbox or Library stack, or a chat's content pane
  // in split or full view. A new chat's home and routes without content panels keep an open row.
  const contentDockRuleVisible =
    appShellHeaderCenterVisible &&
    destinationRouteShell == null &&
    pendingWorktreeRouteShell == null &&
    (workbenchWindow.location.kind === "project" ||
      workbenchWindow.location.kind === "library" ||
      workbenchWindow.location.kind === "inbox" ||
      workbenchWindow.location.kind === "customize" ||
      (workbenchWindow.location.kind === "session" &&
        (sidePanelOpen || rightPanelFullView) &&
        hasSessionConversation(activeSession)));
  const workspaceInsets = resolveWorkbenchWorkspaceInsets(
    applicationMenuBarEnabled,
    workspaceHeaderVisible,
  );
  // Settings keeps the history controls where the docked sidebar's row ends; Back leaves it.
  const settingsHeaderActions = applicationMenuBarEnabled ? null : (
    <HeaderAction actionId="workbench-window-history" slotPosition="left" align="end" order={105}>
      <div className="flex items-center gap-1.5" data-testid="workbench-window-navigation-chrome">
        {windowHistoryButtons}
      </div>
    </HeaderAction>
  );
  const appShellHeaderActions = settingsPath
    ? settingsHeaderActions
    : pendingWorktreeRouteShell
      ? null
      : destinationRouteShell || librarySceneOwner
        ? sidebarHeaderActions
        : headerActions;

  const openThreadApp = async (
    binding: Extract<PluginAppBinding, { kind: "thread" }>,
    leafId?: string,
  ) => {
    const existingChat =
      sceneLocation.kind === "session" && sceneLocation.sessionId === binding.sessionId;
    await presentPanelApp(
      { kind: "session", sessionId: binding.sessionId },
      binding,
      { panelId: "right", leafId },
      existingChat ? "background" : "select-owner",
    );
    if (existingChat) moveSessionConversationToSide("left");
  };
  const showingScene = !destinationRouteShell && !settingsPath && !pendingWorktreeRouteShell;
  const modScene = showingScene ? activeOwnedScenePresentation?.scene : undefined;
  const modSourcePanel =
    showingScene && sidePanelOpen ? "right" : showingScene && bottomPanelOpen ? "bottom" : null;
  const ownedModTabId =
    modScene && modSourcePanel
      ? getWorkbenchPanelActiveLeaf(modScene.panels[modSourcePanel].layout).activeTabId
      : null;
  const sessionModTab =
    modSourcePanel === "right"
      ? rightActiveRenderableTab
      : modSourcePanel === "bottom"
        ? activeSessionPanelModel?.bottomRenderableTabs.find(
            ({ id }) => id === activeSessionPanelModel.bottomActiveTabId,
          )
        : null;
  const modSource = modScene
    ? ownedModTabId
      ? resolveWorkbenchSceneSurface(modScene, ownedModTabId)
      : modScene.primary
    : sessionModTab && "kind" in sessionModTab
      ? sessionModTab
      : null;
  const modPageId = modSource?.kind === "page_stage" ? modSource.config.pageId : undefined;
  const modFile =
    modSource?.kind === "files" && modSource.config.path
      ? { path: modSource.config.path, hostId: modSource.config.hostId }
      : modSource?.kind === "plugin_app" && modSource.config.kind === "file"
        ? modSource.config.file
        : undefined;
  const modSessionId =
    showingScene && sceneLocation.kind === "session"
      ? sceneLocation.sessionId
      : showingScene && sceneLocation.kind === "project"
        ? projectAgentDockSession?.id
        : undefined;
  const modSceneOwner: WorkbenchSceneOwner | null =
    modScene?.owner ??
    (sceneLocation.kind === "session"
      ? { kind: "session", sessionId: sceneLocation.sessionId }
      : null);
  const openCommandModView = async (binding: PluginAppBinding) => {
    if (binding.kind === "global") {
      workbenchWindow.openRoute({
        kind: "plugin_app",
        binding,
        title: binding.presentation?.entryTitle ?? "App",
      });
      return;
    }
    if (binding.kind === "thread") {
      await openThreadApp(binding);
      return;
    }
    if (!modSceneOwner || !modSource) return;
    await presentPanelApp(modSceneOwner, binding, {
      panelId: modSourcePanel ?? "right",
      placement: {
        kind: binding.kind === "page" ? "adjacent-right" : "same-group",
        sourceSurfaceId: modSource.id,
      },
    });
  };

  const commandPalette = (
    <WorkbenchCommandPaletteHost
      open={commandPaletteOpen}
      projectTasks={!!taskProject}
      canOpenProjectView={
        !!activeProject?.defaultDatabaseViewId &&
        ((workbenchWindow.location.kind === "project" && !!activeProjectScene) ||
          (workbenchWindow.location.kind === "session" && !!activeSession?.projectId))
      }
      openRequest={commandPaletteOpenRequest}
      projects={projects}
      activeProjectId={activeProject?.id ?? activeProjectId}
      customizeContext={customizeSearchContext}
      newChatProjectId={newChatProjectId}
      homeScopeNarrowed={homeScopeNarrowed}
      canReturnToHomeScope={workbenchWindow.lastHomeScope !== null}
      chooseHomeScope={chooseHomeScope}
      toggleHomeScope={toggleHomeScope}
      openProjectFolder={() =>
        openCommandPaletteFolder({
          createProject: createProjectInHome,
          startChat: async (projectId) => {
            closePendingWorktreeRoute();
            setAutomationsPath(null);
            setSettingsPath(null);
            await sessionCommands.startNewChatInProject(projectId);
          },
        })
      }
      activeSession={activeSession}
      modContext={{
        projectId:
          sceneLocation.kind === "project"
            ? sceneLocation.projectId
            : sceneLocation.kind === "session"
              ? (activeSession?.projectId ?? null)
              : null,
        pageId: modPageId,
        sessionId: modSessionId,
        file: modFile,
      }}
      openModView={openCommandModView}
      recentPageSessions={recentPageSessions}
      canNavigateBack={windowCanNavigateBack}
      canNavigateForward={shellCanNavigateForward}
      canOpenSessionInNewWindow={Boolean(onOpenProjectSessionInNewWindow)}
      commandKeymapState={commandKeymapState}
      sessionCommands={{
        ...sessionCommands,
        openProjectSessionById: async (sessionId, reveal) => {
          const focus = beginWorkbenchFocus();
          await sessionCommands.openProjectSessionById(sessionId, reveal);
          const location = workbenchWindow.owner.read().windowState.location;
          if (location.kind === "session" && location.sessionId === sessionId)
            workbenchWindow.landOnScene("composer", focus);
        },
      }}
      panelCommands={panelCommands}
      panelOpeners={panelOpeners}
      openLibraryPage={(pageId, titleSnapshot, reveal) => {
        void presentLibraryTarget({ kind: "page", pageId }, { titleSnapshot, reveal });
      }}
      sidebarCommands={sidebarController}
      setOpen={setCommandPaletteOpen}
      executeNavigation={navigateWindowHistory}
      executeWorkbenchCommand={executeWorkbenchCommand}
      toggleSidebar={toggleSidebarCollapsed}
      openInbox={captureInbox}
      openAgentsTab={agentsTabScene ? showAgentsTab : null}
      newPage={newPageOwner ? () => void openNewPage(newPageOwner, { panelId: "right" }) : null}
      openAutomations={openAutomations}
      openLibraryFiles={() => {
        const projectId = activeProject?.id ?? activeProjectId;
        openModal(appHandle, LibraryFilesDialog, {
          routingContext: projectId ? projectContentRoute(projectId) : libraryContentRoute,
        });
      }}
      openProcessManager={() => setProcessManagerOpen(true)}
      openSettings={openSettings}
      openSettingsSection={openSettingsAt}
      openKeyboardShortcuts={openKeyboardShortcutHelp}
      onOpenSessionInNewWindow={onOpenProjectSessionInNewWindow}
    />
  );

  const activeSessionProject = activeRenderSession?.projectId
    ? (projects.find((project) => project.id === activeRenderSession.projectId) ?? activeProject)
    : null;
  const renderOwnedSceneAgentsSurface = (
    owner: WorkbenchSceneOwner,
    surface: Extract<WorkbenchSurfaceDescriptor, { kind: "agents" }>,
    active: boolean,
  ) => (
    <WorkbenchAgentsSurface
      scope={surface.config}
      active={active && sidePanelOpen}
      onScopeChange={(config) => updateSceneSurfacePresentation(owner, surface.id, { config })}
      onOpenChat={({ sessionId }) =>
        openAgentsChat(sessionId, owner.kind === "project" ? owner.projectId : null)
      }
      onOpenThread={openAttachedThreadSession}
    />
  );
  const renderOwnedSceneFileSurface = (
    surface: Extract<WorkbenchSurfaceDescriptor, { kind: "files" }>,
    context: { readonly active: boolean; readonly panelId: PanelId },
  ) => {
    if (!activeOwnedScene || !activeOwnedSceneOwner || !activeOwnedSceneKey) return null;
    const owner = activeOwnedSceneOwner;
    const sceneKey = activeOwnedSceneKey;
    const preview = listWorkbenchScenePreviewEntries(activeOwnedScene, previewSurfacesByPanel).some(
      (entry) => entry.surface.id === surface.id,
    );
    const tab = {
      id: surface.id,
      sessionId: sceneKey,
      projectId: surface.config.projectId,
      panelId: context.panelId,
      kind: "files" as const,
      title: surface.titleSnapshot,
      order: 0,
      config: surface.config,
      browserTabId: null,
      stateKey: surface.stateKey,
      state: surface.state,
      createdAt: activeOwnedScene.touchedAt,
      updatedAt: activeOwnedScene.touchedAt,
      ...(preview ? { preview: true as const } : {}),
    } as WorkspaceFilesTab;
    return (
      <WorkspaceFilesPanel
        key={`${sceneKey}:${surface.id}:${surface.stateKey}`}
        tab={tab}
        presentationOwnerId={sceneKey}
        project={projects.find((project) => project.id === surface.config.projectId) ?? null}
        onOpenFileTab={openWorkspaceFileTab}
        onOpenPluginFile={
          owner.kind === "project" && !isRemoteSpace()
            ? (binding, title) => openPluginFile(owner, context.panelId, surface.id, binding, title)
            : undefined
        }
        onSearchInFiles={() => openCommandPalette({ mode: "text" })}
        onUpdateTabState={(state) => {
          const scene = workbenchWindow.owner.read().windowState.scenesByOwnerKey[sceneKey];
          const entry = scene
            ? listWorkbenchScenePreviewEntries(
                scene,
                workbenchWindow.owner.read().ephemeralPanels.previewSurfacesByPanel,
              ).find((entry) => entry.surface.id === surface.id)
            : undefined;
          if (!entry) {
            updateSceneSurfacePresentation(owner, surface.id, { state });
            return;
          }
          const slotKey = makeWorkbenchScenePreviewSlotKey(owner, entry.panelId, entry.leafId);
          const next = {
            ...workbenchWindow.owner.read().ephemeralPanels.previewSurfacesByPanel,
            [slotKey]: { ...entry.surface, state },
          };
          panelController.updatePreviewSurfacesByPanel(next);
        }}
      />
    );
  };
  const renderOwnedScenePageFileSurface = (
    surface: Extract<WorkbenchSurfaceDescriptor, { kind: "page_file" }>,
    context: { readonly active: boolean; readonly panelId: PanelId },
  ) => {
    if (!activeOwnedScene || !activeOwnedSceneOwner) return null;
    const owner = activeOwnedSceneOwner;
    const leaf = findWorkbenchPanelLeafForTab(
      activeOwnedScenePresentation?.scene.panels[context.panelId].layout ??
        activeOwnedScene.panels[context.panelId].layout,
      surface.id,
    );
    return (
      <WorkbenchPageFileSurface
        surface={surface}
        isActive={context.active}
        onClose={() => void executeSceneCommand(owner, { kind: "close_tab", tabId: surface.id })}
        onPinPreview={() => {
          if (leaf)
            sceneNavigator.pinPreview({
              owner,
              panelId: context.panelId,
              leafId: leaf.id,
              surfaceId: surface.id,
            });
        }}
        onUpdateConfig={(patch) =>
          updateWorkbenchPageFileConfig(workbenchWindow.owner, owner, surface.id, patch)
        }
        onOpenPage={({ pageId, title }) => {
          void sceneNavigator.presentPanelSurface({
            owner,
            request: {
              kind: "page_stage",
              titleSnapshot: title,
              config: { pageId, titleSnapshot: title },
            },
            target: {
              panelId: context.panelId,
              placement: { kind: "same-group", sourceSurfaceId: surface.id },
            },
            mode: "durable",
            navigation: "background",
          });
        }}
      />
    );
  };
  const renderProjectSceneSurface = (
    surface: WorkbenchSurfaceDescriptor,
    context: { readonly active: boolean; readonly panelId: PanelId },
  ) => {
    if (!activeProjectScene || !activeProject || !projectSceneKey) return null;
    const activeProjectId = activeProject.id;
    /** The Project's Agent Dock chat is the beside chat whose draft Project tabs can add to. */
    const projectDockComposerKey = (
      dock: NonNullable<typeof activeProjectScene.agentDock>,
      sessionId: string,
    ): ComposerChatKey =>
      dock.binding.kind === "new"
        ? { kind: "project-draft", projectId: activeProjectId, draftId: dock.newDraftId }
        : { kind: "session", sessionId };
    const previewEntry =
      listWorkbenchScenePreviewEntries(activeProjectScene, previewSurfacesByPanel).find(
        (entry) => entry.surface.id === surface.id,
      ) ?? null;
    const leafId =
      findWorkbenchPanelLeafForTab(activeProjectScene.panels[context.panelId].layout, surface.id)
        ?.id ?? activeProjectScene.panels[context.panelId].layout.activeLeafId;
    const common = {
      id: surface.id,
      sessionId: projectSceneKey,
      projectId: activeProject.id,
      panelId: context.panelId,
      title: surface.titleSnapshot,
      order: 0,
      stateKey: surface.stateKey,
      state: surface.state,
      createdAt: activeProjectScene.touchedAt,
      updatedAt: activeProjectScene.touchedAt,
      browserTabId: null,
      ...(previewEntry ? { preview: true as const } : {}),
    };
    // Every Page in this Scene opens a Database the same way: the Project's own Database opens
    // as its Board, like the Board button; any other Database opens in the source group.
    const openDatabaseInSourceGroup = (databaseId: DatabaseId) => {
      const placement = { kind: "same-group", sourceSurfaceId: surface.id } as const;
      if (databaseId === activeProject.databaseId) {
        void presentProjectSceneSurface(
          activeProject.id,
          {
            kind: "db_view",
            config: {
              routingContext: { kind: "project", projectId: activeProject.id },
              target: { kind: "project-default" },
            },
          },
          { panelId: context.panelId, placement },
        );
        return;
      }
      void presentLibraryTarget(
        { kind: "database", databaseId },
        { owner: activeProjectScene.owner, targetPanelId: context.panelId, placement },
      );
    };
    const closeSurface = () => {
      void executeSceneCommand(activeProjectScene.owner, {
        kind: "close_tab",
        tabId: surface.id,
      });
    };

    if (isCustomizeItemSurface(surface))
      return renderCustomizeItem(activeProjectScene.owner, surface);
    if (surface.kind === "github_thread") {
      const dock = activeProjectScene.agentDock;
      return (
        <WorkbenchGitHubThreadSurface
          sceneOwner={activeProjectScene.owner}
          surfaceId={surface.id}
          config={surface.config}
          state={surface.state}
          {...(dock && projectAgentDockSession
            ? {
                onAddToChatComposer: (promptInput: CodexPromptInput) =>
                  sessionCommands.addToChatComposer({
                    composer: projectDockComposerKey(dock, projectAgentDockSession.id),
                    promptInput,
                  }),
              }
            : {})}
        />
      );
    }
    if (surface.kind === "agents")
      return renderOwnedSceneAgentsSurface(activeProjectScene.owner, surface, context.active);
    if (surface.kind === "page_file") return renderOwnedScenePageFileSurface(surface, context);
    if (surface.kind === "inbox") {
      const projectId = inboxScopeProjectId(surface.config.scope);
      if (!projectId) return null;
      const homeProject = projects.find((project) => project.id === projectId);
      return (
        <NodexReferenceSourceProvider source={{ surface: "inbox", surfaceId: surface.id }}>
          <InboxRoute
            windowSessionId={windowSessionId}
            scope={surface.config.scope}
            projectTasks={taskProject?.id === projectId}
            visible={context.active}
            projects={projects}
            onOpenSession={sessionCommands.openProjectSessionById}
            onOpenAgents={showAgentsTab}
            onOpenInstructions={openInstructions}
            onOpenAutomation={
              isRemoteSpace()
                ? undefined
                : (automationId) => navigateAutomations(buildAutomationsPath({ automationId }))
            }
            onOpenPage={(pageId) => {
              const peek = inboxPagePeek(surface.id);
              void openProjectScenePage(projectId, pageId, "Page", {
                placement: peek.placement,
                openMode: peek.mode,
              });
            }}
            onOpenDatabase={(databaseId) => {
              // The Board button opens this Project's default View beside its Home.
              if (databaseId === homeProject?.databaseId) {
                void presentProjectSceneSurface(
                  projectId,
                  {
                    kind: "db_view",
                    config: {
                      routingContext: { kind: "project", projectId },
                      target: { kind: "project-default" },
                    },
                  },
                  { panelId: context.panelId },
                );
                return;
              }
              void openResourceTarget({
                kind: "database",
                databaseId: parseDatabaseId(databaseId),
              });
            }}
            onOpenSettings={() => openSettingsAt("inbox-settings")}
            onOpenGitHubSettings={() => openSettingsAt("github")}
          />
        </NodexReferenceSourceProvider>
      );
    }

    if (
      (surface.kind === "db_view" || surface.kind === "canvas_stage") &&
      surface.config.routingContext.kind === "library"
    ) {
      return (
        <WorkbenchLibraryResourceSurface
          surface={surface}
          owner={workbenchWindow.owner}
          sceneOwner={activeProjectScene.owner}
          windowSessionId={windowSessionId}
          active={context.active}
          presentedPageIds={projectScenePresentedPageIds}
          onClose={closeSurface}
          onTitleChange={(titleSnapshot) => {
            updateSceneSurfacePresentation(activeProjectScene.owner, surface.id, {
              titleSnapshot,
            });
          }}
          onOpenTarget={(target, options) => {
            if (target.kind === "database" && !options?.placement) {
              openDatabaseInSourceGroup(target.databaseId);
              return;
            }
            void presentLibraryTarget(target, {
              ...options,
              owner: activeProjectScene.owner,
              targetPanelId: context.panelId,
              placement: options?.placement ?? { kind: "same-group", sourceSurfaceId: surface.id },
            });
          }}
        />
      );
    }

    if (surface.kind === "db_view") {
      if (surface.config.routingContext.kind !== "project") return null;
      const routingContext = surface.config.routingContext;
      if (surface.config.target.kind === "database-default")
        return (
          <WorkbenchDatabaseViewSurface
            isActivePanelTab={context.active}
            workbenchPresentation={{
              owner: workbenchWindow.owner,
              sceneOwner: activeProjectScene.owner,
              surface,
            }}
            routingContext={routingContext}
            target={surface.config.target}
            presentedPageIds={projectScenePresentedPageIds}
            onOpenPage={(pageId, titleSnapshot, openMode) => {
              void openProjectScenePage(routingContext.projectId, pageId, titleSnapshot, {
                openMode,
                placement: { kind: "same-group", sourceSurfaceId: surface.id },
              });
            }}
          />
        );
      const databaseViewId =
        surface.config.target.kind === "project-default"
          ? projects.find((project) => project.id === routingContext.projectId)
              ?.defaultDatabaseViewId
          : surface.config.target.kind === "database-view"
            ? surface.config.target.databaseViewId
            : null;
      if (!databaseViewId) {
        return (
          <div className="flex h-full items-center justify-center text-sm text-token-text-secondary">
            {intl.formatMessage({
              id: "workbench.workbenchRuntime.databaseViewUnavailable",
              defaultMessage: "Database View is unavailable",
            })}
          </div>
        );
      }
      const tab: WorkbenchTabProjection = {
        ...common,
        kind: "db_view",
        config: {
          routingContext,
          target: { kind: "database-view", databaseViewId },
        },
      };
      return (
        <DbViewSessionTab
          isActivePanelTab={context.active}
          workbenchPresentation={{
            owner: workbenchWindow.owner,
            sceneOwner: activeProjectScene.owner,
            surface,
          }}
          sessionId={`${windowSessionId}:${projectSceneKey}:${surface.id}`}
          tab={tab}
          projects={projects}
          activeSearchQuery={activeSearchQuery}
          searchByProject={searchByProject}
          presentedPageIds={projectScenePresentedPageIds}
          taskSearchOpenTick={taskSearchOpenTick}
          setSearchQuery={setSearchQuery}
          onOpenPageTab={openProjectScenePage}
          onOpenPageInNewChat={sessionCommands.openPageInNewChat}
          onOpenRelatedChat={sessionCommands.openLinkedChat}
          onSendPageToChat={sessionCommands.sendPageToChat}
          onOpenCanvasStage={openProjectSceneCanvas}
          onSelectDatabaseView={(nextViewId, title) => {
            if (!projectSceneOwner) return;
            updateSceneSurfacePresentation(projectSceneOwner, surface.id, {
              titleSnapshot: title,
              config: {
                ...surface.config,
                target: { kind: "database-view", databaseViewId: nextViewId },
              },
            });
          }}
          targetLeafId={leafId}
          pageStageCloseRef={pageStageCloseRef}
        />
      );
    }

    if (surface.kind === "canvas_stage") {
      if (surface.config.routingContext.kind !== "project") return null;
      const projectId = surface.config.routingContext.projectId;
      return (
        <WorkbenchCanvasStagePanel
          surface={surface}
          windowSessionId={windowSessionId}
          presentationOwnerId={projectSceneKey}
          isActivePanelTab={context.active}
          onClose={closeSurface}
          onTitleChange={(title) => {
            if (!projectSceneOwner) return;
            updateSceneSurfacePresentation(projectSceneOwner, surface.id, {
              titleSnapshot: title,
            });
          }}
          onOpenPage={({ pageId, titleSnapshot }) => {
            void openProjectScenePage(projectId, pageId, titleSnapshot, {
              openMode: "durable",
              placement: { kind: "same-group", sourceSurfaceId: surface.id },
            });
          }}
        />
      );
    }

    if (surface.kind === "page_stage") {
      const sceneOwner = activeProjectScene.owner;
      const dock = activeProjectScene.agentDock;
      const dockSession = projectAgentDockSession;
      const dockTarget =
        dockSession &&
        resolveSessionPageSendTarget(
          dockSession,
          activeProject.id,
          dockSession.thread ? projectSessionThreadLinkToSummary(dockSession.thread) : null,
        );
      return (
        <WorkbenchPageSurface
          config={surface.config}
          surfaceId={surface.id}
          sceneOwner={sceneOwner}
          sceneProjectId={activeProject.id}
          projects={projects}
          preview={previewEntry !== null}
          isActivePanelTab={context.active}
          closeRef={pageStageCloseRef}
          persistRef={pageStagePersistRef}
          sessionSnapshotRef={pageStageSessionSnapshotRef}
          onLeavePage={onLeavePageStage}
          onClose={closeSurface}
          onOpenPageInNewWindow={onOpenPageInNewWindow}
          onOpenPageFile={openPageFileTab}
          onOpenPageApp={
            isRemoteSpace()
              ? undefined
              : (binding) => handleOpenPageApp(sceneOwner, context.panelId, surface.id, binding)
          }
          onOpenPage={(pageId, titleSnapshot, placement, blockId) => {
            void presentLibraryTarget(
              { kind: "page", pageId },
              {
                owner: sceneOwner,
                targetPanelId: context.panelId,
                titleSnapshot,
                placement,
                blockId,
              },
            );
          }}
          onOpenCanvas={(canvasId, titleSnapshot) => {
            void presentLibraryTarget(
              { kind: "canvas", canvasId },
              {
                owner: sceneOwner,
                targetPanelId: context.panelId,
                titleSnapshot,
                placement: { kind: "same-group", sourceSurfaceId: surface.id },
              },
            );
          }}
          onOpenDatabase={openDatabaseInSourceGroup}
          onOpenTerminalPanel={() => {
            void openProjectSceneManualSurface(activeProject.id, "terminal", {
              panelId: "bottom",
              targetLeafId: activeProjectScene.panels.bottom.layout.activeLeafId,
            });
          }}
          onOpenCodexThread={async (threadId) => {
            await openAttachedThreadSessionById(threadId);
          }}
          onOpenPageInNewChat={sessionCommands.openPageInNewChat}
          pageChats={pageChatCommands}
          chatCommands={{
            onEnsureDefaultDraftSessionForProject: ensureDefaultDraftSessionForProject,
            onRefreshSessions: refreshProjectSessions,
            onResolveChatSessionForThread: sessionCommands.resolveChatSessionForThread,
            onHandOffPageToChat: sessionCommands.handOffPageToChat,
          }}
          besideChat={
            dock && dockSession
              ? {
                  sessionId: dockSession.id,
                  projectId: activeProject.id,
                  sessionThread: dockTarget?.kind === "thread" ? dockTarget.thread : null,
                  canStartThreadInSession:
                    dock.binding.kind === "session" && dockTarget?.kind === "launch",
                  sessionTitle: dockSession.displayTitle,
                  composerKey: projectDockComposerKey(dock, dockSession.id),
                }
              : null
          }
          onOpenHistory={setPageStageHistoryModal}
        />
      );
    }

    if (surface.kind === "plugin_app")
      return context.active ? (
        <PluginAppView binding={surface.config} onOpenPlugins={openCustomize} />
      ) : null;
    if (surface.kind === "files") return renderOwnedSceneFileSurface(surface, context);

    if (surface.kind === "browser") {
      const tab: WorkbenchTabProjection = {
        ...common,
        kind: "browser",
        browserTabId: surface.config.browserTabId,
        config: {
          projectId: activeProject.id,
          ...surface.config,
        },
      };
      return (
        <WorkbenchBrowserSidebarPanel
          owner={{ kind: "project", projectId: activeProject.id }}
          surfaceId={surface.id}
          panelId={context.panelId}
          tab={tab}
          surfaceContext={{
            browserConversationId: makeWorkbenchBrowserConversationId({
              kind: "project",
              projectId: activeProject.id,
            }),
            codexSessionId:
              projectAgentDockSession?.thread?.threadId ?? projectAgentDockSession?.id ?? null,
            annotationSessionId:
              activeProjectScene.agentDock?.binding.kind === "new"
                ? null
                : (projectAgentDockSession?.id ?? null),
            annotationProjectDraft:
              activeProjectScene.agentDock?.binding.kind === "new"
                ? { projectId: activeProject.id, draftId: activeProjectScene.agentDock.newDraftId }
                : null,
          }}
          browserViewScopeId={windowSessionId}
          onRefreshSessions={refreshProjectSessions}
          onOpenBrowserSettings={openBrowserSettings}
          activeForContentSearch={context.active}
          isVisible={context.active}
        />
      );
    }

    if (surface.kind === "terminal") {
      const contextProjectId =
        surface.config.context?.kind === "project"
          ? surface.config.context.projectId
          : activeProject.id;
      const terminalProject =
        projects.find((item) => item.id === contextProjectId) ?? activeProject;
      const cwd = projectWorkspaceRootOrNull(terminalProject);
      if (!cwd) {
        return (
          <div className="flex h-full items-center justify-center text-sm text-token-text-secondary">
            {intl.formatMessage({
              id: "workbench.workbenchRuntime.terminalWorkspaceUnavailable",
              defaultMessage: "Terminal workspace is unavailable",
            })}
          </div>
        );
      }
      return (
        <TerminalPanel
          terminalId={surface.config.terminalSessionId}
          cwd={cwd}
          conversationId={null}
          projectSessionId={null}
          onNewTerminalTab={() => {
            void openProjectSceneManualSurface(activeProject.id, "terminal", {
              panelId: context.panelId,
              targetLeafId: leafId,
            });
          }}
        />
      );
    }

    return null;
  };
  const renderLibrarySceneSurface = (
    surface: WorkbenchSurfaceDescriptor,
    context: { readonly active: boolean; readonly panelId: PanelId },
  ) => {
    if (!activeLibraryScene || !librarySceneOwner) {
      return null;
    }
    const removeSurface = () => {
      void executeSceneCommand(librarySceneOwner, { kind: "close_tab", tabId: surface.id });
    };
    const publishTitle = (title: string) => {
      if (surface.titleSnapshot === title) return;
      updateSceneSurfacePresentation(librarySceneOwner, surface.id, { titleSnapshot: title });
    };
    // Content opened from this Scene stays in it, in the source surface's tab group; an Inbox
    // opens a message's Page beside itself instead.
    const openInSourceGroup = (
      target: LibraryRouteTarget,
      titleSnapshot?: string,
      placement?: PresentWorkbenchPanelSurfaceInput["target"]["placement"],
    ) => {
      void presentLibraryTarget(target, {
        owner: librarySceneOwner,
        titleSnapshot,
        targetPanelId: context.panelId,
        placement: placement ?? { kind: "same-group", sourceSurfaceId: surface.id },
      });
    };

    if (isCustomizeItemSurface(surface)) return renderCustomizeItem(librarySceneOwner, surface);
    if (surface.kind === "page_file") return renderOwnedScenePageFileSurface(surface, context);
    if (surface.kind === "files") return renderOwnedSceneFileSurface(surface, context);
    if (surface.kind === "github_thread")
      return (
        <WorkbenchGitHubThreadSurface
          sceneOwner={librarySceneOwner}
          surfaceId={surface.id}
          config={surface.config}
          state={surface.state}
        />
      );
    if (surface.kind === "agents")
      return renderOwnedSceneAgentsSurface(librarySceneOwner, surface, context.active);

    if (surface.kind === "inbox") {
      return (
        <NodexReferenceSourceProvider source={{ surface: "inbox", surfaceId: surface.id }}>
          <InboxRoute
            windowSessionId={windowSessionId}
            scope={surface.config.scope}
            visible={context.active}
            projects={projects}
            onOpenSession={sessionCommands.openProjectSessionById}
            onOpenAgents={showAgentsTab}
            onOpenInstructions={openInstructions}
            onOpenProject={openProjectInbox}
            onOpenAutomation={
              isRemoteSpace()
                ? undefined
                : (automationId) => navigateAutomations(buildAutomationsPath({ automationId }))
            }
            onOpenPage={(pageId) =>
              void presentLibraryTarget(
                { kind: "page", pageId },
                {
                  owner: librarySceneOwner,
                  targetPanelId: context.panelId,
                  ...inboxPagePeek(surface.id),
                },
              )
            }
            onOpenDatabase={(databaseId) =>
              openInSourceGroup({ kind: "database", databaseId: parseDatabaseId(databaseId) })
            }
            onOpenSettings={() => openSettingsAt("inbox-settings")}
            onOpenGitHubSettings={() => openSettingsAt("github")}
          />
        </NodexReferenceSourceProvider>
      );
    }

    if (surface.kind === "db_view") {
      if (surface.config.target.kind === "project-default") {
        return (
          <div className="flex h-full items-center justify-center text-sm text-token-text-secondary">
            {intl.formatMessage({
              id: "workbench.workbenchRuntime.databaseViewUnavailable",
              defaultMessage: "Database View is unavailable",
            })}
          </div>
        );
      }
      return (
        <WorkbenchDatabaseViewSurface
          isActivePanelTab={context.active}
          workbenchPresentation={{
            owner: workbenchWindow.owner,
            sceneOwner: librarySceneOwner,
            surface,
          }}
          routingContext={surface.config.routingContext}
          target={surface.config.target}
          keyboardSurface={{
            surfaceId: surface.id,
            presentationId: surface.id,
          }}
          presentedPageIds={libraryScenePresentedPageIds}
          projects={projects}
          pageStageCloseRef={pageStageCloseRef}
          onOpenPageInNewChat={sessionCommands.openPageInNewChat}
          onOpenRelatedChat={sessionCommands.openLinkedChat}
          onSendPageToChat={sessionCommands.sendPageToChat}
          onPresentationChange={({ databaseName, viewName }) => {
            publishTitle(
              surface.config.target.kind === "database-default" ? databaseName : viewName,
            );
          }}
          onOpenPage={(pageId, titleSnapshot, openMode) => {
            void presentLibraryTarget(
              { kind: "page", pageId },
              {
                owner: librarySceneOwner,
                titleSnapshot,
                placement: { kind: "adjacent-right", sourceSurfaceId: surface.id },
                mode: openMode,
              },
            );
          }}
        />
      );
    }

    if (surface.kind === "page_stage") {
      return (
        <WorkbenchPageSurface
          config={surface.config}
          surfaceId={surface.id}
          sceneOwner={librarySceneOwner}
          sceneProjectId={null}
          projects={projects}
          preview={listWorkbenchScenePreviewEntries(
            activeLibraryScene,
            previewSurfacesByPanel,
          ).some((entry) => entry.surface.id === surface.id)}
          isActivePanelTab={context.active}
          closeRef={pageStageCloseRef}
          persistRef={pageStagePersistRef}
          sessionSnapshotRef={pageStageSessionSnapshotRef}
          onLeavePage={onLeavePageStage}
          onClose={removeSurface}
          onOpenPageInNewWindow={onOpenPageInNewWindow}
          onOpenPageFile={openPageFileTab}
          onOpenPageApp={
            isRemoteSpace()
              ? undefined
              : (binding) =>
                  handleOpenPageApp(librarySceneOwner, context.panelId, surface.id, binding)
          }
          onOpenDatabase={(databaseId) => openInSourceGroup({ kind: "database", databaseId })}
          onOpenPage={(pageId, titleSnapshot, placement, blockId) => {
            void presentLibraryTarget(
              { kind: "page", pageId },
              {
                owner: librarySceneOwner,
                titleSnapshot,
                placement,
                blockId,
                targetPanelId: context.panelId,
              },
            );
          }}
          onOpenCanvas={(canvasId, titleSnapshot) =>
            openInSourceGroup({ kind: "canvas", canvasId }, titleSnapshot)
          }
          onOpenCodexThread={async (threadId) => {
            await openAttachedThreadSessionById(threadId);
          }}
          onOpenPageInNewChat={sessionCommands.openPageInNewChat}
          pageChats={pageChatCommands}
          chatCommands={{
            onEnsureDefaultDraftSessionForProject: ensureDefaultDraftSessionForProject,
            onRefreshSessions: refreshProjectSessions,
            onResolveChatSessionForThread: sessionCommands.resolveChatSessionForThread,
            onHandOffPageToChat: sessionCommands.handOffPageToChat,
          }}
          onOpenHistory={setPageStageHistoryModal}
        />
      );
    }

    if (surface.kind === "plugin_app")
      return context.active ? (
        <PluginAppView binding={surface.config} onOpenPlugins={openCustomize} />
      ) : null;

    if (surface.kind === "canvas_stage") {
      return (
        <WorkbenchCanvasStagePanel
          surface={surface}
          windowSessionId={windowSessionId}
          presentationOwnerId={makeWorkbenchSceneKey(librarySceneOwner)}
          isActivePanelTab={context.active}
          onClose={removeSurface}
          onTitleChange={publishTitle}
          onOpenPage={({ pageId, titleSnapshot }) =>
            openInSourceGroup({ kind: "page", pageId }, titleSnapshot)
          }
        />
      );
    }

    return (
      <div className="flex h-full items-center justify-center text-sm text-token-text-secondary">
        {intl.formatMessage({
          id: "workbench.workbenchRuntime.surfaceRequiresContext",
          defaultMessage: "This surface requires a Project or chat.",
        })}
      </div>
    );
  };
  const closeActiveOwnedScenePanelTab = async (tabId: string): Promise<void> => {
    if (!activeOwnedSceneOwner) return;
    await executeSceneCommand(activeOwnedSceneOwner, { kind: "close_tab", tabId });
  };
  const presentedProjectScene = projectScenePresentation?.scene;
  const projectAgentDockAnchor = presentedProjectScene
    ? resolveProjectAgentDockAnchor(
        presentedProjectScene.panels.right.layout,
        presentedProjectScene.primary?.kind === "inbox" ? presentedProjectScene.primary.id : null,
      )
    : "stack";
  const projectDefaultViewOpen = Object.values(presentedProjectScene?.panelSurfacesById ?? {}).some(
    (surface) => surface.kind === "db_view" && isProjectDefaultView(surface.config, activeProject),
  );
  const projectScenePanels =
    projectScenePresentation && activeProject && panelController.sceneDurable
      ? buildWorkbenchScenePanels({
          openWebLink: linkRouter.openLink,
          intl,
          scene: projectScenePresentation.scene,
          project: activeProject,
          taskProject,
          projects,
          locationOf: sceneTabLocationOf,
          currentLibraryId,
          browserViewScopeId: windowSessionId,
          browserTabSnapshotByKey,
          pageTitleStore,
          commands: panelController.sceneDurable,
          executeCommand: executeSceneCommand,
          previewSurfaceIds: projectScenePresentation.previewSurfaceIds,
          isMac: isMacPlatform,
          commandKeymapState,
          availableActions: filterAvailablePanelActions(
            projectDefaultViewOpen ? PANEL_NEW_TAB_ACTIONS : panelActions,
            [
              ...(projectScenePresentation.scene.primary
                ? [projectScenePresentation.scene.primary]
                : []),
              ...Object.values(projectScenePresentation.scene.panelSurfacesById),
            ],
            "right",
            {
              kind: "project",
              projectId: activeProject.id,
              projectWorkspaceRoot: projectWorkspaceRootOrNull(activeProject),
            },
          ),
          currentProjectDbViewExists: projectDefaultViewOpen,
          rightPanelHeaderAfterList,
          rightPanelHeaderStartInsetWidth,
          bottomPanelGlobalHeaderInsetWidth,
          rightPanelActiveLeafRef:
            projectAgentDockAnchor === "active-group"
              ? projectAgentDockGroupHost.attach
              : undefined,
          renderSurface: renderProjectSceneSurface,
          onFocusGroup: (panelId, leafId) => {
            panelCommands.rememberFocusedPanelGroup(panelId, leafId);
          },
          onPinPreview: (panelId, leafId, surfaceId) => {
            sceneNavigator.pinPreview({
              owner: projectScenePresentation.scene.owner,
              panelId,
              leafId,
              surfaceId,
            });
          },
          onOpenAction: (panelId, leafId, action) => {
            if (action === "agents") {
              void openAgentsTab({ panelId, leafId });
              return;
            }
            void openProjectScenePanelAction(activeProject.id, action, { panelId, leafId });
          },
          onOpenDestination: async (panelId, leafId, destination) => {
            await openProjectSceneDestination(activeProject.id, destination, { panelId, leafId });
          },
        })
      : null;
  const singletonScenePanels =
    singletonScenePresentation && panelController.sceneDurable
      ? buildWorkbenchScenePanels({
          openWebLink: linkRouter.openLink,
          intl,
          scene: singletonScenePresentation.scene,
          customizeHomePage: customizeLocation
            ? resolveCustomizeHomePage(customizeLocation.path).page
            : undefined,
          project: null,
          projects,
          locationOf: sceneTabLocationOf,
          currentLibraryId,
          browserViewScopeId: windowSessionId,
          browserTabSnapshotByKey,
          pageTitleStore,
          commands: panelController.sceneDurable,
          executeCommand: executeSceneCommand,
          previewSurfaceIds: singletonScenePresentation.previewSurfaceIds,
          isMac: isMacPlatform,
          commandKeymapState,
          availableActions: [],
          currentProjectDbViewExists: false,
          rightPanelHeaderAfterList,
          rightPanelHeaderStartInsetWidth,
          bottomPanelGlobalHeaderInsetWidth,
          renderSurface: (surface, context) => {
            if (!customizeLocation) return renderLibrarySceneSurface(surface, context);
            if (surface.kind !== "customize")
              return renderCustomizeItem(CUSTOMIZE_SCENE_OWNER, surface);
            return (
              <ApplicationSurface resetKey={customizeLocation.path}>
                <CustomizeHome path={customizeLocation.path} navigation={customizeNavigation} />
              </ApplicationSurface>
            );
          },
          renderNewTab: customizeLocation
            ? undefined
            : (panelId, leafId) => (
                <PagesTabPicker
                  onOpenAgents={
                    singletonScenePresentation.scene.owner.kind === "inbox" && panelId === "right"
                      ? showAgentsTab
                      : undefined
                  }
                  onOpenTarget={(target, titleSnapshot, reveal) => {
                    void presentLibraryTarget(target, {
                      owner: singletonScenePresentation.scene.owner,
                      titleSnapshot,
                      reveal,
                      targetPanelId: panelId,
                      targetLeafId: leafId,
                    });
                  }}
                />
              ),
          renderEmptyLeaf: customizeLocation
            ? undefined
            : (panelId, leafId) => (
                <SpaceHome
                  onOpenTarget={(target, titleSnapshot, reveal) => {
                    void presentLibraryTarget(target, {
                      owner: singletonScenePresentation.scene.owner,
                      titleSnapshot,
                      reveal,
                      targetPanelId: panelId,
                      targetLeafId: leafId,
                    });
                  }}
                />
              ),
          onFocusGroup: (panelId, leafId) => {
            panelCommands.rememberFocusedPanelGroup(panelId, leafId);
          },
          onPinPreview: (panelId, leafId, surfaceId) => {
            sceneNavigator.pinPreview({
              owner: singletonScenePresentation.scene.owner,
              panelId,
              leafId,
              surfaceId,
            });
          },
          onOpenAction: () => undefined,
          onOpenDestination: async () => undefined,
        })
      : null;
  const activePanelTabShortcutState: WorkbenchPanelTabShortcutState | null = activePanelOwnerKey
    ? activeOwnedScenePresentation && activeOwnedSceneOwner
      ? {
          ownerKey: activePanelOwnerKey,
          projection: buildWorkbenchScenePanelTabShortcutProjection(
            activeOwnedScenePresentation.scene,
          ),
          selectTab: ({ panelId, tabId, leafId }) => {
            if (activeOwnedScenePresentation.previewSurfaceIds.has(tabId)) {
              return;
            }
            sceneNavigator.clearPreview({
              owner: activeOwnedSceneOwner,
              panelId,
              leafId,
            });
            panelController.sceneDurable?.activateSurface(
              activeOwnedSceneOwner,
              panelId,
              leafId,
              tabId,
            );
          },
          closeTab: async ({ tabId }) => {
            await closeActiveOwnedScenePanelTab(tabId);
          },
        }
      : activeSession
        ? {
            ownerKey: activePanelOwnerKey,
            projection: projectWorkbenchPanelTabShortcutProjection(panelGroupTabs, {
              rightContentConcealed: sessionConversationFillsFullView,
            }),
            selectTab: ({ panelId, tabId, leafId }) => selectPanelTab(panelId, tabId, leafId),
            closeTab: ({ panelId, tabId, leafId }) => closePanelTab(panelId, tabId, leafId),
          }
        : null
    : null;
  useLayoutEffect(() => {
    panelTabShortcutStateRef.current = activePanelTabShortcutState;
  });
  const projectAgentDockLeadingContent =
    projectAgentDockModel && selectedProjectSceneId ? (
      <ProjectAgentDockLeadingRow
        model={projectAgentDockModel}
        query={projectAgentDockQuery}
        onQueryChange={setProjectAgentDockQuery}
        onSelect={selectProjectAgentDockTarget}
        onLoadMore={() => {
          void loadMoreProjectSessionSummaries(selectedProjectSceneId);
        }}
        onRetry={() => {
          void sessionCatalog.retryCollection(selectedProjectSceneId);
          if (projectAgentDockBoundSessionId) {
            void projectAgentDockSessionQuery.refetch();
          }
        }}
        onOpenChat={() => {
          const sessionId = projectAgentDockModel.trigger.sessionId;
          if (!sessionId) return;
          const focus = beginWorkbenchFocus();
          workbenchWindow.selectSession({
            id: sessionId,
            projectId: selectedProjectSceneId,
          });
          workbenchWindow.landOnScene("composer", focus);
        }}
        pendingWorktree={projectAgentDockPendingWorktreeModel}
        onOpenPendingWorktreeDetails={() => {
          if (!projectAgentDockPendingWorktreeModel) return;
          setPendingWorktreeClientThreadId(projectAgentDockPendingWorktreeModel.clientThreadId);
        }}
      />
    ) : null;
  const projectAgentDockTriggerActivity = useAgentRuntimeSessionActivity(
    projectAgentDockModel?.trigger.runtimeSessionId ?? null,
  );
  const projectAgentDockTriggerSideChatWorking = useSideChatWorking(
    projectAgentDockModel?.trigger.runtimeSessionId ?? null,
  );
  const projectAgentDockAttention = projectAgentDockPendingWorktreeModel
    ? projectAgentDockPendingWorktreeModel.attention
    : projectAgentDockModel
      ? attentionForIndicator(
          resolveProjectAgentDockLiveIndicator(
            projectAgentDockModel.trigger,
            chatLiveIndicator(
              runtimeSessionLiveIndicator(projectAgentDockTriggerActivity),
              projectAgentDockTriggerSideChatWorking,
            ),
          ),
        )
      : "none";
  const projectAgentDockPlacement: FloatingComposerPlacement | undefined = activeProjectScene
    ? {
        control: {
          state: activeProjectScene.composerOverlay,
          attention: projectAgentDockAttention,
          onStateChange: updateProjectAgentDockOverlay,
        },
        reserveContent: true,
      }
    : undefined;
  const projectAgentDock =
    !isRemoteSpace() &&
    projectAgentDockAnchor !== "hidden" &&
    selectedProjectSceneId &&
    projectSceneKey &&
    activeProjectScene?.agentDock &&
    activeProject &&
    projectAgentDockModel &&
    projectAgentDockLeadingContent ? (
      projectAgentDockSession && projectAgentDockThreadScope ? (
        <WorkbenchSessionScopePath
          thread={projectAgentDockThreadScope}
          route={{
            routeKey: `/project/${encodeURIComponent(selectedProjectSceneId)}/agent-dock`,
            kind: "thread",
          }}
          selected={false}
        >
          <ProjectSessionThreadComposerDock
            session={projectAgentDockSession}
            project={activeProject}
            projects={projects}
            composerDock={{
              visible: activeProjectScene.composerOverlay.visible,
              placement: projectAgentDockPlacement,
              leadingContent: projectAgentDockLeadingContent,
            }}
            composerScopeIdentity={projectAgentDockThreadScope.stableKey}
            browserUseViewScopeId={windowSessionId}
            newThreadStartBlockedReason={
              projectAgentDockPendingWorktreeModel?.composerBlockedReason ?? null
            }
            projectDraftId={
              activeProjectScene.agentDock.binding.kind === "new"
                ? activeProjectScene.agentDock.newDraftId
                : null
            }
            onMaterializeProjectDraft={materializeProjectAgentDockDraft}
            onCommitMaterializedProjectDraft={commitMaterializedProjectAgentDockDraft}
            onRefreshProjectSessions={refreshProjectSessions}
            onOpenPendingWorktree={(clientThreadId, projectSessionId) => {
              promoteThreadScopeToPending(
                threadScopeIdentityRegistry,
                projectAgentDockThreadScope,
                clientThreadId,
                projectSessionId,
              );
            }}
            onOpenLocalEnvironmentsSettings={openLocalEnvironmentsSettings}
            onOpenProjectCreateDialog={openProjectCreateDialog}
            onOpenHooksSettings={openHooksSettings}
            onOpenVoiceSettings={openVoiceSettings}
            onOpenSystemPrompt={openSystemPrompt}
            threadQueueFollowUpsEnabled={threadQueueFollowUpsEnabled}
            composerEnterBehavior={composerEnterBehavior}
            onQueueingEnabledChange={handleThreadQueueFollowUpsEnabledChange}
            onOpenThread={openAttachedThreadSession}
            onForkSession={forkSession}
            commandKeymapState={commandKeymapState}
            isMac={isMacPlatform}
          />
        </WorkbenchSessionScopePath>
      ) : (
        <ProjectAgentDockUnavailableOverlay
          placement={projectAgentDockPlacement}
          leadingContent={projectAgentDockLeadingContent}
          message={
            projectAgentDockSessionQuery.isError
              ? intl.formatMessage({
                  id: "workbench.workbenchRuntime.loadChatFailed",
                  defaultMessage: "This chat couldn’t be loaded. Retry or choose another chat.",
                })
              : intl.formatMessage({
                  id: "workbench.workbenchRuntime.loadingChat",
                  defaultMessage: "Loading chat…",
                })
          }
        />
      )
    ) : null;
  const projectSceneRoute =
    selectedProjectSceneId && projectSceneKey && activeProjectScene && activeProject ? (
      <WorkbenchSceneFrame
        ownerKey={projectSceneKey}
        overlay={projectAgentDock}
        preferredOverlayHost={
          projectAgentDockAnchor === "active-group" ? projectAgentDockGroupHost : undefined
        }
        primary={null}
        primaryTestId="project-scene-surface"
        primaryHidden
        rightPanelTestId="project-right-panel"
        bottomPanelTestId="project-bottom-panel"
        layout={{
          appShellMainContentLayout: "default",
          rightPanelTargetWidth,
          bottomPanelHeight,
          rightPanel: {
            ...rightPanelMotion,
            open: sidePanelOpen,
            fullWidth: rightPanelFullWidth,
            content: projectScenePanels?.right ?? null,
          },
          bottomPanel: {
            ...bottomPanelMotion,
            open: bottomPanelOpen,
            content: projectScenePanels?.bottom ?? null,
          },
        }}
        chrome={{
          bottomPanelGlobalHeaderControls,
          resizeRightPanel,
          resizeBottomPanel,
        }}
      />
    ) : null;
  const singletonSceneRoute =
    singletonSceneKey && activeSingletonScene && singletonScenePresentation ? (
      <WorkbenchSessionScopePath
        thread={APP_SHELL_ROUTE_THREAD_SCOPE_DESCRIPTOR}
        route={{
          routeKey: `/${singletonSceneKey}`,
          kind: customizeLocation
            ? "customize"
            : singletonSceneOwner?.kind === "inbox"
              ? "inbox"
              : "library",
        }}
        selected
      >
        {singletonScenePresentation.scene.owner.kind === "library" ? (
          <LibrarySceneBreadcrumb scene={singletonScenePresentation.scene} />
        ) : null}
        <WorkbenchSceneFrame
          ownerKey={singletonSceneKey}
          primary={null}
          primaryTestId={`${singletonSceneKey}-primary-surface`}
          primaryHidden
          rightPanelTestId={`${singletonSceneKey}-right-panel`}
          bottomPanelTestId={`${singletonSceneKey}-bottom-panel`}
          layout={{
            appShellMainContentLayout: "default",
            rightPanelTargetWidth,
            bottomPanelHeight,
            rightPanel: {
              ...rightPanelMotion,
              open: sidePanelOpen,
              fullWidth: rightPanelFullWidth,
              content: singletonScenePanels?.right ?? null,
            },
            bottomPanel: {
              ...bottomPanelMotion,
              open: bottomPanelOpen,
              content: singletonScenePanels?.bottom ?? null,
            },
          }}
          chrome={{
            bottomPanelGlobalHeaderControls,
            resizeRightPanel,
            resizeBottomPanel,
          }}
        />
      </WorkbenchSessionScopePath>
    ) : null;
  const activeSessionCanOpenSideChat =
    activeRenderSession &&
    filterAvailablePanelActions(
      PANEL_NEW_TAB_ACTIONS,
      activeRenderSession.tabs,
      "right",
      sessionPanelOwner(activeRenderSession, activeSessionProject),
    ).some((action) => action.kind === "side_chat");
  const activeSessionRoute =
    activeRenderSession && activeSessionPanelModel && sessionWorkspace ? (
      <WorkbenchSessionScene
        session={activeRenderSession}
        model={activeSessionPanelModel}
        projects={projects}
        project={activeSessionProject}
        taskProject={taskProject}
        sessionError={selectedSessionDetailError}
        threadScopeIdentityRegistry={threadScopeIdentityRegistry}
        activateReviewTab={activateReviewTab}
        panelGroupTabs={panelGroupTabs}
        panelLifecycle={panelLifecycle}
        panelCommands={panelCommands}
        onOpenPluginApp={
          isRemoteSpace()
            ? undefined
            : (binding, leafId) =>
                openThreadApp(binding, leafId).catch(() => {
                  toast.danger(
                    getIntl().formatMessage({
                      id: "workbench.workbenchRuntime.openAppFailed",
                      defaultMessage: "The app could not be opened.",
                    }),
                  );
                })
        }
        workspace={{
          presentation: sessionWorkspace,
          chatTab: sessionChatTab,
          moveConversationToSide: moveSessionConversationToSide,
        }}
        layout={{
          appShellMainContentLayout,
          rightPanelTargetWidth,
          bottomPanelHeight,
          rightPanel: rightPanelMotion,
          bottomPanel: bottomPanelMotion,
          rightPanelHeaderStartInsetWidth,
          bottomPanelGlobalHeaderInsetWidth,
        }}
        chrome={{
          isMac: isMacPlatform,
          commandKeymapState,
          rightPanelHeaderAfterList,
          bottomPanelGlobalHeaderControls,
          resizeRightPanel,
          resizeBottomPanel,
        }}
        threadPageProps={{
          session: activeRenderSession,
          browserUseViewScopeId: windowSessionId,
          project: activeSessionProject,
          projects,
          routeActive: true,
          threadBodyVisible: !activeSessionPanelModel.rightPanelFullWidth,
          onRefreshProjectSessions: refreshProjectSessions,
          onStartNewChatWithPrompt: startNewChatWithPrompt,
          onOpenPendingWorktree: setPendingWorktreeClientThreadId,
          onOpenProjectCreateDialog: openProjectCreateDialog,
          onOpenLocalEnvironmentsSettings: openLocalEnvironmentsSettings,
          onOpenHooksSettings: openHooksSettings,
          onOpenVoiceSettings: openVoiceSettings,
          onOpenSystemPrompt: openSystemPrompt,
          threadQueueFollowUpsEnabled,
          composerEnterBehavior,
          onQueueingEnabledChange: handleThreadQueueFollowUpsEnabledChange,
          onOpenThread: openAttachedThreadSession,
          onOpenSubagentsPanel: () => {
            const rootThreadId =
              activeRenderSession.executionRef?.threadId ?? activeRenderSession.thread?.threadId;
            if (!rootThreadId) return;
            void openSubagentsPanelTab(rootThreadId);
          },
          onOpenTurnDiffFileInSidePanel: openTurnDiffFileInSidePanel,
          turnDiffHoverPreviewDisabled: activeSessionPanelModel.sidePanelOpen,
          onForkSessionFromTurn: forkSessionFromTurn,
          onForkSession: forkSession,
          onForkFromTurnIntoWorktree: forkSessionFromTurnIntoWorktree,
          searchOpenTick: threadSearchOpenTick,
          summaryPanelMounted: threadSummaryPanelMounted,
          summaryPanelOpen: threadSummaryPanelOpen,
          summaryPanelHideImmediately: threadSummaryPanelHideImmediately,
          summaryPanelContentShift: threadSummaryPanelContentShift,
          summarySideChatRows: threadSummarySideChatRows,
          summaryBrowserRows: threadSummaryBrowserRows,
          summaryHeartbeats: threadSummaryHeartbeats,
          summaryComputerUsePip: threadSummary.summaryComputerUsePip,
          onOpenSummarySideChatRow: openSummarySideChatRow,
          onLoadMoreSummarySideChats: threadSummary.onLoadMoreSideChats,
          onOpenSummaryBrowserRow: openSummaryBrowserRow,
          onOpenSummaryAutomation: openSummaryAutomation,
          onAddSummaryHeartbeat: threadSummary.onAddHeartbeat,
          onSetSummaryAutomationStatus: threadSummary.onSetAutomationStatus,
          onOpenProcessManager: openSummaryProcessManager,
          onOpenBackgroundTerminalOutput: openSummaryBackgroundTerminalOutput,
          onToggleSummaryComputerUsePip: threadSummary.onToggleSummaryComputerUsePip,
          rightPanelComposerOverlayEnabled,
          rightPanelComposerOverlayPlacement,
          onOpenSideChat: activeSessionCanOpenSideChat
            ? (input) =>
                openSideChat({
                  ...input,
                  targetPanelId: "right",
                })
            : undefined,
          onOpenMcpAppSidePanel: openMcpAppSidePanel,
          onOpenPlanInSidePanel: openPlanSidePanel,
          onClosePlanSidePanel: closePlanSidePanel,
          planSidePanelState: activeSessionPanelModel.threadPlanSidePanelState,
          onRequestRenameThread: () => {
            openRenameSessionDialog(activeRenderSession);
          },
          onArchiveThread: async () => {
            await archiveSession(activeRenderSession);
          },
          onToggleThreadPin: async () => {
            await toggleSessionPin(activeRenderSession);
          },
          onSetThreadSnooze: async (snooze) => {
            await setSessionSnooze(activeRenderSession, snooze);
          },
          onReopenThread: async () => {
            await toggleSessionSettled(activeRenderSession);
          },
          commandKeymapState,
          isMac: isMacPlatform,
        }}
      />
    ) : null;

  const sidebarBody: WorkbenchSidebarBodyProps = {
    hasMoreProjects,
    loadingMoreProjects,
    loadMoreProjectsFailed,
    onLoadMoreProjects,
    activeProjectId,
    activeSessionId: activeSession?.id ?? null,
    activePendingClientThreadId: pendingWorktreeClientThreadId,
    contextMenuSessionId,
    sessionCollectionsByProject: sidebarSessionCollections.collectionsByProject,
    projectlessSessionCollection: sidebarSessionCollections.projectlessCollection,
    sidebarThreadModel,
    pendingStableWorktrees,
    expandedProjectIds,
    pinnedProjectsSectionCollapsed,
    pagesSectionCollapsed,
    sidebarListExtraPages: sidebarState.listExtraPages,
    projectsSectionCollapsed,
    chatsSectionCollapsed,
    sidebarCollapsibleSections: sidebarState.sections,
    onLoadMoreTaskWindow: sidebarSessionCollections.loadMore,
    onRetryTaskWindow: sidebarSessionCollections.retryCollection,
    width: sidebarWidth,
    getWindowZoom,
    onResizeWidth: applySidebarWidth,
    onTogglePinnedProjectsSectionCollapsed: togglePinnedProjectsSectionCollapsed,
    onTogglePagesSectionCollapsed: togglePagesSection,
    onSidebarListExtraPagesChange: sidebarState.setListExtraPages,
    onToggleProjectsSectionCollapsed: toggleProjectsSectionCollapsed,
    onToggleChatsSectionCollapsed: toggleChatsSectionCollapsed,
    onSetSidebarSectionCollapsed: sidebarState.setSectionCollapsed,
    onToggleProjectExpanded: toggleProjectExpanded,
    onSelectProject: (projectId) => {
      closePendingWorktreeRoute();
      setAutomationsPath(null);
      selectProject(projectId);
    },
    onSelectSession: (session, focus?: WorkbenchFocusAttempt) => {
      closePendingWorktreeRoute();
      setAutomationsPath(null);
      selectSessionAndFocus(session, focus);
    },
    onSelectSidebarThread: (item) => {
      closePendingWorktreeRoute();
      setAutomationsPath(null);
      void selectSidebarThread(item);
    },
    onPreviewSidebarThread: prefetchSidebarSession,
    onOpenSessionContextMenu: openSessionContextMenu,
    onOpenSessionLinkedPage: (session, page) => {
      closePendingWorktreeRoute();
      setAutomationsPath(null);
      void sessionCommands.openPageInChat({
        sessionId: session.id,
        page: { pageId: page.pageId, titleSnapshot: page.title },
      });
    },
    onCreateSessionPage: (session) => {
      if (sessionPageCreateInFlightRef.current.has(session.id)) return;
      sessionPageCreateInFlightRef.current.add(session.id);
      void runWithCleanup(
        async () => {
          await openNewPage(
            { kind: "session", sessionId: session.id },
            { panelId: "right", navigation: "background", session },
          );
        },
        {
          cleanup: () => {
            sessionPageCreateInFlightRef.current.delete(session.id);
          },
        },
      );
    },
    linkedPageStatus,
    onSessionTitleDoubleClick: handleSessionTitleDoubleClick,
    onPendingWorktreeTitleDoubleClick: handlePendingWorktreeTitleDoubleClick,
    onArchiveSidebarThread: archiveSidebarThreadItem,
    onArchiveThreadItem: archiveSidebarThreadItemQuiet,
    onMarkThreadItemRead: markSidebarThreadItemRead,
    onThreadsChanged: refreshSidebarThreadSnapshot,
    onToggleSessionPinned: toggleSessionPin,
    onToggleSidebarThreadPinned: toggleSidebarThreadPinned,
    onStartNewChatInProject: (projectId) => {
      closePendingWorktreeRoute();
      setAutomationsPath(null);
      void startNewChatInProject(projectId);
    },
    onOpenStableWorktree: openStableWorktreeStatus,
    onCreateStableWorktree: createStableWorktree,
    onOpenCommandPalette: openSidebarCommandPalette,
    onOpenInbox: openInbox,
    onOpenResourceTarget: openResourceTarget,
    onOpenResourceTargetInProject: openResourceTargetInProject,
    activeResourceTarget: librarySceneNavigation.activeRoot,
    inboxActive: workbenchWindow.location.kind === "inbox",
    inboxCounts,
    onAddProject: () =>
      openProjectCreateDialog({ onCreated: (project) => workbenchWindow.openProject(project.id) }),
    onUpdateProject: onUpdateProject ?? (async () => null),
    onArchiveProject: onArchiveProject ?? (async () => ({ kind: "not-found" })),
    onReorderProjects,
    onSetProjectPinned,
    onSetPinnedProjectOrder,
    chatOrder: sidebarChatOrder,
    onChatOrderChange: setSidebarChatOrder ?? ignoreSidebarChatOrderChange,
    lifecycle: sidebarChatLifecycle,
    onPlaceSession: sessionCatalog.place,
    onMoveSidebarThread: moveSidebarThreadForSidebar,
    sidebarArchivePendingKeys,
  };

  const workbench = (
    <PageTitleProjectionProvider currentLibraryId={currentLibraryId} store={pageTitleStore}>
      {currentLibraryId ? <ContentRecoveryObserver libraryId={currentLibraryId} /> : null}
      <WorkbenchWindowTitle
        location={workbenchWindow.location}
        session={activeRenderSession}
        sessionProject={activeSessionProject}
        project={activeProject}
        libraryScene={libraryScenePresentation?.scene ?? null}
      />
      <span role="status" aria-live="polite" className="sr-only">
        {contentIssueCount > 0
          ? intl.formatMessage(
              {
                id: "workbench.workbenchRuntime.contentIssues",
                defaultMessage:
                  "{count, plural, one {# content issue needs attention} other {# content issues need attention}}",
              },
              { count: contentIssueCount },
            )
          : ""}
      </span>
      <HeaderActionProvider
        actions={
          <>
            {appShellHeaderActions}
            {contentIssueCount > 0 ? (
              <HeaderAction actionId="content-issues" slotPosition="right" align="end" order={150}>
                <ContentIssuesControl
                  libraryId={currentLibraryId}
                  projects={projects}
                  onOpenLocation={openContentLocation}
                />
              </HeaderAction>
            ) : null}
          </>
        }
      >
        <NodexTooltipProvider>
          <NodexReferenceRouterProvider router={nodexReferenceRouter}>
            <LibraryImportLauncherProvider
              enabled={!isRemoteSpace()}
              onOpenPage={openImportedPage}
              onStartChat={startImportTidyChat}
            >
              <FileReferenceRouterProvider
                openWorkspaceFileTab={openWorkspaceFileTab}
                workspaceRoot={
                  projectWorkspaceRootOrNull(activeSessionProject) ??
                  activeSession?.thread?.cwd ??
                  null
                }
              >
                <>
                  <ContentSearchWorkbenchRequests
                    chatReveal={chatSearchReveal}
                    chatSessionId={activeSessionId}
                  />
                  {commandPalette}
                  <ModDevelopReviews />
                  {inboxQuickCapture ? (
                    <Suspense fallback={null}>
                      <InboxQuickCapture
                        request={inboxQuickCapture}
                        windowSessionId={windowSessionId}
                        onClose={() => setInboxQuickCapture(null)}
                        onOpenInbox={openInboxScope}
                      />
                    </Suspense>
                  ) : null}
                  {pageAutomation ? (
                    <Suspense fallback={null}>
                      <PageAutomationDialog
                        page={pageAutomation}
                        tasks={automations}
                        projects={projects}
                        chats={automationChatOptions}
                        onClose={() => setPageAutomation(null)}
                        onOpenTask={(task) => automationsNavigation.openTask(task.id)}
                        onOpenLocalEnvironmentsSettings={(input) => {
                          setPageAutomation(null);
                          openLocalEnvironmentsSettings(input);
                        }}
                      />
                    </Suspense>
                  ) : null}
                  {keyboardShortcutHelpOpen ? (
                    <KeyboardShortcutHelpDialog
                      open
                      onOpenChange={setKeyboardShortcutHelpOpen}
                      commandKeymapState={commandKeymapState}
                      onCustomize={openKeyboardShortcutsSettings}
                    />
                  ) : null}
                  {processManagerOpen ? (
                    <WorkbenchProcessManagerDialog
                      open
                      activeThreadId={sessionExecutionThreadId(activeSession)}
                      threads={processManagerThreads}
                      control={workbenchCodexControl}
                      onOpenChange={setProcessManagerOpen}
                      onOpenThread={openAttachedThreadSession}
                      onOpenOutput={openProcessManagerOutput}
                    />
                  ) : null}
                  <motion.div
                    ref={workbenchRootRef}
                    inert={firstRun.workbenchInert}
                    data-page-create-project-focus-root={
                      activeProject?.id ?? activeProjectId ?? undefined
                    }
                    tabIndex={-1}
                    data-workbench-shell
                    data-app-shell-application-menu-bar={
                      applicationMenuBarEnabled ? "true" : undefined
                    }
                    data-app-shell-frame
                    data-app-shell-page-surface="true"
                    data-app-shell-content-dock-rule={contentDockRuleVisible ? "true" : undefined}
                    className="relative flex flex-col text-token-text-primary browser:bg-token-side-bar-background"
                    style={
                      {
                        "--app-shell-application-menu-height": `${applicationMenuBarEnabled ? WORKBENCH_APPLICATION_MENU_HEIGHT_PX : 0}px`,
                        ...resolveWorkbenchSurfaceStyle(workspaceInsets),
                        "--height-toolbar": `${WORKBENCH_TITLEBAR_HEIGHT_PX}px`,
                        "--height-titlebar": `${WORKBENCH_TITLEBAR_HEIGHT_PX}px`,
                        "--sidebar-navigation-header-height": `${WORKBENCH_TITLEBAR_HEIGHT_PX}px`,
                        "--app-shell-navigation-rail-width": `${WORKBENCH_NAVIGATION_RAIL_WIDTH_PX}px`,
                        // Settings takes the docked sidebar's place at the same width.
                        "--app-shell-sidebar-width": `${sidebarWidth}px`,
                        "--spacing-token-safe-header-left": `${applicationMenuBarEnabled ? 8 : safeHeaderLeftWidth}px`,
                        "--spacing-token-safe-header-right": `${safeHeaderRightWidth}px`,
                        "--app-shell-bottom-panel-height": bottomPanelAnimatedHeightCss,
                        width: "calc(100vw / var(--codex-window-zoom, 1))",
                        height: "calc(100vh / var(--codex-window-zoom, 1))",
                        zoom: "var(--codex-window-zoom, 1)",
                      } as MotionStyle
                    }
                  >
                    {activeRenderSession ? (
                      <BrowserSidebarHiddenWebviewHosts
                        durableBrowserConversationId={activeRenderSession.id}
                        browserViewScopeId={windowSessionId}
                        tabs={browserRetentionTabs}
                        mountedTabIds={mountedBrowserTabIds}
                        visibleTabIds={visibleBrowserTabIds}
                      />
                    ) : activeProjectScene && projectSceneKey ? (
                      <BrowserSidebarHiddenWebviewHosts
                        durableBrowserConversationId={projectSceneKey}
                        browserViewScopeId={windowSessionId}
                        tabs={projectBrowserRetentionTabs}
                        mountedTabIds={visibleProjectBrowserTabIds}
                        visibleTabIds={visibleProjectBrowserTabIds}
                      />
                    ) : null}
                    {applicationMenuBarEnabled ? (
                      <div
                        data-testid="workbench-application-menu-row"
                        className={cn(
                          "relative flex h-(--app-shell-application-menu-height) shrink-0 items-center gap-1 bg-(--app-shell-sidebar-background) select-none",
                          APP_SHELL_APPLICATION_MENU_LAYER_CLASS,
                        )}
                        style={
                          {
                            WebkitAppRegion: "drag",
                            paddingLeft: safeHeaderLeftWidth,
                            paddingRight: safeHeaderRightWidth,
                          } as CSSProperties
                        }
                      >
                        {windowNavigationChrome}
                        <NodexApplicationMenubar />
                        <div className="h-full min-w-0 flex-1" />
                      </div>
                    ) : null}
                    <WorkbenchTitlebarProvider host={titlebarHost} active={!settingsPath}>
                      <motion.header
                        ref={setTitlebarHost}
                        style={{ left: workspaceHeaderLeft }}
                        data-testid="workbench-global-header"
                        data-workbench-titlebar
                        data-app-shell-header-edge-scroll={
                          appShellHeaderEdgeScroll ? "true" : "false"
                        }
                        hidden={applicationMenuBarEnabled && !workspaceHeaderVisible}
                        className={cn(
                          applicationMenuBarEnabled && !workspaceHeaderVisible && "hidden",
                          "app-header-tint draggable pointer-events-none fixed inset-x-0 top-(--app-shell-application-menu-height) flex h-toolbar min-w-0 items-center",
                          APP_SHELL_GLOBAL_HEADER_LAYER_CLASS,
                        )}
                      >
                        <HeaderShellSlot
                          side="left"
                          slotWidth={headerLeftShellSlotWidth}
                          minWidth={headerLeftShellSlotMinWidth}
                          fallbackWidth={headerLeftFallbackWidth}
                          fallbackRailWidth={headerLeftFallbackRailWidth}
                          dense={
                            sidebarLogicalCollapsed && !applicationMenuBarEnabled && !settingsPath
                          }
                          onMeasuredWidthChange={setHeaderLeftWidth}
                          onMeasuredRailWidthChange={setHeaderLeftRailWidth}
                        />
                        {appShellHeaderCenterVisible ? (
                          <motion.div
                            aria-hidden={appShellHeaderCoveredByScene ? "true" : undefined}
                            data-testid="app-shell-header-context-menu-surface"
                            className={cn(
                              "group/titlebar-main pointer-events-none relative flex h-full min-w-0 flex-1 isolate items-center gap-1.5 overflow-hidden [contain:layout_paint] pe-2",
                              // The row reaches back over the left content pane's column border so
                              // its seam lands on the same pixel column.
                              leftContentPaneExtendsTitlebar
                                ? "-ms-px ps-[calc(0.5rem+1px)]"
                                : "ps-2",
                              appShellHeaderCoveredByScene && "invisible",
                            )}
                          >
                            {/* A left content pane's seam runs through the row. Otherwise the
                              surface's own edge, or the space after the collapsed sidebar's
                              controls, starts the title. */}
                            {leftContentPaneExtendsTitlebar ? (
                              <span
                                aria-hidden="true"
                                data-workbench-titlebar-divider=""
                                className="pointer-events-none absolute inset-y-0 start-0 w-px bg-token-border"
                              />
                            ) : null}
                            <div
                              data-testid="thread-stage-header-content"
                              className="pointer-events-none w-full min-w-0 flex-1 [&_a]:pointer-events-auto [&_button]:pointer-events-auto [&_input]:pointer-events-auto [&_select]:pointer-events-auto [&_textarea]:pointer-events-auto"
                            >
                              {/* A showing Project Scene owns this row; a route opened over it keeps its header. */}
                              {workbenchWindow.location.kind === "project" ? null : (
                                <ThreadStageHeaderSlotContext.Provider
                                  value={titlebarThreadHeaderSlot}
                                >
                                  <SelectedAppShellHeaderContent />
                                </ThreadStageHeaderSlotContext.Provider>
                              )}
                            </div>
                            {!destinationRouteShell ? (
                              <HeaderInlineActionRail
                                slotPosition="center"
                                data-testid="thread-stage-header-summary-actions"
                                className="ms-auto"
                              />
                            ) : null}
                          </motion.div>
                        ) : null}
                        <HeaderShellSlot
                          side="right"
                          slotWidth={rightHeaderShellSlotWidth}
                          minWidth={destinationRouteShell ? 0 : headerRightWidth}
                          fallbackWidth={
                            destinationRouteShell ? 0 : RIGHT_PANEL_HEADER_FALLBACK_SPACER_WIDTH_PX
                          }
                          fallbackRailWidth={
                            destinationRouteShell ? 0 : RIGHT_PANEL_HEADER_FALLBACK_RAIL_WIDTH_PX
                          }
                          onMeasuredWidthChange={setHeaderRightWidth}
                          onMeasuredRailWidthChange={setHeaderRightRailWidth}
                        />
                      </motion.header>

                      <WorkbenchWorkspaceFrame
                        bodyRef={shellBodySize.ref}
                        railOnSurface={!settingsPath && !showInlineSidebar}
                        summaryLayout={threadSummaryPanelLayoutMode}
                        widthClass={shellWidthClass}
                        rail={
                          <WorkbenchAppRail
                            contentOnly={isRemoteSpace()}
                            destination={primaryDestination}
                            peekedDestination={
                              showFloatingSidebar ? floatingSidebarDestination : null
                            }
                            pluginProjectId={
                              activePlugin ? activePlugin.projectId : activeProjectId
                            }
                            activePlugin={activePlugin}
                            onOpenPluginApp={(binding, title) =>
                              workbenchWindow.openRoute({ kind: "plugin_app", binding, title })
                            }
                            onHome={workbenchWindow.selectHome}
                            onSpace={workbenchWindow.selectLibrary}
                            onAutomations={() => openAutomations()}
                            onInsights={openInsights}
                            onCustomize={() =>
                              showCustomizeHome(buildInstructionsPath(), { activate: true })
                            }
                            onCustomizeIntent={() =>
                              prefetchCustomize(queryClient, activeProjectId)
                            }
                            footer={
                              <WorkbenchRailFoot
                                onShowBrowserPage={(page) =>
                                  void showWorkbenchBrowserPage(sceneNavigator, page)
                                }
                                onCloseBrowserPage={(page) =>
                                  void closeWorkbenchBrowserPage(
                                    workbenchWindow.owner,
                                    executeSceneCommand,
                                    page,
                                  )
                                }
                                onOpenSettings={openSettings}
                                onOpenAccountSettings={() => openSettingsAt("account")}
                                onOpenAddOns={() =>
                                  openSettingsAt("general-settings", APP_COMPONENTS_SETTINGS_ANCHOR)
                                }
                                settingsShortcutLabel={formatCommandShortcutLabel(
                                  commandKeymapState ??
                                    createCommandKeymapState(
                                      {},
                                      isMacPlatform ? "macOS" : "windows",
                                    ),
                                  "settings",
                                  "CmdOrCtrl+,",
                                )}
                                account={codexAccount}
                                connection={codexConnection}
                                onRefreshAccount={codexAccountActions.refreshAccount}
                                onConsumeRateLimitReset={codexAccountActions.consumeRateLimitReset}
                                onStartChatGptLogin={codexAccountActions.startChatGptLogin}
                                onStartApiKeyLogin={codexAccountActions.startApiKeyLogin}
                                onCancelLogin={codexAccountActions.cancelLogin}
                                onLogout={handleCodexAccountLogout}
                                onErrorMessage={handleCodexAccountErrorMessage}
                              />
                            }
                          />
                        }
                      >
                        <WorkbenchRouteHost
                          location={workbenchWindow.location}
                          sidebarMounted={realSidebarMounted}
                          settings={settingsRouteShell}
                          pluginApp={pluginAppRouteShell}
                          sidebar={
                            <WorkbenchSidebar
                              destination={primaryDestination}
                              body={sidebarBody}
                              automations={automationsSidebarNavigation}
                              customize={customizeNavigation}
                              inline={{
                                visible: showInlineSidebar,
                                animatedWidth: realSidebarMotion.animatedWidth,
                                contentOpacity: realSidebarMotion.opacity,
                                resizeDisabled: sidebarAnimating,
                              }}
                              floating={{
                                visible: showFloatingSidebar,
                                destination: floatingSidebarDestination,
                                outerClassName: floatingSidebarOuterClassName,
                                resizing: floatingSidebarResizing,
                                reducedMotion: Boolean(reducedMotion),
                                onResizeActiveChange: setFloatingSidebarResizing,
                                onHeldChange: setPeekHeld,
                              }}
                            />
                          }
                          pendingWorktree={{
                            content: () => (
                              <WorkbenchSessionScopePath
                                thread={resolvePendingThreadScopeDescriptor(
                                  threadScopeIdentityRegistry,
                                  pendingWorktreeClientThreadId!,
                                  resolvePendingProjectSessionId(
                                    pendingWorktrees,
                                    pendingWorktreeClientThreadId,
                                  ),
                                )}
                                route={{
                                  routeKey: `/pending-worktree?clientThreadId=${encodeURIComponent(pendingWorktreeClientThreadId!)}`,
                                  kind: "pending-worktree",
                                }}
                                selected
                              >
                                {pendingWorktreeRouteShell}
                              </WorkbenchSessionScopePath>
                            ),
                          }}
                          automations={{
                            content: () =>
                              automationRunPresented ? (
                                activeSessionRoute
                              ) : (
                                <WorkbenchSessionScopePath
                                  thread={APP_SHELL_ROUTE_THREAD_SCOPE_DESCRIPTOR}
                                  route={{ routeKey: automationsPath!, kind: "automations" }}
                                  selected
                                >
                                  {automationsRouteShell}
                                </WorkbenchSessionScopePath>
                              ),
                          }}
                          insights={{
                            content: () => (
                              <WorkbenchSessionScopePath
                                thread={APP_SHELL_ROUTE_THREAD_SCOPE_DESCRIPTOR}
                                route={{ routeKey: insightsPath!, kind: "insights" }}
                                selected
                              >
                                {insightsRouteShell}
                              </WorkbenchSessionScopePath>
                            ),
                          }}
                          settled={{
                            content: () => (
                              <WorkbenchSessionScopePath
                                thread={APP_SHELL_ROUTE_THREAD_SCOPE_DESCRIPTOR}
                                route={{ routeKey: settledPath!, kind: "settled" }}
                                selected
                              >
                                {settledRouteShell}
                              </WorkbenchSessionScopePath>
                            ),
                          }}
                          session={{
                            content: () =>
                              projectSceneRoute ??
                              singletonSceneRoute ??
                              activeSessionRoute ?? (
                                <WorkbenchEmptyRoute
                                  activeProjectId={activeProjectId}
                                  projectCatalogError={projectCatalogError}
                                  onRetryProjects={onRetryProjects}
                                  onStartProjectlessChat={() => {
                                    void startNewChatInProject(null);
                                  }}
                                />
                              ),
                            afterMain: pageStageHistoryModal ? (
                              <HistoryPanel
                                key={workbenchPageEditorKey(
                                  pageStageHistoryModal.sceneOwner,
                                  pageStageHistoryModal.surfaceId,
                                )}
                                descriptor={pageStageHistoryModal.descriptor}
                                pageTitle={pageStageHistoryModal.pageTitle}
                                pageMarkdown={pageStageHistoryModal.pageMarkdown}
                                projectWorkspacePath={pageStageHistoryModal.workspaceRoot}
                                open
                                onClose={closePageStageHistoryModal}
                              />
                            ) : null,
                          }}
                        />
                      </WorkbenchWorkspaceFrame>
                    </WorkbenchTitlebarProvider>
                    <ReadbackHost onOpen={openReadback} />
                  </motion.div>
                  <FirstRunOverlay
                    presentation={firstRun}
                    projects={projects}
                    insets={{ left: safeHeaderLeftWidth, right: safeHeaderRightWidth }}
                    onCreateProject={createProjectInHome}
                    onStartNewChatWithPrompt={startNewChatWithPrompt}
                    onStartNewChat={startNewChatInProject}
                    onOpenSettings={openSettingsPath}
                  />
                </>
              </FileReferenceRouterProvider>
            </LibraryImportLauncherProvider>
          </NodexReferenceRouterProvider>
        </NodexTooltipProvider>
      </HeaderActionProvider>
    </PageTitleProjectionProvider>
  );

  return (
    <AgentSettingsNavigationProvider openAgentSettings={openAgentSettings}>
      <AutomationsNavigationProvider value={automationsNavigation}>
        <TipsNavigationProvider value={tipsNavigation}>
          <WorkbenchNewTabPortProvider port={newTabPort}>
            <SkillNavigationContext
              value={{
                open: openSkill,
                trySkill: (context, skill) =>
                  void startNewChatWithPrompt({
                    projectId: context.projectId,
                    prompt: skillTryPrompt({ name: skill.name, path: skill.manifestPath }),
                  }),
              }}
            >
              <OpenAgentsTabContext value={agentsTabScene ? openAgentsTab : null}>
                <DictationRecordingNavigationContext value={openVoiceSettings}>
                  <GitHubSettingsNavigationProvider
                    openGitHubSettings={() => openSettingsAt("github")}
                  >
                    <LinkOpeningProvider router={linkRouter}>
                      <CustomizeItemOpenerContext value={openCustomizeItem}>
                        <ShowPagesInChatContext value={sessionCommands.showPagesInChat}>
                          {workbench}
                        </ShowPagesInChatContext>
                      </CustomizeItemOpenerContext>
                    </LinkOpeningProvider>
                  </GitHubSettingsNavigationProvider>
                </DictationRecordingNavigationContext>
              </OpenAgentsTabContext>
            </SkillNavigationContext>
            {/* Its grace period counts from when it can be seen, which setup would prevent. */}
            {firstRun.undecided || firstRun.workbenchInert ? null : (
              <ProductAnalyticsNotice
                onManage={() => openSettingsAt("general-settings", "privacy")}
              />
            )}
          </WorkbenchNewTabPortProvider>
        </TipsNavigationProvider>
      </AutomationsNavigationProvider>
    </AgentSettingsNavigationProvider>
  );
}
