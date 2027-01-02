import { presentSessionTitle } from "@/lib/session-title-presentation";
import { prefetchAgentRuntimeConversation } from "../../features/local-conversation/agent-runtime-conversation-owner";
import type { HomeScope, HomeScopeMember } from "../../../shared/home-scope";
import { applyHomeScopeMenuAction, buildHomeScopeMenuItems } from "@/lib/home-scope-view";
import { getIntl, defineMessage } from "@/lib/i18n";
import { isHostedChat } from "@/lib/hosted-chat";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useCallback, useEffect, useRef, type MouseEvent as ReactMouseEvent } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { warmDatabaseView } from "@/lib/use-database-view-window";
import { openFileLink } from "@/lib/file-system-operations";
import { listWorktreeEnvironmentConfigsForWorkspace } from "@/lib/managed-worktree-runtime";
import {
  cancelPendingWorktree,
  renamePendingWorktree,
  setPendingWorktreePinned,
} from "@/lib/pending-worktree-runtime";
import {
  readSessionSidebarPlacements,
  SIDEBAR_SECTIONS_QUERY_KEY,
} from "@/lib/sidebar-sections-api";
import {
  archiveChat,
  moveChatToProject,
  moveChatToSection,
  moveRuntimeChat,
  setChatPinned,
  setChatUnread,
  unarchiveChat,
} from "@/lib/workspace-chat-actions";
import {
  createSection,
  readSectionPlaces,
  readShownSections,
} from "@/lib/workspace-section-actions";
import { readPresentedChat } from "@/lib/project-session-query-cache";
import {
  archiveWorkbenchThread,
  moveWorkbenchSidebarThread,
} from "@/lib/workbench-shell-operations";
import { unarchiveChat as unarchiveNativeChat } from "@/lib/workbench-settings-runtime";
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
import type { NativeContextMenuChoice } from "../../../shared/native-context-menu";
import { chooseFromNativeContextMenu } from "@/lib/native-context-menu";
import { requestComposerFocus } from "@/lib/composer-draft-intents";
import { acceptReviewWithUndo } from "@/lib/page-accept-undo";
import { toast } from "@/components/ui/toast";
import { openCustomSnooze, snoozePlaceAround } from "@/components/shared/snooze-menu";
import { formatChatSnoozeConfirmation } from "@/lib/chat-snooze";
import { useSnoozeOptions } from "@/lib/snooze-options";
import type { ChatSnoozeRequest } from "../../../shared/chat-snooze";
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
import type { ProjectSessionForkResult, ProjectSessionForkTarget } from "../../../shared/types";
import {
  isCodexSidebarThreadContainerId,
  readCodexSidebarThreadContainerLocation,
  type CodexSidebarThreadMovePlacement,
} from "../../../shared/codex-sidebar-thread-move";
import { RenameChatDialog } from "./rename-chat-dialog";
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
import {
  fileLinkOpenersQueryOptions,
  gitRepositoryIdentityQueryOptions,
} from "@/lib/query-options";
import { sessionForkDestinations } from "@/lib/session-fork";
import { agentRuntimeRuntime } from "@/lib/agent-runtime-runtime";
import { readFileLinkOpener } from "@/lib/file-link-opener-settings";
import { FILE_LINK_OPENER_ICON_URLS } from "@/lib/file-link-opener-icons";
import {
  FILE_LINK_OPENER_LABEL_MESSAGES,
  FILE_LINK_OPENER_OPTIONS,
} from "../../../shared/file-link-openers";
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

/** How long a chat's menu waits for a read that hovering the chat did not finish. */
const CONTEXT_MENU_READ_MS = 100;

function settledWithin<Value>(read: Promise<Value>, ms: number): Promise<Value | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    void read.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => resolve(null),
    );
  });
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

function reportReopenError(): void {
  toast.danger(
    getIntl().formatMessage({
      id: "workbench.useWorkbenchSidebarController.reopenFailed",
      defaultMessage: "Failed to reopen chat",
    }),
  );
}

function reportWakeError(): void {
  toast.danger(
    getIntl().formatMessage({
      id: "workbench.useWorkbenchSidebarController.wakeFailed",
      defaultMessage: "Failed to wake chat",
    }),
  );
}

function reportChatMoveError(): void {
  toast.danger(
    getIntl().formatMessage({
      id: "workbench.useWorkbenchSidebarController.moveFailed",
      defaultMessage: "Couldn’t move chat",
    }),
  );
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

/** The chat a sidebar row stands for, once the window knows it. */
function knownSessionOf(
  knownSessions: readonly ProjectSession[],
  item: CodexSidebarThreadItem,
): ProjectSession | null {
  return (
    knownSessions.find((candidate) =>
      item.sessionId
        ? candidate.id === item.sessionId
        : candidate.thread?.threadId === item.threadId,
    ) ?? null
  );
}

/** The sidebar row a chat has, or would have. */
function sidebarKeyOf(
  threadItemsByKey: CodexSidebarThreadSyncModel["threadItemsByKey"],
  session: ProjectSessionDomain,
): string {
  for (const [key, item] of threadItemsByKey) {
    if (item.sessionId === session.id) return key;
    if (session.thread && item.threadId === session.thread.threadId) return key;
  }
  return `local:session:${session.id}`;
}

/**
 * Owns the Sidebar Module's session catalog commands and native menu Adapter.
 *
 * The Shell supplies routing and storage ports; this hook owns all behavior
 * attached to Sidebar project/session/thread affordances.
 *
 * The callbacks of one render share its scope, so one that outlives the render keeps that
 * render's catalog and other callbacks alive. Two that change at different times would hold each
 * other's old renders for good. A callback that others here call must therefore change with the
 * catalog or never; data that changes on its own is looked up by a function outside the hook.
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
  const { threadItemsByKey } = sidebarThreadModel;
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
      const result = await moveWorkbenchSidebarThread({
        hostId: "local",
        threadId: drop.threadId,
        sourceContainerId: drop.sourceContainerId,
        targetContainerId: drop.targetContainerId,
        ...placement,
      });
      return {
        operationId: result.operationId,
        projectionRevision: result.projectionRevision,
      };
    },
    [],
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

  const warmProjectSessionDbViewBoards = useCallback(
    (session: ProjectSessionDomain | ProjectSession) => {
      const projected =
        "tabs" in session
          ? session
          : presentWorkbenchSessionDomainWithScene(session, catalog.resolveScene(session));
      for (const target of listSessionDbViewTargets(projected)) {
        void warmDatabaseView(target.projectId, target.databaseViewId).catch(() => undefined);
      }
    },
    [catalog],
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

  /** What a chat's menu says about where it runs and is filed, read ahead of the click and kept. */
  const readSessionMenuFacts = useCallback(
    async (session: ProjectSessionDomain) => {
      // A chat that has settled out of its Section's list is still filed there.
      const listedIn = readPresentedChat(queryClient, session.id)?.sectionId;
      const [availableOpeners, location, sectionId] = await Promise.all([
        queryClient
          .ensureQueryData({ ...fileLinkOpenersQueryOptions(), revalidateIfStale: true })
          .catch(() => []),
        readSessionLocation(session),
        listedIn === undefined
          ? readSessionSidebarPlacements([session.id]).then(
              ([placement]) => placement?.sectionId ?? null,
              () => null,
            )
          : listedIn,
      ]);
      const repository =
        resolveSessionExecution(session).kind === "runtime" && location?.cwd
          ? await queryClient
              .ensureQueryData({
                ...gitRepositoryIdentityQueryOptions(location.cwd),
                revalidateIfStale: true,
              })
              .catch(() => null)
          : null;
      return { availableOpeners, location, repository, sectionId };
    },
    [queryClient, readSessionLocation],
  );

  const prefetchSidebarSession = useCallback(
    (item: CodexSidebarThreadItem) => {
      if (item.disabled) return;

      const session = knownSessionOf(knownSessions, item);
      const sessionId = item.sessionId ?? session?.id ?? null;
      if (!sessionId) return;
      if (session) void readSessionMenuFacts(session);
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
    [catalog, knownSessions, readSessionMenuFacts, warmProjectSessionDbViewBoards],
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

  /** Codex keeps the read state of its conversations too, for its other clients. */
  const setSessionUnread = useCallback(
    async (session: ProjectSessionDomain, unread: boolean): Promise<void> => {
      const { thread } = session;
      const codexThreadId =
        thread && isCodexAgentBackendBinding(thread.backendBinding) ? thread.threadId : null;
      await catalog.markUnread(
        session,
        unread,
        codexThreadId === null
          ? undefined
          : () =>
              unread
                ? codexControl.markConversationAsUnread(codexThreadId)
                : codexControl.markConversationAsRead(codexThreadId),
      );
    },
    [catalog, codexControl],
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

      if (targetSession.unread) void setSessionUnread(targetSession, false).catch(() => undefined);
    },
    [catalog, ensureProjectExpanded, setSessionUnread, warmProjectSessionDbViewBoards],
  );

  const toggleSessionPin = useCallback(
    async (session: ProjectSessionDomain) => {
      const nextPinned = !session.pinned;
      try {
        await catalog.setPinned(session, nextPinned);
      } catch {
        reportChatPinError(nextPinned);
      }
    },
    [catalog],
  );

  const toggleSidebarThreadPinned = useCallback(
    async (item: CodexSidebarThreadItem) => {
      if (item.disabled) return;
      const nextPinned = !item.pinned;
      const sessionId = item.sessionId ?? knownSessionOf(knownSessions, item)?.id;
      try {
        if (item.kind === "pending-worktree") {
          if (!item.pendingWorktreeId) return;
          await setPendingWorktreePinned(item.hostId, item.pendingWorktreeId, nextPinned);
          return;
        }
        // Core pins the conversation along with its chat, whichever Agent runs it.
        if (sessionId) await setChatPinned(queryClient, sessionId, nextPinned);
        else await setSidebarThreadPinned(item.threadId, nextPinned);
      } catch {
        reportChatPinError(nextPinned);
      }
    },
    [knownSessions, queryClient, setSidebarThreadPinned],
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
      const existingSession = knownSessionOf(knownSessions, item);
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

  /** Takes the reader back to the chat a refused change left, unless they have gone elsewhere. */
  const returnToSession = useCallback(
    (
      session: ProjectSessionDomain,
      movedTo: { sessionId: string } | { projectId: string | null },
    ) => {
      const { location } = workbenchWindow.read().windowState;
      const stillThere =
        "sessionId" in movedTo
          ? location.kind === "session" && location.sessionId === movedTo.sessionId
          : location.kind === "project" && location.projectId === movedTo.projectId;
      if (stillThere) selectSessionAndFocus(session);
    },
    [selectSessionAndFocus, workbenchWindow],
  );

  /**
   * Moves on from an open chat that is leaving every list, to the first chat of its place that is
   * not leaving with it.
   */
  const leaveArchivedSession = (session: ProjectSessionDomain, leaving: ReadonlySet<string>) => {
    const focus = beginWorkbenchFocus();
    const collection =
      session.projectId === null
        ? catalog.projectlessCollection
        : catalog.collectionsByProject[session.projectId];
    const next =
      collection?.projections.find((candidate) => !leaving.has(candidate.id)) ??
      (session.projectId === null
        ? activeSessions.find((candidate) => !leaving.has(candidate.id))
        : undefined);
    if (next) {
      selectSessionAndFocus(next, focus);
      return { sessionId: next.id };
    }
    workbenchWindow.selectProject(session.projectId);
    workbenchWindow.landOnScene("composer", focus);
    return { projectId: session.projectId };
  };

  const archiveSessionQuietly = async (
    session: ProjectSessionDomain,
    leaving: ReadonlySet<string>,
  ): Promise<boolean> => {
    const archiving = catalog.archive(session);
    const movedTo = activeSessionId === session.id ? leaveArchivedSession(session, leaving) : null;
    try {
      await archiving;
    } catch {
      if (movedTo) returnToSession(session, movedTo);
      return false;
    }
    panelController.pruneSession(session.id);
    await documentSessionRegistry.disposeProjectSession(session.id).catch(() => undefined);
    return true;
  };

  const archiveSession = (session: ProjectSessionDomain): Promise<boolean> => {
    if (!session.canManage) return Promise.resolve(false);
    const wasActive = activeSessionId === session.id;
    const returnTo = readSectionPlaces(queryClient, [session.id]);
    return archiveChatWithFeedback({
      chatId: session.id,
      archive: () => archiveSessionQuietly(session, new Set([session.id])),
      restore: async () => {
        const focus = beginWorkbenchFocus();
        const restoring = catalog.unarchive(session, returnTo);
        if (wasActive) selectSessionAndFocus(session, focus);
        await restoring;
      },
      viewArchivedChats: openArchivedChats,
    });
  };

  const archiveSessionWithSidebarPendingState = async (session: ProjectSessionDomain) => {
    const pendingKey = sidebarKeyOf(threadItemsByKey, session);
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

        const session = sessionOverride ?? knownSessionOf(knownSessions, item);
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
              await archiveChat(queryClient, sessionId);
              return true;
            },
            restore: () => unarchiveChat(queryClient, sessionId),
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
            await unarchiveNativeChat(threadId);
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

  /** Archives one of the chats a person archives `together`, for a caller that reports them all. */
  const archiveSidebarThreadItemQuiet = async (
    item: CodexSidebarThreadItem,
    together: readonly CodexSidebarThreadItem[],
  ): Promise<boolean> => {
    if (item.disabled || item.kind === "pending-worktree") return false;
    if (!beginArchive(item.key)) return false;

    return await runWithCleanup(
      async () => {
        const session = knownSessionOf(knownSessions, item);
        if (session) {
          const leaving = new Set(
            together.flatMap(
              (other) => other.sessionId ?? knownSessionOf(knownSessions, other)?.id ?? [],
            ),
          );
          return await archiveSessionQuietly(session, leaving);
        }

        const authority = resolveSidebarThreadMutationAuthority(item);
        if (authority.kind === "unavailable") return false;
        if (authority.kind === "workspace") {
          await archiveChat(queryClient, authority.sessionId);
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
      const session = knownSessionOf(knownSessions, item);
      if (session) {
        await setSessionUnread(session, false);
        return;
      }
      const authority = resolveSidebarThreadMutationAuthority(item);
      if (authority.kind === "unavailable") return;
      if (authority.kind === "workspace") {
        await setChatUnread(queryClient, authority.sessionId, false);
        return;
      }
      await codexControl.markConversationAsRead(item.threadId);
    },
    [codexControl, knownSessions, queryClient, setSessionUnread],
  );

  const toggleSessionUnread = useCallback(
    async (session: ProjectSessionDomain) => {
      const unread = !session.unread;
      try {
        await setSessionUnread(session, unread);
      } catch {
        toast.danger(
          unread
            ? getIntl().formatMessage({
                id: "workbench.useWorkbenchSidebarController.markUnreadFailed",
                defaultMessage: "Failed to mark chat unread",
              })
            : getIntl().formatMessage({
                id: "workbench.useWorkbenchSidebarController.markReadFailed",
                defaultMessage: "Failed to mark chat read",
              }),
        );
      }
    },
    [setSessionUnread],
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
   * Settles chats for their reader. The chat on screen hands over to the first one below it that
   * stays, so a person works down their open chats without reaching for the sidebar, and one Undo
   * reopens exactly the chats that settled. All of it shows with the gesture; if Core refuses, the
   * chats and the reader return to where they were. Chats still at work go on, so the toast says
   * what would bring them back.
   */
  const settleSessions = useCallback(
    async (sessions: readonly ProjectSessionDomain[]) => {
      const focus = beginWorkbenchFocus();
      const targets = sessions.filter((session) => !session.archived && session.settledAt == null);
      if (targets.length === 0) return;
      const ids = targets.map((session) => session.id);
      const leaving = targets.find((session) => session.id === activeSessionId) ?? null;
      const listed = visibleChatsRef.current.map((chat) => chat.sessionId);
      // A chat that no list shows still says through its Session that it waits.
      const working = targets.some(
        (session) =>
          visibleChatsRef.current.find((chat) => chat.sessionId === session.id)?.working ??
          session.wait != null,
      );
      const successor = leaving
        ? resolveChatAfterLeaving(
            listed.filter((id) => id === leaving.id || !ids.includes(id)),
            leaving.id,
          )
        : null;
      let changed: readonly string[] = ids;
      const returnTo = readSectionPlaces(queryClient, ids);
      const settling = catalog.setSettled(ids, true);
      void openChatById(successor, focus);
      const reopen = () => {
        const undoFocus = beginWorkbenchFocus();
        const reopening = catalog.setSettled(changed, false, returnTo);
        if (leaving && successor) selectSessionAndFocus(leaving, undoFocus);
        reopening.catch(reportReopenError);
      };
      const settledToast = toast.info(
        getIntl().formatMessage(
          working
            ? {
                id: "workbench.useWorkbenchSidebarController.settledWorking",
                defaultMessage:
                  "{count, plural, one {Settled · comes back if it needs you} other {Settled # chats · they come back if they need you}}",
              }
            : {
                id: "workbench.useWorkbenchSidebarController.settled",
                defaultMessage: "{count, plural, one {Settled} other {Settled # chats}}",
              },
          { count: ids.length },
        ),
        {
          id: `settled-chats-${ids.join(",")}`,
          action: {
            label: getIntl().formatMessage({
              id: "workbench.useWorkbenchSidebarController.undo",
              defaultMessage: "Undo",
            }),
            onClick: reopen,
          },
        },
      );
      try {
        changed = await settling;
        // They had all settled elsewhere already, so this gesture has nothing to undo.
        if (changed.length === 0) settledToast.close();
      } catch {
        settledToast.close();
        if (leaving && successor) returnToSession(leaving, { sessionId: successor });
        toast.danger(
          getIntl().formatMessage(
            {
              id: "workbench.useWorkbenchSidebarController.settleFailed",
              defaultMessage:
                "{count, plural, one {Failed to settle chat} other {Failed to settle chats}}",
            },
            { count: ids.length },
          ),
        );
      }
    },
    [activeSessionId, catalog, openChatById, queryClient, returnToSession, selectSessionAndFocus],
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
      } catch {
        reportReopenError();
      }
    },
    [catalog, settleSessions],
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

  const snoozeOptions = useSnoozeOptions();
  const setSessionSnooze = useCallback(
    async (session: ProjectSessionDomain, snooze: ChatSnoozeRequest | null) => {
      if (!snooze) {
        await catalog.setSnooze(session, null).catch(reportWakeError);
        return;
      }
      const focus = beginWorkbenchFocus();
      const previous = session.snooze;
      // Snoozing the chat on screen sets it aside, so the reader moves on as Settle does.
      const successor =
        activeSessionId === session.id
          ? resolveChatAfterLeaving(
              visibleChatsRef.current.map((chat) => chat.sessionId),
              session.id,
            )
          : null;
      const snoozing = catalog.setSnooze(session, snooze);
      void openChatById(successor, focus);
      const snoozedToast = toast.success(formatChatSnoozeConfirmation(snooze.until, new Date()), {
        id: `snoozed-chat-${session.id}`,
        action: {
          label: getIntl().formatMessage({
            id: "workbench.useWorkbenchSidebarController.undo",
            defaultMessage: "Undo",
          }),
          onClick: () => {
            const undoFocus = beginWorkbenchFocus();
            const waking = catalog.setSnooze(session, previous && { until: previous.until });
            if (successor) selectSessionAndFocus(session, undoFocus);
            waking.catch(reportWakeError);
          },
        },
      });
      try {
        await snoozing;
      } catch {
        snoozedToast.close();
        if (successor) returnToSession(session, { sessionId: successor });
        toast.danger(
          getIntl().formatMessage({
            id: "workbench.useWorkbenchSidebarController.snoozeFailed",
            defaultMessage: "Failed to snooze chat",
          }),
        );
      }
    },
    [activeSessionId, catalog, openChatById, returnToSession, selectSessionAndFocus],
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

  /** Opens a fork for someone still where they asked for it, ready for its next message. */
  const openFork = useCallback(
    (fork: ProjectSessionForkResult) => {
      if ("pendingWorktreeId" in fork) {
        setPendingWorktreeClientThreadId(fork.clientThreadId);
        requestComposerFocus({ kind: "pending-worktree", clientThreadId: fork.clientThreadId });
        return;
      }
      closePendingWorktreeRoute();
      selectSession(fork.session);
      requestComposerFocus({ kind: "session", sessionId: fork.session.id });
    },
    [closePendingWorktreeRoute, selectSession, setPendingWorktreeClientThreadId],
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
      if (isSourceCurrent()) openFork(result);
    },
    [catalog, holdPlace, openFork, readSessionLocation, resolveForkLocalEnvironmentConfigPath],
  );

  const handleSessionContextMenuAction = async (
    session: ProjectSessionDomain,
    { id: actionId, ...pointer }: NativeContextMenuChoice,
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
      moveChatToSection(queryClient, session.id, moveTargetSectionId).catch(reportChatMoveError);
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
        onSave: (name) =>
          createSection(queryClient, {
            name,
            initialItem: { kind: "session", sessionId: session.id },
          }),
      });
      return;
    }
    if (actionId === SESSION_CONTEXT_MENU_ACTION_IDS.removeFromSection) {
      moveChatToSection(queryClient, session.id, null).catch(reportChatMoveError);
      return;
    }
    const moveTargetProjectId = readSessionMoveToProjectActionId(actionId);
    if (moveTargetProjectId || actionId === SESSION_CONTEXT_MENU_ACTION_IDS.removeFromProject) {
      const move = resolveSessionProjectMove(session);
      if (!move) return;
      moveChatToProject(queryClient, session.id, moveTargetProjectId, async () => {
        if (move.kind === "runtime") return await moveRuntimeChat(session.id, moveTargetProjectId);
        const { projectionRevision } = await moveWorkbenchSidebarThread({
          hostId: "local",
          threadId: move.threadId,
          ...resolveSessionProjectMoveContainers(session, moveTargetProjectId),
          beforeThreadId: null,
        });
        return { value: undefined, commitSeq: projectionRevision };
      }).catch(reportChatMoveError);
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
      await setSessionSnooze(session, { until: snoozedUntil });
      return;
    }
    if (actionId === SESSION_CONTEXT_MENU_ACTION_IDS.snoozeUntilWoken) {
      await setSessionSnooze(session, { until: null });
      return;
    }
    if (actionId === SESSION_CONTEXT_MENU_ACTION_IDS.customSnooze) {
      // The chat stays marked as the one in question until the picker closes.
      await openCustomSnooze(appHandle, {
        place: snoozePlaceAround(pointer),
        onChoose: (until) => void setSessionSnooze(session, { until }),
      });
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
    beginContextMenu(session.id);
    // Hovering the chat has usually read these; a first read still slow by then leaves out only
    // the items that depend on it, so the menu always opens with the click.
    const facts = await settledWithin(readSessionMenuFacts(session), CONTEXT_MENU_READ_MS);
    const { availableOpeners = [], location, repository = null } = facts ?? {};
    const directSectionId =
      readPresentedChat(queryClient, session.id)?.sectionId ?? facts?.sectionId ?? null;
    const customSections = readShownSections(queryClient);
    const preferredOpener = readFileLinkOpener();
    const openInIds = availableOpeners.includes(preferredOpener)
      ? [preferredOpener, ...availableOpeners.filter((id) => id !== preferredOpener)]
      : availableOpeners;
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
    const items = buildSessionContextMenuItems({
      session,
      scopeItems: buildHomeScopeMenuItems(homeScope, session.projectId, "chat", everyHomeMember),
      projects,
      sections: customSections,
      directSectionId,
      openInTargets,
      location,
      snoozeOptions,
      forkDestinations: sessionForkDestinations({
        isWorktree: Boolean(location?.managedWorktreePath),
        canCreateWorktree: repository !== null,
      }),
    });

    await runWithCleanup(
      async () => {
        const choice = await chooseFromNativeContextMenu(items);
        if (!choice) return;
        await handleSessionContextMenuAction(session, choice);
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
    openFork,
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
