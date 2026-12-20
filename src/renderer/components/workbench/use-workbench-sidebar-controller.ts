import { presentSessionTitle } from "@/lib/session-title-presentation";
import { prefetchAgentRuntimeConversation } from "../../features/local-conversation/agent-runtime-conversation-owner";
import type { HomeScope, HomeScopeMember } from "../../../shared/home-scope";
import { applyHomeScopeMenuAction, buildHomeScopeMenuItems } from "@/lib/home-scope-view";
import { getIntl, defineMessage } from "@/lib/i18n";
import { isHostedChat } from "@/lib/hosted-chat";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useCallback, useEffect, useRef, type MouseEvent as ReactMouseEvent } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { ensureFreshDatabaseViewBoard } from "@/lib/board-store";
import { listAvailableFileLinkOpeners, openFileLink } from "@/lib/file-system-operations";
import { listWorktreeEnvironmentConfigsForWorkspace } from "@/lib/managed-worktree-runtime";
import {
  cancelPendingWorktree,
  renamePendingWorktree,
  setPendingWorktreePinned,
} from "@/lib/pending-worktree-runtime";
import {
  listAllSidebarSections,
  readSidebarSectionItemPlacement,
} from "@/lib/sidebar-sections-api";
import {
  archiveWorkbenchThread,
  moveWorkbenchSidebarThread,
} from "@/lib/workbench-shell-operations";
import { unarchiveChat } from "@/lib/workbench-settings-runtime";
import { buildSessionDeepLink } from "@/lib/page-deeplink";
import { documentSessionRegistry } from "@/lib/document-session-registry";
import {
  loadLocalEnvironmentConfigSelection,
  readLocalEnvironmentSelections,
} from "./local-environment-selection";
import { archiveChatWithFeedback } from "./archive-chat-feedback";
import { forkChatWithFeedback } from "./fork-chat-feedback";
import {
  resolveChatAfterLeaving,
  resolveNextChatNeedingReader,
  stepSidebarChat,
} from "@/lib/sidebar-chat-lifecycle";
import type { SidebarVisibleChat } from "./workbench-session-sidebar";
import type { ScopeHandle } from "@/lib/maitai";
import { openModal } from "@/lib/modal-registry";
import {
  buildSessionContextMenuItems,
  readSessionMoveToProjectActionId,
  readSessionMoveToSectionActionId,
  readSessionOpenInActionId,
  readSessionSnoozedUntilActionId,
  resolveSessionProjectMoveContainers,
  SESSION_CONTEXT_MENU_ACTION_IDS,
} from "./session-context-menu-model";
import { showNativeContextMenu } from "@/lib/native-context-menu";
import { acceptReviewWithUndo } from "@/lib/page-accept-undo";
import { toast } from "@/components/ui/toast";
import { formatChatSnoozeConfirmation } from "@/lib/chat-snooze";
import { writeTextToClipboard } from "@/lib/clipboard";
import { presentWorkbenchSessionDomainWithScene } from "@/lib/workbench-scene-presentation";
import {
  presentWorkbenchSession,
  type WorkbenchSessionRenderProjection,
} from "@/lib/workbench-session-presentation";
import type {
  WorkbenchSessionCatalog,
  WorkbenchSessionCatalogWindowPort,
  WorkbenchSessionCollections,
  WorkbenchSessionPlacement,
} from "@/lib/use-workbench-session-catalog";
import type { WorkbenchPanelController } from "@/lib/use-workbench-panel-controller";
import type { useWorkbenchSidebarState } from "@/lib/use-workbench-sidebar-state";
import type { useSidebarThreadSyncModel } from "@/lib/use-sidebar-thread-sync-model";
import type { useCodexAppServerControl } from "@/features/local-conversation";
import type { CodexSidebarThreadSyncModel } from "@/lib/codex-sidebar-thread-sync";
import type {
  CodexSidebarThreadItem,
  Project,
  ProjectSession as ProjectSessionDomain,
} from "@/lib/types";
import type { ProjectSessionForkTarget } from "../../../shared/types";
import {
  isCodexSidebarThreadContainerId,
  readCodexSidebarThreadContainerLocation,
  type CodexSidebarThreadMoveInput,
  type CodexSidebarThreadMovePlacement,
  type CodexSidebarThreadMoveSuccess,
} from "../../../shared/codex-sidebar-thread-move";
import { RenameChatDialog } from "./rename-chat-dialog";
import { SIDEBAR_SECTIONS_QUERY_KEY } from "./sidebar-custom-sections";
import { SidebarSectionNameDialog } from "./sidebar-section-name-dialog";
import type { SidebarThreadDropCommit, SidebarThreadDropRequest } from "./sidebar-thread-reorder";
import { copySessionConversationMarkdown } from "@/lib/session-conversation-markdown";
import {
  resolveSessionExecution,
  resolveSessionExecutionLocation,
  resolveSessionForkAvailability,
  resolveSessionProjectMove,
  runtimeExecutionLocation,
  type SessionExecutionLocation,
} from "@/lib/session-execution";
import { threadExecutionLocationQueryOptions } from "@/lib/use-session-execution";
import { gitRepositoryIdentityQueryOptions } from "@/lib/query-options";
import { sessionForkDestinations } from "@/lib/session-fork";
import { agentRuntimeRuntime } from "@/lib/agent-runtime-runtime";
import { moveChatToProject } from "@/lib/chat-project-move";
import { readFileLinkOpener } from "@/lib/file-link-opener-settings";
import { FILE_LINK_OPENER_ICON_URLS } from "@/lib/file-link-opener-icons";
import {
  FILE_LINK_OPENER_LABEL_MESSAGES,
  FILE_LINK_OPENER_OPTIONS,
} from "../../../shared/file-link-openers";
import {
  workspaceSessionCommands,
  workspaceSidebarCommands,
} from "@/lib/workspace-catalog-commands";
import { isCodexAgentBackendBinding } from "../../../shared/agent-backend";
import { resolveSidebarThreadMutationAuthority } from "./sidebar-thread-backend-routing";
import { moveSidebarSession, resolveSidebarDropSession } from "./sidebar-session-drop";
import { chooseSession, readChosenSessionId } from "./session-choice";

import { beginWorkbenchFocus, type WorkbenchFocusAttempt } from "@/lib/workbench-focus-landing";
import type { WorkbenchWindowOwner } from "@/lib/workbench-window-owner";

type ProjectSession = WorkbenchSessionRenderProjection;
type SidebarState = Pick<
  ReturnType<typeof useWorkbenchSidebarState>,
  | "beginArchive"
  | "beginContextMenu"
  | "ensureProjectExpanded"
  | "finishArchive"
  | "finishContextMenu"
>;
type SidebarSync = Pick<
  ReturnType<typeof useSidebarThreadSyncModel>,
  "applySnapshot" | "refresh" | "setPinned"
>;

interface WorkbenchSidebarControllerInput {
  readonly projects: Project[];
  readonly knownSessions: readonly ProjectSession[];
  readonly activeSessionId: string | null;
  readonly activeSessions: readonly ProjectSession[];
  readonly pendingWorktreeClientThreadId: string | null;
  readonly catalog: WorkbenchSessionCatalog;
  readonly sidebarCollections: WorkbenchSessionCollections;
  readonly window: WorkbenchSessionCatalogWindowPort &
    Pick<WorkbenchWindowOwner, "holdPlace" | "landOnScene" | "read">;
  /** Home's scope, which a chat's menu can narrow to the chat's place. */
  readonly homeScope: HomeScope;
  readonly everyHomeMember: readonly HomeScopeMember[];
  readonly onHomeScopeChange: (scope: HomeScope) => void;
  readonly panelController: WorkbenchPanelController;
  readonly codexControl: ReturnType<typeof useCodexAppServerControl>;
  readonly sidebarState: SidebarState;
  readonly sidebarSync: SidebarSync;
  readonly sidebarThreadModel: CodexSidebarThreadSyncModel;
  readonly queryClient: QueryClient;
  readonly appHandle: ScopeHandle;
  readonly setSettingsPath: (path: string | null) => void;
  readonly setAutomationsPath: (path: string | null) => void;
  readonly setPendingWorktreeClientThreadId: (clientThreadId: string | null) => void;
  readonly setLocalEnvironmentSettingsInitial: (value: null) => void;
  readonly closePendingWorktreeRoute: () => void;
  readonly openArchivedChats: () => void;
  readonly onOpenProjectSessionInNewWindow?: (session: ProjectSession) => Promise<void>;
}

function listSessionDbViewTargets(
  session: ProjectSession,
): Array<{ projectId: string; databaseViewId: string }> {
  const targets = new Map<string, { projectId: string; databaseViewId: string }>();
  for (const tab of session.tabs) {
    if (tab.kind !== "db_view") continue;
    if (tab.config.routingContext.kind !== "project" || tab.config.target.kind !== "database-view")
      continue;
    const databaseViewId = tab.config.target.databaseViewId.trim();
    if (!databaseViewId) continue;
    targets.set(databaseViewId, {
      projectId: tab.config.routingContext.projectId,
      databaseViewId,
    });
  }
  return [...targets.values()];
}

function reportChatPinError(pin: boolean): void {
  const intl = getIntl();
  toast.danger(
    pin
      ? intl.formatMessage({
          id: "workbench.useWorkbenchSidebarController.pinFailed",
          defaultMessage: "Failed to pin chat",
        })
      : intl.formatMessage({
          id: "workbench.useWorkbenchSidebarController.unpinFailed",
          defaultMessage: "Failed to unpin chat",
        }),
  );
}

/**
 * Owns the Sidebar Module's session catalog commands and native menu Adapter.
 *
 * The Shell supplies routing and storage ports; this hook owns all behavior
 * attached to Sidebar project/session/thread affordances.
 */
export function useWorkbenchSidebarController({
  homeScope,
  everyHomeMember,
  onHomeScopeChange,
  projects,
  knownSessions,
  activeSessionId,
  activeSessions,
  pendingWorktreeClientThreadId,
  catalog,
  sidebarCollections,
  window: workbenchWindow,
  panelController,
  codexControl,
  sidebarState,
  sidebarSync,
  sidebarThreadModel,
  queryClient,
  appHandle,
  setSettingsPath,
  setAutomationsPath,
  setPendingWorktreeClientThreadId,
  setLocalEnvironmentSettingsInitial,
  closePendingWorktreeRoute,
  openArchivedChats,
  onOpenProjectSessionInNewWindow,
}: WorkbenchSidebarControllerInput) {
  const {
    beginArchive,
    beginContextMenu,
    ensureProjectExpanded,
    finishArchive,
    finishContextMenu,
  } = sidebarState;
  const { refresh: refreshSidebarThreadSnapshot, setPinned: setSidebarThreadPinned } = sidebarSync;
  // A shown chat that moves into a Project opens that Project, as selecting it there would.
  const shownChatId = catalog.active?.domain.id ?? null;
  const shownChatProjectId = catalog.active?.domain.projectId ?? null;
  const shownChatPlace = useRef({ sessionId: shownChatId, projectId: shownChatProjectId });
  useEffect(() => {
    const previous = shownChatPlace.current;
    shownChatPlace.current = { sessionId: shownChatId, projectId: shownChatProjectId };
    if (
      shownChatProjectId !== null &&
      previous.sessionId === shownChatId &&
      previous.projectId !== shownChatProjectId
    )
      ensureProjectExpanded(shownChatProjectId);
  }, [ensureProjectExpanded, shownChatId, shownChatProjectId]);

  const refreshProjectSessions = useCallback(
    async (projectId: string | null) => {
      const [presentations] = await Promise.all([
        catalog.refresh(projectId),
        sidebarCollections.refresh(projectId),
      ]);
      return presentations.map(presentWorkbenchSession);
    },
    [catalog, sidebarCollections],
  );

  const moveSidebarThreadInputForSidebar = useCallback(
    async (initialInput: CodexSidebarThreadMoveInput) => {
      const submitMove = async (
        moveInput: CodexSidebarThreadMoveInput,
      ): Promise<CodexSidebarThreadMoveSuccess | null> => {
        try {
          const result = await moveWorkbenchSidebarThread(moveInput);
          const scopeIds = new Set([result.source.projectId, result.destination.projectId]);
          await Promise.all(
            [...scopeIds].map(async (projectId) => {
              await Promise.all([
                catalog.refreshThrough(projectId, result.projectionRevision),
                sidebarCollections.refreshThrough(projectId, result.projectionRevision),
              ]);
            }),
          );
          return result;
        } catch {
          toast.danger(
            getIntl().formatMessage({
              id: "workbench.useWorkbenchSidebarController.moveFailed",
              defaultMessage: "Couldn’t move chat",
            }),
          );
          return null;
        }
      };

      return await submitMove(initialInput);
    },
    [catalog, sidebarCollections],
  );

  const moveNativeSidebarThreadForSidebar = useCallback(
    async (drop: SidebarThreadDropRequest): Promise<SidebarThreadDropCommit | null> => {
      if (
        drop.threadId === null ||
        !isCodexSidebarThreadContainerId(drop.sourceContainerId) ||
        !isCodexSidebarThreadContainerId(drop.targetContainerId)
      ) {
        throw new Error("Invalid sidebar thread move container");
      }
      const placement: CodexSidebarThreadMovePlacement = drop.useDefaultOrder
        ? { beforeThreadId: null, useDefaultOrder: true }
        : drop.afterThreadId !== undefined
          ? { beforeThreadId: null, afterThreadId: drop.afterThreadId }
          : drop.insertAtEnd
            ? { beforeThreadId: null, insertAtEnd: true }
            : drop.beforeThreadId === null
              ? { beforeThreadId: null }
              : { beforeThreadId: drop.beforeThreadId };
      const result = await moveSidebarThreadInputForSidebar({
        hostId: "local",
        threadId: drop.threadId,
        sourceContainerId: drop.sourceContainerId,
        targetContainerId: drop.targetContainerId,
        ...placement,
      });
      return result === null
        ? null
        : {
            operationId: result.operationId,
            projectionRevision: result.projectionRevision,
          };
    },
    [moveSidebarThreadInputForSidebar],
  );

  const moveSidebarThreadForSidebar = useCallback(
    async (drop: SidebarThreadDropRequest): Promise<SidebarThreadDropCommit | null> => {
      const session = await resolveSidebarDropSession(drop, knownSessions, catalog);
      if (session === null)
        throw new Error(
          getIntl().formatMessage({
            id: "workbench.useWorkbenchSidebarController.chatUnavailable",
            defaultMessage: "That chat is not available",
          }),
        );

      await moveSidebarSession({
        drop,
        session,
        moveNativeThread: moveNativeSidebarThreadForSidebar,
      });
      const targetLocation = isCodexSidebarThreadContainerId(drop.targetContainerId)
        ? readCodexSidebarThreadContainerLocation(drop.targetContainerId)
        : null;
      const scopes = new Set([session.projectId]);
      if (targetLocation !== null) scopes.add(targetLocation.projectId);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: SIDEBAR_SECTIONS_QUERY_KEY }),
        ...[...scopes].map((projectId) => refreshProjectSessions(projectId)),
      ]);
      return null;
    },
    [
      catalog,
      knownSessions,
      moveNativeSidebarThreadForSidebar,
      queryClient,
      refreshProjectSessions,
    ],
  );

  const mergeSessionInState = useCallback(
    (session: ProjectSessionDomain) => {
      catalog.seed(session);
    },
    [catalog],
  );

  const warmProjectSessionDbViewBoards = useCallback(
    (session: ProjectSessionDomain | ProjectSession) => {
      const projected =
        "tabs" in session
          ? session
          : presentWorkbenchSessionDomainWithScene(session, catalog.resolveScene(session));
      for (const target of listSessionDbViewTargets(projected)) {
        void ensureFreshDatabaseViewBoard(target.projectId, target.databaseViewId).catch(
          () => undefined,
        );
      }
    },
    [catalog],
  );

  const prefetchSidebarSession = useCallback(
    (item: CodexSidebarThreadItem) => {
      if (item.disabled) return;

      const session = item.sessionId
        ? (knownSessions.find((candidate) => candidate.id === item.sessionId) ?? null)
        : (knownSessions.find((candidate) => candidate.thread?.threadId === item.threadId) ?? null);
      const sessionId = item.sessionId ?? session?.id ?? null;
      if (!sessionId) return;
      const runtimeThreadId = session?.executionRef?.threadId;
      if (runtimeThreadId)
        prefetchAgentRuntimeConversation({ sessionId, threadId: runtimeThreadId });

      void catalog
        .prefetch(sessionId)
        .then((detail) => {
          if (detail) warmProjectSessionDbViewBoards(detail);
        })
        .catch(() => undefined);
    },
    [catalog, knownSessions, warmProjectSessionDbViewBoards],
  );

  useEffect(() => {
    if (!catalog.active) return;
    warmProjectSessionDbViewBoards(catalog.active.domain);
  }, [catalog.active, warmProjectSessionDbViewBoards]);

  const resolveForkLocalEnvironmentConfigPath = useCallback(
    async (workspaceRoot: string | null | undefined, hostId = "local"): Promise<string | null> => {
      return await loadLocalEnvironmentConfigSelection({
        workspaceRoot,
        selectionsByWorkspace: readLocalEnvironmentSelections(),
        loadCandidates: async (resolvedWorkspaceRoot) =>
          await listWorktreeEnvironmentConfigsForWorkspace(hostId, resolvedWorkspaceRoot),
      });
    },
    [],
  );

  const selectProject = useCallback(
    (projectId: string) => {
      const focus = beginWorkbenchFocus();
      workbenchWindow.selectProject(projectId);
      workbenchWindow.landOnScene("composer", focus);
      ensureProjectExpanded(projectId);
    },
    [ensureProjectExpanded, workbenchWindow],
  );

  const selectSession = useCallback(
    (session: ProjectSessionDomain | ProjectSession, placement?: WorkbenchSessionPlacement) => {
      const catalogPresentation = catalog.findById(session.id);
      const domainSession = catalogPresentation?.domain ?? session;
      const targetSession = catalogPresentation
        ? presentWorkbenchSession(catalogPresentation)
        : presentWorkbenchSessionDomainWithScene(
            domainSession,
            catalog.resolveScene(domainSession),
          );
      warmProjectSessionDbViewBoards(targetSession);

      catalog.select(domainSession, placement);
      if (targetSession.projectId !== null) {
        ensureProjectExpanded(targetSession.projectId);
      }

      if (!targetSession.unread) return;
      const thread = targetSession.thread;
      if (thread && isCodexAgentBackendBinding(thread.backendBinding)) {
        void codexControl.markConversationAsRead(thread.threadId).catch(() => undefined);
        return;
      }
      void catalog
        .markUnread(domainSession, false)
        .then((updated) => {
          if (!updated) return;
          mergeSessionInState(updated);
        })
        .catch(() => undefined);
    },
    [
      catalog,
      codexControl,
      ensureProjectExpanded,
      mergeSessionInState,
      warmProjectSessionDbViewBoards,
    ],
  );

  const toggleSessionPin = useCallback(
    async (session: ProjectSessionDomain) => {
      const nextPinned = !session.pinned;
      if (session.thread && isCodexAgentBackendBinding(session.thread.backendBinding)) {
        try {
          await setSidebarThreadPinned(session.thread.threadId, nextPinned);
          const updatedSessions = await refreshProjectSessions(session.projectId);
          const updatedSession = updatedSessions.find((candidate) => candidate.id === session.id);
          if (updatedSession) mergeSessionInState(updatedSession);
        } catch {
          reportChatPinError(nextPinned);
        }
        return;
      }

      try {
        await catalog.setPinned(session, nextPinned);
      } catch {
        reportChatPinError(nextPinned);
      }
    },
    [catalog, mergeSessionInState, refreshProjectSessions, setSidebarThreadPinned],
  );

  const toggleSidebarThreadPinned = useCallback(
    async (item: CodexSidebarThreadItem) => {
      if (item.disabled) return;
      const nextPinned = !item.pinned;
      const session = item.sessionId
        ? (knownSessions.find((candidate) => candidate.id === item.sessionId) ?? null)
        : null;
      try {
        if (item.kind === "pending-worktree") {
          if (!item.pendingWorktreeId) return;
          await setPendingWorktreePinned(item.hostId, item.pendingWorktreeId, nextPinned);
          return;
        }
        const authority = resolveSidebarThreadMutationAuthority(item);
        if (authority.kind === "unavailable") return;
        if (authority.kind === "workspace") {
          if (session) {
            const updated = await catalog.setPinned(session, nextPinned);
            if (updated) mergeSessionInState(updated);
            return;
          }
          await workspaceSessionCommands.setPinned(authority.sessionId, { pinned: nextPinned });
          return;
        }
        await setSidebarThreadPinned(item.threadId, nextPinned);
        if (!session) return;
        const refreshed = await refreshProjectSessions(session.projectId);
        const updatedSession = refreshed.find((candidate) => candidate.id === session.id);
        if (updatedSession) mergeSessionInState(updatedSession);
      } catch {
        reportChatPinError(nextPinned);
      }
    },
    [catalog, knownSessions, mergeSessionInState, refreshProjectSessions, setSidebarThreadPinned],
  );

  const selectSessionAndFocus = useCallback(
    (session: ProjectSessionDomain | ProjectSession, focus = beginWorkbenchFocus()) => {
      chooseSession({
        sessionId: session.id,
        location: () => workbenchWindow.read().windowState.location,
        show: () => {
          selectSession(session);
          workbenchWindow.landOnScene("composer", focus);
        },
      });
    },
    [selectSession, workbenchWindow],
  );

  const { holdPlace } = workbenchWindow;

  const selectSidebarThread = useCallback(
    async (item: CodexSidebarThreadItem) => {
      if (item.disabled) return;
      const focus = beginWorkbenchFocus();
      if (item.kind === "pending-worktree") {
        setSettingsPath(null);
        setLocalEnvironmentSettingsInitial(null);
        setAutomationsPath(null);
        setPendingWorktreeClientThreadId(item.threadId);
        return;
      }
      const existingSession = item.sessionId
        ? (knownSessions.find((candidate) => candidate.id === item.sessionId) ?? null)
        : (knownSessions.find((candidate) => candidate.thread?.threadId === item.threadId) ?? null);
      if (existingSession) {
        selectSessionAndFocus(existingSession, focus);
        return;
      }

      const isSourceCurrent = holdPlace();
      try {
        const ensured = await catalog.ensureThreadSession(item.threadId);
        if (!ensured) {
          toast.info(
            getIntl().formatMessage({
              id: "workbench.useWorkbenchSidebarController.chatUnavailable",
              defaultMessage: "That chat is not available",
            }),
            {
              id: `thread-open-unavailable-${item.threadId}`,
            },
          );
          return;
        }
        if (isSourceCurrent()) selectSessionAndFocus(ensured, focus);
      } catch {
        toast.danger(
          getIntl().formatMessage({
            id: "workbench.useWorkbenchSidebarController.openFailed",
            defaultMessage: "Failed to open chat",
          }),
        );
      }
    },
    [
      catalog,
      holdPlace,
      knownSessions,
      selectSessionAndFocus,
      setAutomationsPath,
      setLocalEnvironmentSettingsInitial,
      setPendingWorktreeClientThreadId,
      setSettingsPath,
    ],
  );

  const openRenameSessionDialog = useCallback(
    (session: ProjectSessionDomain, returnToComposer = false) => {
      // Core leaves a shared chat's title to its owner or a Space Owner.
      if (!session.canManage) return;
      openModal(appHandle, RenameChatDialog, {
        initialValue: session.displayTitle,
        returnToComposer,
        onSave: (title) => {
          void catalog.rename(session, title).catch(() => {
            toast.danger(
              getIntl().formatMessage({
                id: "workbench.useWorkbenchSidebarController.renameFailed",
                defaultMessage: "Failed to rename chat",
              }),
            );
          });
        },
      });
    },
    [appHandle, catalog],
  );

  const handleSessionTitleDoubleClick = useCallback(
    (session: ProjectSessionDomain, event: ReactMouseEvent<HTMLElement>) => {
      if (event.defaultPrevented) return;
      if (activeSessionId !== session.id) return;
      if (!(event.target instanceof Element)) return;
      if (!event.target.closest("[data-thread-title]")) return;

      const pointerCancelEvent =
        typeof PointerEvent === "function"
          ? new PointerEvent("pointercancel", { bubbles: true, cancelable: true })
          : new Event("pointercancel", { bubbles: true, cancelable: true });
      event.currentTarget.dispatchEvent(pointerCancelEvent);
      openRenameSessionDialog(session);
    },
    [activeSessionId, openRenameSessionDialog],
  );

  const handlePendingWorktreeTitleDoubleClick = useCallback(
    (item: CodexSidebarThreadItem, event: ReactMouseEvent<HTMLElement>) => {
      if (event.defaultPrevented || item.kind !== "pending-worktree") return;
      openModal(appHandle, RenameChatDialog, {
        initialValue: item.title,
        requireNonEmpty: true,
        onSave: (label) => {
          if (!item.pendingWorktreeId) return;
          void renamePendingWorktree(item.hostId, item.pendingWorktreeId, label).catch(() => {
            toast.danger(
              getIntl().formatMessage({
                id: "workbench.useWorkbenchSidebarController.renameTaskFailed",
                defaultMessage: "Failed to rename task",
              }),
            );
          });
        },
      });
    },
    [appHandle],
  );

  const archiveSessionQuietly = async (session: ProjectSessionDomain): Promise<boolean> => {
    const focus = beginWorkbenchFocus();
    try {
      const refreshedPresentations = await catalog.archive(session);
      await runWithCleanup(
        async () => {
          await refreshSidebarThreadSnapshot();
          if (activeSessionId === session.id) {
            const sessions = refreshedPresentations.map(presentWorkbenchSession);
            const fallbackSession =
              sessions[0] ?? (session.projectId === null ? (activeSessions[0] ?? null) : null);
            if (fallbackSession) {
              selectSessionAndFocus(fallbackSession, focus);
            } else {
              workbenchWindow.selectProject(session.projectId);
              workbenchWindow.landOnScene("composer", focus);
            }
          }
        },
        {
          cleanup: async () => {
            panelController.pruneSession(session.id);
            await documentSessionRegistry.disposeProjectSession(session.id);
          },
        },
      );
      return true;
    } catch {
      return false;
    }
  };

  const archiveSession = (session: ProjectSessionDomain): Promise<boolean> => {
    if (!session.canManage) return Promise.resolve(false);
    const wasActive = activeSessionId === session.id;
    return archiveChatWithFeedback({
      chatId: session.id,
      archive: () => archiveSessionQuietly(session),
      restore: async () => {
        const focus = beginWorkbenchFocus();
        await catalog.unarchive(session);
        await refreshSidebarThreadSnapshot();
        if (wasActive) selectSessionAndFocus(session, focus);
      },
      viewArchivedChats: openArchivedChats,
    });
  };

  const resolveSidebarArchivePendingKeyForSession = useCallback(
    (session: ProjectSessionDomain) => {
      for (const [key, item] of sidebarThreadModel.threadItemsByKey) {
        if (item.sessionId === session.id) return key;
        if (session.thread && item.threadId === session.thread.threadId) return key;
      }
      return `local:session:${session.id}`;
    },
    [sidebarThreadModel.threadItemsByKey],
  );

  const archiveSessionWithSidebarPendingState = async (session: ProjectSessionDomain) => {
    const pendingKey = resolveSidebarArchivePendingKeyForSession(session);
    if (!beginArchive(pendingKey)) return;

    await runWithCleanup(() => archiveSession(session), {
      cleanup: () => {
        finishArchive(pendingKey);
      },
    });
  };

  const archiveSidebarThreadItem = async (
    item: CodexSidebarThreadItem,
    sessionOverride?: ProjectSessionDomain,
  ) => {
    if (item.disabled || !beginArchive(item.key)) return;

    await runWithCleanup(
      async () => {
        if (item.kind === "pending-worktree") {
          if (!item.pendingWorktreeId) return;
          await cancelPendingWorktree(item.hostId, item.pendingWorktreeId);
          if (item.threadId === pendingWorktreeClientThreadId) {
            closePendingWorktreeRoute();
          }
          return;
        }

        const session =
          sessionOverride ??
          (item.sessionId
            ? (knownSessions.find((candidate) => candidate.id === item.sessionId) ?? null)
            : (knownSessions.find((candidate) => candidate.thread?.threadId === item.threadId) ??
              null));
        if (session) {
          await archiveSession(session);
          return;
        }

        const authority = resolveSidebarThreadMutationAuthority(item);
        if (authority.kind === "unavailable") return;
        if (authority.kind === "workspace") {
          const { sessionId } = authority;
          await archiveChatWithFeedback({
            chatId: sessionId,
            archive: async () => {
              await workspaceSessionCommands.archive(sessionId);
              return true;
            },
            restore: async () => {
              await workspaceSessionCommands.unarchive(sessionId);
            },
            viewArchivedChats: openArchivedChats,
          });
          return;
        }

        const { threadId } = item;
        await archiveChatWithFeedback({
          chatId: threadId,
          archive: async () => {
            const archived = await archiveWorkbenchThread(threadId);
            await refreshSidebarThreadSnapshot();
            return archived;
          },
          restore: async () => {
            await unarchiveChat(threadId);
            await refreshSidebarThreadSnapshot();
          },
          viewArchivedChats: openArchivedChats,
        });
      },
      {
        cleanup: () => {
          finishArchive(item.key);
        },
        onError: () => {
          toast.danger(
            getIntl().formatMessage({
              id: "workbench.useWorkbenchSidebarController.cancelSetupFailed",
              defaultMessage: "Failed to cancel worktree setup",
            }),
          );
        },
      },
    );
  };

  const archiveSidebarThreadItemQuiet = async (item: CodexSidebarThreadItem): Promise<boolean> => {
    if (item.disabled || item.kind === "pending-worktree") return false;
    if (!beginArchive(item.key)) return false;

    return await runWithCleanup(
      async () => {
        const session = item.sessionId
          ? (knownSessions.find((candidate) => candidate.id === item.sessionId) ?? null)
          : (knownSessions.find((candidate) => candidate.thread?.threadId === item.threadId) ??
            null);
        if (session) {
          return await archiveSessionQuietly(session);
        }

        const authority = resolveSidebarThreadMutationAuthority(item);
        if (authority.kind === "unavailable") return false;
        if (authority.kind === "workspace") {
          await workspaceSessionCommands.archive(authority.sessionId);
          return true;
        }

        await archiveWorkbenchThread(item.threadId);
        return true;
      },
      {
        cleanup: () => {
          finishArchive(item.key);
        },
        onError: () => {
          return false;
        },
      },
    );
  };

  const markSidebarThreadItemRead = useCallback(
    async (item: CodexSidebarThreadItem) => {
      const session = item.sessionId
        ? (knownSessions.find((candidate) => candidate.id === item.sessionId) ?? null)
        : (knownSessions.find((candidate) => candidate.thread?.threadId === item.threadId) ?? null);
      if (session?.thread && isCodexAgentBackendBinding(session.thread.backendBinding)) {
        await codexControl.markConversationAsRead(session.thread.threadId);
        mergeSessionInState({ ...session, unread: false });
        return;
      }
      if (session) {
        const updated = await catalog.markUnread(session, false);
        if (updated) mergeSessionInState(updated);
        return;
      }
      const authority = resolveSidebarThreadMutationAuthority(item);
      if (authority.kind === "unavailable") return;
      if (authority.kind === "workspace") {
        await workspaceSessionCommands.markUnread(authority.sessionId, { unread: false });
        return;
      }
      await codexControl.markConversationAsRead(item.threadId);
    },
    [catalog, codexControl, knownSessions, mergeSessionInState],
  );

  const toggleSessionUnread = useCallback(
    async (session: ProjectSessionDomain) => {
      const hasUnreadTurn = !session.unread;
      await runWithCleanup(
        async () => {
          if (session.thread && isCodexAgentBackendBinding(session.thread.backendBinding)) {
            if (hasUnreadTurn) {
              await codexControl.markConversationAsUnread(session.thread.threadId);
            } else {
              await codexControl.markConversationAsRead(session.thread.threadId);
            }
            mergeSessionInState({ ...session, unread: hasUnreadTurn });
            return;
          }
          const updated = await catalog.markUnread(session, hasUnreadTurn);
          if (updated) mergeSessionInState(updated);
        },
        {
          onError: () => {
            toast.danger(
              hasUnreadTurn
                ? getIntl().formatMessage({
                    id: "workbench.useWorkbenchSidebarController.markUnreadFailed",
                    defaultMessage: "Failed to mark chat unread",
                  })
                : getIntl().formatMessage({
                    id: "workbench.useWorkbenchSidebarController.markReadFailed",
                    defaultMessage: "Failed to mark chat read",
                  }),
            );
          },
        },
      );
    },
    [catalog, codexControl, mergeSessionInState],
  );

  /** The chats the sidebar lists, top to bottom; keyboard travel reads them where it runs. */
  const visibleChatsRef = useRef<readonly SidebarVisibleChat[]>([]);
  const reportVisibleChats = useCallback((chats: readonly SidebarVisibleChat[]) => {
    visibleChatsRef.current = chats;
  }, []);

  const openChatById = useCallback(
    async (sessionId: string | null, focus: WorkbenchFocusAttempt = beginWorkbenchFocus()) => {
      if (!sessionId) return;
      const session =
        catalog.findById(sessionId)?.domain ??
        (await catalog.prefetch(sessionId).catch(() => null));
      if (session && !session.archived) selectSessionAndFocus(session, focus);
    },
    [catalog, selectSessionAndFocus],
  );

  /** Moves to the neighbouring chat in the sidebar's order. */
  const stepChat = useCallback(
    (direction: "next" | "previous") =>
      openChatById(
        stepSidebarChat(
          visibleChatsRef.current.map((chat) => chat.sessionId),
          readChosenSessionId() ?? activeSessionId,
          direction,
        ),
      ),
    [activeSessionId, openChatById],
  );

  /** Moves to the next chat that asks something of its reader, wrapping past the end. */
  const openNextChatNeedingReader = useCallback(
    () =>
      openChatById(
        resolveNextChatNeedingReader(
          visibleChatsRef.current.map((chat) => ({
            id: chat.sessionId,
            needsReader: chat.needsReader,
          })),
          readChosenSessionId() ?? activeSessionId,
        ),
      ),
    [activeSessionId, openChatById],
  );

  /**
   * Settles a chat for its reader, or reopens it. Settling the chat on screen moves on to the
   * one that takes its place, so a person works down their open chats without reaching for the
   * sidebar. Undo puts the chat back exactly where it was.
   */
  // One Settle for one chat or many: the chat on screen hands over to the first one below it
  // that stays, and one Undo reopens exactly the chats that settled.
  const settleSessions = useCallback(
    async (sessions: readonly ProjectSessionDomain[]) => {
      const focus = beginWorkbenchFocus();
      const targets = sessions.filter((session) => !session.archived && session.settledAt == null);
      if (targets.length === 0) return;
      const ids = new Set(targets.map((session) => session.id));
      const listed = visibleChatsRef.current.map((chat) => chat.sessionId);
      const successor =
        activeSessionId && ids.has(activeSessionId)
          ? resolveChatAfterLeaving(
              listed.filter((id) => id === activeSessionId || !ids.has(id)),
              activeSessionId,
            )
          : null;
      const setSettled = async (sessionIds: readonly string[], settled: boolean) => {
        const changed = await catalog.setSettled(sessionIds, settled);
        await refreshSidebarThreadSnapshot();
        return changed;
      };
      let changed: readonly string[];
      try {
        changed = await setSettled([...ids], true);
      } catch {
        toast.danger(
          getIntl().formatMessage(
            {
              id: "workbench.useWorkbenchSidebarController.settleFailed",
              defaultMessage:
                "{count, plural, one {Failed to settle chat} other {Failed to settle chats}}",
            },
            { count: ids.size },
          ),
        );
        return;
      }
      if (changed.length === 0) return;
      void openChatById(successor, focus);
      toast.info(
        getIntl().formatMessage(
          {
            id: "workbench.useWorkbenchSidebarController.settled",
            defaultMessage: "{count, plural, one {Settled} other {Settled # chats}}",
          },
          { count: changed.length },
        ),
        {
          id: `settled-chats-${changed.join(",")}`,
          action: {
            label: getIntl().formatMessage({
              id: "workbench.useWorkbenchSidebarController.undo",
              defaultMessage: "Undo",
            }),
            onClick: () => {
              const undoFocus = beginWorkbenchFocus();
              void setSettled(changed, false)
                .then(() => {
                  const active = targets.find((session) => session.id === activeSessionId);
                  if (active && successor) selectSessionAndFocus(active, undoFocus);
                })
                .catch(() =>
                  toast.danger(
                    getIntl().formatMessage({
                      id: "workbench.useWorkbenchSidebarController.reopenFailed",
                      defaultMessage: "Failed to reopen chat",
                    }),
                  ),
                );
            },
          },
        },
      );
    },
    [activeSessionId, catalog, openChatById, refreshSidebarThreadSnapshot, selectSessionAndFocus],
  );

  const toggleSessionSettled = useCallback(
    async (session: ProjectSessionDomain) => {
      if (session.archived) return;
      if (session.settledAt == null) {
        const listed = visibleChatsRef.current.find((chat) => chat.sessionId === session.id);
        if (listed?.waitsOnReader) {
          toast.info(
            getIntl().formatMessage({
              id: "workbench.useWorkbenchSidebarController.settleWaitsOnReader",
              defaultMessage: "Answer this chat before settling it",
            }),
          );
          return;
        }
        await settleSessions([session]);
        return;
      }
      try {
        await catalog.setSettled([session.id], false);
        await refreshSidebarThreadSnapshot();
      } catch {
        toast.danger(
          getIntl().formatMessage({
            id: "workbench.useWorkbenchSidebarController.reopenFailed",
            defaultMessage: "Failed to reopen chat",
          }),
        );
      }
    },
    [catalog, refreshSidebarThreadSnapshot, settleSessions],
  );

  // Accepting the work a chat's Page waits on settles that chat, so the reader moves on. The
  // accept waits out its Undo window first; see page-accept-undo.
  const acceptSessionWork = useCallback(
    (session: ProjectSessionDomain) => {
      const turn = session.pageTurn;
      if (turn?.reason !== "review") return;
      const successor =
        activeSessionId === session.id
          ? resolveChatAfterLeaving(
              visibleChatsRef.current.map((chat) => chat.sessionId),
              session.id,
            )
          : null;
      acceptReviewWithUndo(turn, { queryClient });
      void openChatById(successor);
    },
    [activeSessionId, openChatById, queryClient],
  );

  const setSessionSnooze = useCallback(
    async (session: ProjectSessionDomain, snoozedUntil: string | null) => {
      const focus = beginWorkbenchFocus();
      const previous = session.snoozedUntil;
      // Snoozing the chat on screen sets it aside, so the reader moves on as Settle does.
      const successor =
        snoozedUntil && activeSessionId === session.id
          ? resolveChatAfterLeaving(
              visibleChatsRef.current.map((chat) => chat.sessionId),
              session.id,
            )
          : null;
      const apply = async (next: string | null) => {
        const updated = await catalog.setSnooze(session, next);
        if (updated) mergeSessionInState(updated);
      };
      try {
        await apply(snoozedUntil);
        if (!snoozedUntil) return;
        void openChatById(successor, focus);
        toast.success(formatChatSnoozeConfirmation(snoozedUntil, new Date()), {
          id: `snoozed-chat-${session.id}`,
          action: {
            label: getIntl().formatMessage({
              id: "workbench.useWorkbenchSidebarController.undo",
              defaultMessage: "Undo",
            }),
            onClick: () => {
              const undoFocus = beginWorkbenchFocus();
              void apply(previous)
                .then(() => {
                  if (successor) selectSessionAndFocus(session, undoFocus);
                })
                .catch(() =>
                  toast.danger(
                    getIntl().formatMessage({
                      id: "workbench.useWorkbenchSidebarController.wakeFailed",
                      defaultMessage: "Failed to wake chat",
                    }),
                  ),
                );
            },
          },
        });
      } catch {
        toast.danger(
          snoozedUntil
            ? getIntl().formatMessage({
                id: "workbench.useWorkbenchSidebarController.snoozeFailed",
                defaultMessage: "Failed to snooze chat",
              })
            : getIntl().formatMessage({
                id: "workbench.useWorkbenchSidebarController.wakeFailed",
                defaultMessage: "Failed to wake chat",
              }),
        );
      }
    },
    [activeSessionId, catalog, mergeSessionInState, openChatById, selectSessionAndFocus],
  );

  const copySessionText = useCallback(
    async (text: string, successMessage: string, errorMessage: string) => {
      const copied = await writeTextToClipboard(text);
      if (copied) {
        toast.success(successMessage);
        return;
      }
      toast.danger(errorMessage);
    },
    [],
  );

  /** Native location is Core metadata; Runtime location is read once from its execution owner. */
  const readSessionLocation = useCallback(
    async (session: ProjectSessionDomain): Promise<SessionExecutionLocation | null> => {
      const execution = resolveSessionExecution(session);
      if (execution.kind !== "runtime") return resolveSessionExecutionLocation(execution, null);
      // A hosted chat runs where its Space host keeps it, which this computer cannot read.
      if (isHostedChat()) return null;
      try {
        return runtimeExecutionLocation(
          await queryClient.fetchQuery(threadExecutionLocationQueryOptions(execution.rootThreadId)),
        );
      } catch {
        return null;
      }
    },
    [queryClient],
  );

  const forkSession = useCallback(
    async (
      session: ProjectSessionDomain,
      input: { readonly target: ProjectSessionForkTarget; readonly sourceThreadId?: string },
    ): Promise<void> => {
      const execution = resolveSessionExecution(session);
      const availability = resolveSessionForkAvailability(execution);
      if (!availability.available) throw new Error(availability.reason);
      const isSourceCurrent = holdPlace();
      const sourceThreadId = input.sourceThreadId ?? availability.source.threadId;
      let localEnvironmentConfigPath: string | null = null;
      // A hosted chat's worktree is set up on its Space host, never from this computer's settings.
      if (input.target === "newWorktree" && !isHostedChat()) {
        const sourceCwd =
          execution.kind === "runtime" && sourceThreadId !== execution.rootThreadId
            ? (
                await agentRuntimeRuntime.inspect({
                  sessionId: session.id,
                  threadId: sourceThreadId,
                })
              ).thread.worktreePath
            : (await readSessionLocation(session))?.cwd;
        localEnvironmentConfigPath = await resolveForkLocalEnvironmentConfigPath(
          sourceCwd,
          execution.kind === "native" ? execution.hostId : "local",
        );
      }
      const result = await catalog.fork(session, {
        target: input.target,
        sourceThreadId,
        ...(input.target === "newWorktree" ? { localEnvironmentConfigPath } : {}),
      });
      if (!isSourceCurrent()) return;
      if ("pendingWorktreeId" in result) {
        setPendingWorktreeClientThreadId(result.clientThreadId);
        return;
      }
      closePendingWorktreeRoute();
      selectSession(result.session);
    },
    [
      catalog,
      closePendingWorktreeRoute,
      holdPlace,
      readSessionLocation,
      resolveForkLocalEnvironmentConfigPath,
      selectSession,
      setPendingWorktreeClientThreadId,
    ],
  );

  const handleSessionContextMenuAction = async (
    session: ProjectSessionDomain,
    actionId: string,
  ) => {
    const nextHomeScope = applyHomeScopeMenuAction(
      homeScope,
      session.projectId,
      actionId,
      everyHomeMember,
    );
    if (nextHomeScope) {
      onHomeScopeChange(nextHomeScope);
      return;
    }
    if (
      actionId === SESSION_CONTEXT_MENU_ACTION_IDS.fork ||
      actionId === SESSION_CONTEXT_MENU_ACTION_IDS.forkInNewWorktree
    ) {
      const target =
        actionId === SESSION_CONTEXT_MENU_ACTION_IDS.forkInNewWorktree ? "newWorktree" : "local";
      const availability = resolveSessionForkAvailability(resolveSessionExecution(session));
      const forkNow = () => forkSession(session, { target });
      // A chat that cannot fork says why at once, without first showing progress.
      const fork = availability.available
        ? () => forkChatWithFeedback(availability.source.threadId, forkNow)
        : forkNow;
      try {
        await fork();
      } catch (error) {
        toast.danger(
          getIntl().formatMessage({
            id: "workbench.useWorkbenchSidebarController.forkFailed",
            defaultMessage: "Couldn’t fork chat",
          }),
          {
            description: getIntl().formatMessage(
              {
                id: "workbench.useWorkbenchSidebarController.forkFailedDetail",
                defaultMessage: "{title}: {reason}",
              },
              {
                title: presentSessionTitle(session),
                reason: error instanceof Error ? error.message : String(error),
              },
            ),
          },
        );
      }
      return;
    }
    const moveTargetSectionId = readSessionMoveToSectionActionId(actionId);
    if (moveTargetSectionId) {
      await workspaceSidebarCommands.moveItem({
        item: { kind: "session", sessionId: session.id },
        sectionId: moveTargetSectionId,
        placement: { kind: "end" },
      });
      await queryClient.invalidateQueries({ queryKey: SIDEBAR_SECTIONS_QUERY_KEY });
      return;
    }
    if (actionId === SESSION_CONTEXT_MENU_ACTION_IDS.newSection) {
      openModal(appHandle, SidebarSectionNameDialog, {
        title: defineMessage({
          id: "workbench.useWorkbenchSidebarController.newSection",
          defaultMessage: "New section",
        }),
        description: defineMessage({
          id: "workbench.useWorkbenchSidebarController.newSectionDescription",
          defaultMessage: "Create a section and move this chat into it.",
        }),
        allowEmpty: true,
        onSave: async (name) => {
          await workspaceSidebarCommands.create({
            name,
            initialItem: { kind: "session", sessionId: session.id },
          });
          await queryClient.invalidateQueries({ queryKey: SIDEBAR_SECTIONS_QUERY_KEY });
        },
      });
      return;
    }
    if (actionId === SESSION_CONTEXT_MENU_ACTION_IDS.removeFromSection) {
      await workspaceSidebarCommands.moveItem({
        item: { kind: "session", sessionId: session.id },
        sectionId: null,
        placement: { kind: "end" },
      });
      await queryClient.invalidateQueries({ queryKey: SIDEBAR_SECTIONS_QUERY_KEY });
      return;
    }
    const moveTargetProjectId = readSessionMoveToProjectActionId(actionId);
    if (moveTargetProjectId || actionId === SESSION_CONTEXT_MENU_ACTION_IDS.removeFromProject) {
      const move = resolveSessionProjectMove(session);
      if (move?.kind === "runtime") {
        await moveChatToProject({
          sessionId: move.sessionId,
          from: session.projectId,
          to: moveTargetProjectId,
          refresh: catalog.refresh,
        }).catch(() => {
          toast.danger(
            getIntl().formatMessage({
              id: "workbench.useWorkbenchSidebarController.moveFailed",
              defaultMessage: "Couldn’t move chat",
            }),
          );
        });
        return;
      }
      if (move?.kind !== "codex-thread") return;
      const containers = resolveSessionProjectMoveContainers(session, moveTargetProjectId);
      await moveSidebarThreadInputForSidebar({
        hostId: "local",
        threadId: move.threadId,
        ...containers,
        beforeThreadId: null,
      });
      return;
    }
    if (actionId === SESSION_CONTEXT_MENU_ACTION_IDS.togglePin) {
      await toggleSessionPin(session);
      return;
    }
    if (actionId === SESSION_CONTEXT_MENU_ACTION_IDS.rename) {
      openRenameSessionDialog(session, true);
      return;
    }
    if (actionId === SESSION_CONTEXT_MENU_ACTION_IDS.archive) {
      await archiveSessionWithSidebarPendingState(session);
      return;
    }
    if (actionId === SESSION_CONTEXT_MENU_ACTION_IDS.markUnread) {
      await toggleSessionUnread(session);
      return;
    }
    if (actionId === SESSION_CONTEXT_MENU_ACTION_IDS.toggleSettled) {
      await toggleSessionSettled(session);
      return;
    }
    if (actionId === SESSION_CONTEXT_MENU_ACTION_IDS.wake) {
      await setSessionSnooze(session, null);
      return;
    }
    const snoozedUntil = readSessionSnoozedUntilActionId(actionId);
    if (snoozedUntil) {
      await setSessionSnooze(session, snoozedUntil);
      return;
    }
    if (actionId === SESSION_CONTEXT_MENU_ACTION_IDS.copyWorkingDirectory) {
      await copySessionText(
        (await readSessionLocation(session))?.cwd ?? "",
        getIntl().formatMessage({
          id: "workbench.useWorkbenchSidebarController.directoryCopied",
          defaultMessage: "Copied working directory",
        }),
        getIntl().formatMessage({
          id: "workbench.useWorkbenchSidebarController.copyDirectoryFailed",
          defaultMessage: "Failed to copy working directory",
        }),
      );
      return;
    }
    if (actionId === SESSION_CONTEXT_MENU_ACTION_IDS.copyDeeplink) {
      await copySessionText(
        buildSessionDeepLink({ sessionId: session.id }),
        getIntl().formatMessage({
          id: "workbench.useWorkbenchSidebarController.deeplinkCopied",
          defaultMessage: "Copied deeplink",
        }),
        getIntl().formatMessage({
          id: "workbench.useWorkbenchSidebarController.copyDeeplinkFailed",
          defaultMessage: "Failed to copy deeplink",
        }),
      );
      return;
    }
    if (actionId === SESSION_CONTEXT_MENU_ACTION_IDS.copyConversationMarkdown) {
      await copySessionConversationMarkdown(
        session,
        session.displayTitle || session.noThreadFallbackTitle,
        (await readSessionLocation(session))?.cwd ?? null,
      );
      return;
    }
    const openerId = readSessionOpenInActionId(actionId);
    if (openerId) {
      if (!FILE_LINK_OPENER_OPTIONS.some((option) => option.id === openerId)) return;
      const cwd = (await readSessionLocation(session))?.cwd;
      if (!cwd) return;
      const opened = await openFileLink({ path: cwd }, openerId);
      if (!opened)
        toast.danger(
          getIntl().formatMessage({
            id: "workbench.useWorkbenchSidebarController.openDirectoryFailed",
            defaultMessage: "Failed to open working directory",
          }),
        );
      return;
    }
    if (actionId === SESSION_CONTEXT_MENU_ACTION_IDS.openInNewWindow) {
      const presentation = catalog.findById(session.id);
      const projectedSession = presentation
        ? presentWorkbenchSession(presentation)
        : presentWorkbenchSessionDomainWithScene(session, catalog.resolveScene(session));
      await onOpenProjectSessionInNewWindow?.(projectedSession);
    }
  };

  const openSessionContextMenu = async (
    session: ProjectSessionDomain,
    event: ReactMouseEvent<HTMLElement>,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const [sections, directSectionId, availableOpeners, location] = await Promise.all([
      listAllSidebarSections().catch(() => []),
      readSidebarSectionItemPlacement({
        kind: "session",
        sessionId: session.id,
      }).catch(() => null),
      listAvailableFileLinkOpeners().catch(() => []),
      readSessionLocation(session),
    ]);
    const customSections = sections.filter(
      (section) => section.kind === "custom" && section.lifecycle === "active",
    );
    const preferredOpener = readFileLinkOpener();
    const discoveredOpeners = Array.isArray(availableOpeners) ? availableOpeners : [];
    const openInIds = discoveredOpeners.includes(preferredOpener)
      ? [preferredOpener, ...discoveredOpeners.filter((id) => id !== preferredOpener)]
      : discoveredOpeners;
    const openInTargets = openInIds.flatMap((id) => {
      const option = FILE_LINK_OPENER_OPTIONS.find((candidate) => candidate.id === id);
      if (!option) return [];
      const message = FILE_LINK_OPENER_LABEL_MESSAGES[option.id];
      return [
        {
          id: option.id,
          label: message ? getIntl().formatMessage(message) : option.label,
          iconUrl: FILE_LINK_OPENER_ICON_URLS[option.id],
        },
      ];
    });
    const execution = resolveSessionExecution(session);
    const repository =
      execution.kind === "runtime" && location?.cwd
        ? await queryClient
            .fetchQuery(gitRepositoryIdentityQueryOptions(location.cwd))
            .catch(() => null)
        : null;
    const items = buildSessionContextMenuItems({
      session,
      scopeItems: buildHomeScopeMenuItems(homeScope, session.projectId, "chat", everyHomeMember),
      projects,
      sections: customSections,
      directSectionId,
      openInTargets,
      location,
      forkDestinations: sessionForkDestinations({
        isWorktree: Boolean(location?.managedWorktreePath),
        canCreateWorktree: repository !== null,
      }),
    });

    beginContextMenu(session.id);
    await runWithCleanup(
      async () => {
        const selectedId = await showNativeContextMenu(items);
        if (!selectedId) return;
        await handleSessionContextMenuAction(session, selectedId);
      },
      {
        cleanup: () => {
          finishContextMenu();
        },
        onError: () => {
          toast.danger(
            getIntl().formatMessage({
              id: "workbench.useWorkbenchSidebarController.menuUnavailable",
              defaultMessage: "Native context menu is unavailable",
            }),
          );
        },
      },
    );
  };

  return {
    archiveSession,
    archiveSidebarThreadItem,
    archiveSidebarThreadItemQuiet,
    forkSession,
    handlePendingWorktreeTitleDoubleClick,
    handleSessionTitleDoubleClick,
    markSidebarThreadItemRead,
    moveSidebarThreadForSidebar,
    openRenameSessionDialog,
    openSessionContextMenu,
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
  };
}
