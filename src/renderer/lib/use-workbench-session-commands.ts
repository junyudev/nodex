import { flushSync } from "react-dom";
import { captureNewChatDraft } from "@/features/local-conversation/view/composer/composer-draft-state";
import {
  appScope,
  getConcretePersistedAtom,
  preloadPersistedAtom,
  useMaitaiStore,
  useScopeHandle,
} from "./maitai";
import { openModal } from "./modal-registry";
import { externalConversationId } from "../../shared/external-history";
import { claudeAgent } from "../../shared/agents/claude";
import type { AgentSettingsKind } from "./agent-settings-navigation";
import {
  agentRuntimeChoiceKey,
  agentRuntimeComposerChoicesAtom,
  withAgentRuntimeComposerChoice,
} from "@/features/local-conversation/agent-runtime-composer-choices";
import { OutgoingMessageWithdrawnError } from "@/features/conversation-launch/outgoing-message-owner";
import { NEW_CHAT_TITLE } from "../../shared/session-title";
import { getIntl } from "@/lib/i18n";
import { runWithCleanup } from "./run-with-cleanup";
import { workflowRunDisplayName } from "./workflow-run-name";
import {
  composerDraftIntents,
  requestComposerFocus,
  type ComposerChatKey,
} from "./composer-draft-intents";
import { newChatProjectPicker } from "./new-chat-project-picker";
import { requestTerminalFocus } from "./terminal-focus";
import { collectCodexSubagentThreadIds } from "../../shared/codex-subagent-metadata";
import { conversationTurnsWithOverlay } from "../../shared/codex-conversation-state/codex-conversation-state";
import { readLocalConversation } from "@/features/local-conversation/local-conversation-store";
import {
  lazy,
  useLayoutEffect,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/components/ui/toast";
import type {
  ThreadStageActions,
  useCodexAppServerControl,
  useConversationSubset,
} from "@/features/local-conversation";
import type {
  EnsureDefaultDraftOptions,
  ThreadOpenSubagentPayload,
} from "@/features/local-conversation/thread-stage-types";
import { CODEX_CLIENT_THREAD_ID_PREFIX } from "../../shared/codex-client-thread";
import { useAgentRuntimeSessionLaunch } from "./use-agent-runtime-session-launch";
import { useWorkbenchWindowOwner } from "./use-workbench-window-state";
import type { WorkbenchWindowOwner } from "./workbench-window-owner";
import {
  isResidentAgentRuntimeChild,
  openAgentRuntimeConversation,
  prefetchAgentRuntimeConversation,
} from "../features/local-conversation/agent-runtime-conversation-owner";
import { agentRuntimeRuntime } from "./agent-runtime-runtime";
import { readAgentRuntimeEffort } from "../../shared/agent-runtime-provider";
import {
  createCommandKeymapState,
  type CommandId,
  type CommandKeymapState,
} from "../../shared/command-keybindings";
import { listenForAppShortcuts, matchesKeyboardActionCommand } from "./keyboard-action-runtime";
import { copySessionConversationMarkdown } from "./session-conversation-markdown";
import { resolveSessionMarkdownExport, resolveSessionExecution } from "./session-execution";
import { resolveCodexRendererCommandPlatform } from "./codex-window-runtime";
import { resolveSessionPanelActiveLeafId } from "./workbench-panel-placement";
import {
  makeBackgroundAgentPanelTabId,
  makeProcessOutputPanelTabId,
  makeSubagentsPanelTabId,
  routeDeletedSelectedSubagentsToOverview,
  resolveProcessOutputPanelTitle,
  settlePendingSubagentsPanelTab,
  type BackgroundAgentPanelTab,
  type ProcessOutputPanelTab,
  type ProcessOutputPanelTarget,
  type SubagentsPanelTab,
} from "./workbench-panel-tab-model";
import {
  makeClientTerminalTabId,
  makeWorkbenchTabProjectionDraft,
} from "./workbench-panel-preview";
import { makeWorkbenchSessionPanelSlotKey } from "./workbench-panel-slot-key";
import { buildProcessOutputTargetFromManagerRow } from "./workbench-process-output-target";
import {
  presentWorkbenchSession,
  type WorkbenchSessionRenderProjection,
} from "./workbench-session-presentation";
import type { WorkbenchPanelController } from "./use-workbench-panel-controller";
import type { useWorkbenchPanelLifecycle } from "./use-workbench-panel-lifecycle";
import type { useWorkbenchPanelOpeners } from "./use-workbench-panel-openers";
import type {
  useWorkbenchSessionCatalog,
  WorkbenchSessionPlacement,
} from "./use-workbench-session-catalog";
import type { createThreadScopeIdentityRegistry } from "./workbench-ui-scopes";
import type { CommandMenuMode, CommandMenuOpenRequest } from "./command-palette";
import { snoozeCommandQuery } from "./snooze-palette-commands";
import type { CodexBackgroundTerminalProcessRow } from "./codex-background-terminal-processes";
import { buildPagePromptContext, loadPagePromptContext } from "./page-prompt-context";
import { usePageChatSender } from "./use-page-chat-sender";
import { toastFailure } from "./failure-toast";
import { libraryContentRoute } from "../../shared/content-routing-context";
import type { ProjectSessionForkResult } from "../../shared/types";
import {
  type OpenPageInChatInput,
  type OpenPageInNewChatInput,
  type SendPageToChatInput,
  type ShowPagesInChatInput,
  type StartPageChatInput,
} from "./page-chat-actions";
import { handOffPageChat } from "./page-chat-runtime";
import { relatePageChat } from "./page-chat-cache";
import { subscribeCodexEvents } from "./api";
import { invalidatePageChatScope, seedProjectSessionDetail } from "./project-session-query-cache";
import {
  createdThreadResolveInput,
  ensureCreatedThreadSession,
  resolveCreatedThreadTarget,
} from "./codex-created-thread-runtime";
import { prepareCreatedThreadNavigation } from "./created-thread-navigation";
import type {
  WorkbenchSceneNavigator,
  WorkbenchSurfaceOpenRequest,
} from "./workbench-scene-navigator";
import type {
  CodexCollaborationModeKind,
  CodexComposerIntent,
  CodexEvent,
  CodexPromptInput,
  Project,
  ProjectSession as ProjectSessionDomain,
  WorkbenchTabCreateInput,
  WorkbenchTabProjection,
} from "./types";
import { isAgentExecutionThreadId } from "../../shared/agent-runtime-api";
import { readCodexThreadSummary } from "./codex-thread-summary";
import { resolveChatSessionForThreadId } from "./chat-session-for-thread";
import { findKnownChat } from "./known-chat";
import type { ChatSearchReveal } from "./chat-search-reveal";
import type { WorkbenchSessionCatalogEntry } from "./workbench-window-state";

const ExternalConversationDialog = lazy(async () => ({
  default: (await import("@/features/external-history/external-conversation-dialog"))
    .ExternalConversationDialog,
}));

/** A chat whose Agent Runtime binding the window already holds. */
function runtimeBound<
  S extends { readonly archived: boolean; readonly executionRef?: object | null },
>(session: S | null | undefined): S | null {
  return session && !session.archived && session.executionRef ? session : null;
}

// The opened chat's own read reports a chat that is gone; arrival effects are best effort.
const ignoreArrivalFailure = () => undefined;

/** A Page withheld because the person moved on is not a failure to report. */
function withheldForMove(
  result: Awaited<ReturnType<WorkbenchSceneNavigator["presentPanelSurface"]>>,
  isSourceCurrent: () => boolean,
): boolean {
  return result.status !== "presented" && !isSourceCurrent();
}

function requirePresentedPage(
  result: Awaited<ReturnType<WorkbenchSceneNavigator["presentPanelSurface"]>>,
): void {
  if (result.status === "presented") return;
  throw new Error(
    result.reason ||
      getIntl().formatMessage({
        id: "lib.useWorkbenchSessionCommands.toast.openPageFailed",
        defaultMessage: "Page could not be opened in a new chat",
      }),
  );
}

function requireMatchingSubagentInspection(
  inspected: Awaited<ReturnType<typeof agentRuntimeRuntime.inspect>>,
  sessionId: string,
  threadId: string,
  rootThreadId: string,
): void {
  if (
    inspected.sessionId === sessionId &&
    inspected.threadId === threadId &&
    inspected.rootThreadId === rootThreadId
  )
    return;
  throw new Error("Subagent does not belong to this conversation");
}

function isResidentSubagentDescendant(
  rootThreadId: string,
  threadId: string,
  hostId: string | null,
): boolean {
  const seen = new Set<string>();
  let current: string | null = threadId;
  while (current && !seen.has(current)) {
    if (current === rootThreadId) return true;
    seen.add(current);
    current = readLocalConversation(current, hostId)?.source?.parentThreadId ?? null;
  }
  const parent = readLocalConversation(rootThreadId, hostId);
  return collectCodexSubagentThreadIds(conversationTurnsWithOverlay(parent?.canonicalState)).has(
    threadId,
  );
}

function chatPageRequest(page: ShowPagesInChatInput["pages"][number]): WorkbenchSurfaceOpenRequest {
  const titleSnapshot = page.titleSnapshot?.trim() || undefined;
  return {
    kind: "page_stage",
    config: { pageId: page.pageId, ...(titleSnapshot ? { titleSnapshot } : {}) },
    titleSnapshot,
  };
}

type ProjectSession = WorkbenchSessionRenderProjection;
type PanelLifecycle = Pick<
  ReturnType<typeof useWorkbenchPanelLifecycle>,
  "ensureActivePanelOpenWithoutRefresh" | "selectPanelTab"
>;
type PanelOpeners = Pick<ReturnType<typeof useWorkbenchPanelOpeners>, "openWorkspaceFileTab">;

interface WorkbenchSessionCommandsInput {
  readonly activeProject: Project | null;
  /** Where New chat starts: where the person is when Home shows it, else the scope's first place. */
  readonly newChatProjectId: string | null;
  readonly activeSession: ProjectSession | null;
  readonly projects: readonly Project[];
  readonly sessionsByProject: Record<string, ProjectSession[]>;
  readonly projectlessSessions: readonly ProjectSession[];
  readonly knownSessions: readonly ProjectSession[];
  readonly catalog: ReturnType<typeof useWorkbenchSessionCatalog>;
  readonly controller: WorkbenchPanelController;
  readonly lifecycle: PanelLifecycle;
  readonly panelOpeners: PanelOpeners;
  readonly createSessionViewTab: (
    input: WorkbenchTabCreateInput,
  ) => Promise<WorkbenchTabProjection | null>;
  readonly sceneNavigator: WorkbenchSceneNavigator;
  readonly codexControl: ReturnType<typeof useCodexAppServerControl>;
  readonly processManagerConversationsById: ReturnType<typeof useConversationSubset>;
  readonly threadScopeIdentityRegistry: ReturnType<typeof createThreadScopeIdentityRegistry>;
  readonly selectSession: (
    session: ProjectSessionDomain | ProjectSession,
    placement?: WorkbenchSessionPlacement,
  ) => void;
  readonly openFork: (fork: ProjectSessionForkResult) => void;
  readonly archiveSession: (session: ProjectSession) => Promise<boolean>;
  readonly toggleSessionPin: (session: ProjectSession) => Promise<void>;
  readonly toggleSessionUnread: (session: ProjectSession) => Promise<void>;
  /** Finishing chats and travelling between them, as the sidebar lists them. */
  readonly chatLifecycle: {
    readonly toggleSessionSettled: (session: ProjectSession) => Promise<void>;
    readonly stepChat: (direction: "next" | "previous") => Promise<void>;
    readonly openNextChatNeedingReader: () => Promise<void>;
    readonly toggleAttentionView: () => void;
    /** Brings the row of the chat on screen into view, opening Home's sidebar for it. */
    readonly showChatInSidebar: () => void;
    /** Opens the list of places Home can show. */
    readonly chooseHomeScope: () => void;
    /** Shows every Project, or returns to the places the window showed last. */
    readonly toggleHomeScope: () => void;
  };
  readonly refreshProjectSessions: (projectId: string | null) => Promise<unknown>;
  readonly resolveForkLocalEnvironmentConfigPath: (
    workspaceRoot: string | null | undefined,
  ) => Promise<string | null>;
  readonly closePendingWorktreeRoute: () => void;
  readonly setPendingWorktreeClientThreadId: (
    clientThreadId: string | null,
    expectedHostId?: string,
  ) => void;
  readonly setSettingsPath: (path: string | null) => void;
  readonly setAutomationsPath: (path: string | null) => void;
  readonly openAgentSettings: (kind?: AgentSettingsKind) => void;
  readonly onOpenProjectSessionInNewWindow?: (session: ProjectSession) => Promise<void>;
  readonly commandKeymapState?: CommandKeymapState | null;
  readonly setCommandPaletteOpen: Dispatch<SetStateAction<boolean>>;
  readonly setCommandPaletteOpenRequest: Dispatch<
    SetStateAction<{
      tick: number;
      mode: CommandMenuMode;
      initialQuery: string | undefined;
    }>
  >;
  readonly setLocalEnvironmentSettingsInitial: Dispatch<
    SetStateAction<{
      projectId: string | null;
      configPath: string | null;
    } | null>
  >;
  readonly setProcessManagerOpen: Dispatch<SetStateAction<boolean>>;
}

/** Preserve the navigation recovery boundary, including unawaited child-tab handoffs. */
async function openCreatedThreadSession({
  createdInput,
  context,
  queryClient,
  sessionCatalog,
  threadScopeIdentityRegistry,
  closePendingWorktreeRoute,
  selectSession,
  setSettingsPath,
  setLocalEnvironmentSettingsInitial,
  setAutomationsPath,
  setPendingWorktreeClientThreadId,
  openBackgroundAgentTab,
  openSubagentsPanelTab,
  inheritForkedScene,
}: Pick<
  WorkbenchSessionCommandsInput,
  | "threadScopeIdentityRegistry"
  | "closePendingWorktreeRoute"
  | "selectSession"
  | "setSettingsPath"
  | "setLocalEnvironmentSettingsInitial"
  | "setAutomationsPath"
  | "setPendingWorktreeClientThreadId"
> & {
  readonly createdInput: Parameters<typeof prepareCreatedThreadNavigation>[0];
  readonly context: NonNullable<Parameters<NonNullable<ThreadStageActions["onOpenThread"]>>[1]>;
  readonly queryClient: ReturnType<typeof useQueryClient>;
  readonly sessionCatalog: WorkbenchSessionCommandsInput["catalog"];
  readonly openBackgroundAgentTab: (
    rootThreadId: string,
    subagent: ThreadOpenSubagentPayload,
    sourceSession: ProjectSession,
  ) => Promise<boolean>;
  readonly openSubagentsPanelTab: (
    rootThreadId: string,
    subagent: ThreadOpenSubagentPayload,
    sourceSession: ProjectSession,
  ) => Promise<boolean>;
  readonly inheritForkedScene: WorkbenchWindowOwner["inheritForkedScene"];
}): Promise<boolean> {
  try {
    const navigation = await prepareCreatedThreadNavigation(createdInput, {
      resolve: resolveCreatedThreadTarget,
      ensureOpen: ensureCreatedThreadSession,
      isCurrent: context.isSourceCurrent,
    });
    if (context.isSourceCurrent?.() === false) return false;
    if (!navigation) return false;
    if (navigation.type === "pending") {
      setSettingsPath(null);
      setLocalEnvironmentSettingsInitial(null);
      setAutomationsPath(null);
      setPendingWorktreeClientThreadId(navigation.clientThreadId, navigation.hostId);
      return true;
    }
    if (navigation.type === "child") {
      const source = context.sourceRoot;
      if (!source || source.hostId !== navigation.resolution.hostId) return false;
      const root = await prepareCreatedThreadNavigation(
        { threadId: source.threadId, expectedHostId: source.hostId },
        {
          resolve: resolveCreatedThreadTarget,
          ensureOpen: ensureCreatedThreadSession,
          isCurrent: context.isSourceCurrent,
        },
      );
      if (context.isSourceCurrent?.() === false) return false;
      if (root?.type !== "session") return false;
      seedProjectSessionDetail(queryClient, root.session);
      const projected = presentWorkbenchSession({
        domain: root.session,
        scene: sessionCatalog.resolveScene(root.session),
      });
      const subagent =
        context.subagent ??
        ({
          conversationId: navigation.resolution.threadId!,
          displayName: "Subagent",
          agentRole: null,
          diffStats: null,
          spawnModel: null,
          status: "unknown",
          statusSummary: null,
        } satisfies ThreadOpenSubagentPayload);
      closePendingWorktreeRoute();
      selectSession(projected);
      return subagent.canInteract
        ? openBackgroundAgentTab(source.threadId, subagent, projected)
        : openSubagentsPanelTab(source.threadId, subagent, projected);
    }
    const { session, resolution } = navigation;
    const forkSource = context.forkedFromThreadId
      ? sessionCatalog.findByThreadId(context.forkedFromThreadId)
      : null;
    if (forkSource)
      inheritForkedScene({
        sourceSessionId: forkSource.domain.id,
        targetSessionId: session.id,
        relocation: null,
      });
    seedProjectSessionDetail(queryClient, session);
    if (resolution?.clientThreadId) {
      const stableKey = threadScopeIdentityRegistry.resolve({
        clientThreadId: resolution.clientThreadId,
      });
      threadScopeIdentityRegistry.register(stableKey, {
        clientThreadId: resolution.clientThreadId,
        threadId: resolution.threadId,
      });
    }
    closePendingWorktreeRoute();
    selectSession(
      presentWorkbenchSession({
        domain: session,
        scene: sessionCatalog.resolveScene(session),
      }),
    );
    return true;
  } catch {
    if (context.isSourceCurrent?.() === false) return false;
    toast.danger(
      getIntl().formatMessage({
        id: "lib.useWorkbenchSessionCommands.toast.openChatFailed",
        defaultMessage: "Failed to open chat",
      }),
    );
    return false;
  }
}

interface NewChatPress {
  readonly session: ProjectSessionDomain;
  isCurrent: () => boolean;
  chooseProject: boolean;
  changed: boolean;
}

function ownsComposerFocus(chat: ComposerChatKey): boolean {
  return composerDraftIntents.holdsKeyboard(chat) || !!composerDraftIntents.read(chat);
}

function focusNewChat(sessionId: string, chooseProject: boolean) {
  if (chooseProject) return newChatProjectPicker.open(sessionId);
  const chat = { kind: "session", sessionId } as const;
  if (!composerDraftIntents.read(chat)) requestComposerFocus(chat);
}

/**
 * Routes Session-scoped user intents across Catalog, Codex, panel, process,
 * route, and command-menu owner ports without copying their state.
 */
export function useWorkbenchSessionCommands({
  newChatProjectId,
  activeSession,
  projects,
  sessionsByProject,
  projectlessSessions,
  knownSessions,
  catalog: sessionCatalog,
  controller,
  lifecycle,
  panelOpeners,
  createSessionViewTab,
  sceneNavigator,
  codexControl: workbenchCodexControl,
  processManagerConversationsById,
  threadScopeIdentityRegistry,
  selectSession,
  openFork,
  archiveSession,
  toggleSessionPin,
  toggleSessionUnread,
  chatLifecycle,
  refreshProjectSessions,
  resolveForkLocalEnvironmentConfigPath,
  closePendingWorktreeRoute,
  setPendingWorktreeClientThreadId,
  setSettingsPath,
  setAutomationsPath,
  openAgentSettings,
  onOpenProjectSessionInNewWindow,
  commandKeymapState,
  setCommandPaletteOpen,
  setCommandPaletteOpenRequest,
  setLocalEnvironmentSettingsInitial,
  setProcessManagerOpen,
}: WorkbenchSessionCommandsInput) {
  const queryClient = useQueryClient();
  const launchAgentRuntimeSession = useAgentRuntimeSessionLaunch();
  const windowOwner = useWorkbenchWindowOwner();
  const store = useMaitaiStore();
  const appHandle = useScopeHandle(appScope);
  const { holdPlace, inheritForkedScene } = windowOwner;
  const panelControllerRef = useRef(controller);
  useLayoutEffect(() => {
    panelControllerRef.current = controller;
  }, [controller]);
  const subagentSelectionRequestRef = useRef(0);
  const runtimeNavigationRequestRef = useRef(0);
  const { pendingProcessOutputOpen } = controller;
  const { ensureActivePanelOpenWithoutRefresh, selectPanelTab } = lifecycle;
  const { openWorkspaceFileTab } = panelOpeners;
  const pageOpenInFlightRef = useRef<Map<string, Promise<void>>>(new Map());

  const onThreadDeleted = useEffectEvent(
    (event: Extract<CodexEvent, { type: "threadDeleted" }>) => {
      const sessionHostIds = new Map(
        knownSessions.map((session) => [session.id, session.thread?.executionHostId]),
      );
      panelControllerRef.current.updateBackgroundAgentTabsBySession((current) =>
        routeDeletedSelectedSubagentsToOverview(current, event, sessionHostIds),
      );
    },
  );

  useEffect(
    () =>
      subscribeCodexEvents((event) => {
        if (event.type !== "threadDeleted") return;
        onThreadDeleted(event);
      }),
    [],
  );

  const ensureDefaultDraftSessionForProject = useCallback(
    async (
      projectId: string | null,
      options?: EnsureDefaultDraftOptions & { onSelected?: (session: ProjectSession) => void },
    ) => {
      const presentation = await sessionCatalog.ensureDefaultDraft(projectId);
      const projected = presentWorkbenchSession(presentation);
      if (options?.select === false || options?.isSourceCurrent?.() === false) return projected;
      selectSession(projected);
      options?.onSelected?.(projected);
      return projected;
    },
    [selectSession, sessionCatalog],
  );

  /**
   * Opens a chat known only by its id and Project at once. Its Session, read behind the route,
   * completes the arrival (sidebar Project, read state) while the person is still there.
   */
  const openSessionEntry = useCallback(
    (entry: WorkbenchSessionCatalogEntry, reveal?: ChatSearchReveal): void => {
      windowOwner.selectSession(entry, reveal);
      void sessionCatalog.prefetch(entry.id).then((session) => {
        const location = windowOwner.read().windowState.location;
        if (
          session &&
          !session.archived &&
          location.kind === "session" &&
          location.sessionId === entry.id
        )
          selectSession(session);
      }, ignoreArrivalFailure);
    },
    [selectSession, sessionCatalog, windowOwner],
  );

  /** Opens a chat from what the window already holds; only an unknown chat is read first. */
  const openOwnSessionById = useCallback(
    async (normalizedSessionId: string, reveal?: ChatSearchReveal): Promise<void> => {
      const placement = reveal ? { reveal } : undefined;
      const listed = knownSessions.find((session) => session.id === normalizedSessionId);
      if (listed) {
        selectSession(listed, placement);
        return;
      }
      const known = findKnownChat(queryClient, normalizedSessionId);
      if (known && !known.archived) {
        if (known.session) selectSession(known.session, placement);
        else openSessionEntry({ id: normalizedSessionId, projectId: known.projectId }, reveal);
        return;
      }
      const session = known ? null : await sessionCatalog.prefetch(normalizedSessionId);
      if (!session || session.archived)
        throw new Error(
          getIntl().formatMessage({
            id: "lib.useWorkbenchSessionCommands.linkedChatUnavailable",
            defaultMessage: "This linked chat is no longer available",
          }),
        );
      selectSession(session, placement);
    },
    [knownSessions, openSessionEntry, queryClient, selectSession, sessionCatalog],
  );

  /** Opens any chat a search or link can name. One held outside Nodex is read in a dialog. */
  const openProjectSessionById = useCallback(
    async (sessionId: string, reveal?: ChatSearchReveal): Promise<void> => {
      const normalizedSessionId = sessionId.trim();
      if (!normalizedSessionId) throw new Error("Chat ID is required");
      const conversationId = externalConversationId(normalizedSessionId);
      if (conversationId === null) await openOwnSessionById(normalizedSessionId, reveal);
      else
        openModal(appHandle, ExternalConversationDialog, {
          conversationId,
          reveal,
          onOpenSession: openOwnSessionById,
          onOpenAgentSettings: () => openAgentSettings(claudeAgent.settingsAnchor),
        });
    },
    [appHandle, openAgentSettings, openOwnSessionById],
  );

  /** Opens a Page's linked chat, telling the person when it is gone instead of failing silently. */
  const openLinkedChat = useCallback(
    async (sessionId: string): Promise<void> => {
      try {
        await openProjectSessionById(sessionId);
      } catch (error) {
        toast.danger(
          error instanceof Error && error.message
            ? error.message
            : getIntl().formatMessage({
                id: "lib.useWorkbenchSessionCommands.toast.openChatError",
                defaultMessage: "Could not open chat",
              }),
          { id: `open-linked-chat:${sessionId}` },
        );
      }
    },
    [openProjectSessionById],
  );

  const resolveChatSessionById = useCallback(
    async (sessionId: string): Promise<ProjectSessionDomain | ProjectSession> => {
      const normalizedSessionId = sessionId.trim();
      if (!normalizedSessionId) throw new Error("Chat ID is required");
      const known = knownSessions.find((session) => session.id === normalizedSessionId);
      if (known && !known.archived) return known;
      const loaded = await sessionCatalog.prefetch(normalizedSessionId);
      if (!loaded || loaded.archived)
        throw new Error(
          getIntl().formatMessage({
            id: "lib.useWorkbenchSessionCommands.chatUnavailable",
            defaultMessage: "This chat is no longer available",
          }),
        );
      return loaded;
    },
    [knownSessions, sessionCatalog],
  );

  const resolveChatSessionForThread = useCallback(
    async (threadId: string): Promise<ProjectSessionDomain | ProjectSession> =>
      await resolveChatSessionForThreadId<ProjectSessionDomain | ProjectSession>(threadId, {
        knownSessions,
        readAgentThreadSessionId: async (id) => (await readCodexThreadSummary(id))?.sessionId,
        resolveSessionById: resolveChatSessionById,
        ensureThreadSession: (id) => sessionCatalog.ensureThreadSession(id),
      }),
    [knownSessions, resolveChatSessionById, sessionCatalog],
  );

  const linkPageToChat = useCallback(
    (input: { readonly pageId: string; readonly sessionId: string }): Promise<void> => {
      const session = knownSessions.find((candidate) => candidate.id === input.sessionId);
      return relatePageChat(queryClient, {
        ...input,
        linked: true,
        ...(session && {
          chat: {
            session,
            projectName: projects.find((project) => project.id === session.projectId)?.name ?? null,
          },
        }),
      });
    },
    [knownSessions, projects, queryClient],
  );

  /** Resolves once the hand-off commits; the Page's chat lists catch up behind a send. */
  const handOffPageToChat = useCallback(
    async (input: { readonly pageId: string; readonly sessionId: string }): Promise<void> => {
      await handOffPageChat(input.sessionId, {
        pageId: input.pageId,
      });
      void invalidatePageChatScope(queryClient, input.pageId);
    },
    [queryClient],
  );

  const openPageInNewChat = useCallback(
    async (input: OpenPageInNewChatInput): Promise<void> => {
      const isSourceCurrent = holdPlace();
      const operationKey = `${input.projectId}:${input.pageId}`;
      const existing = pageOpenInFlightRef.current.get(operationKey);
      if (existing) {
        await existing;
        return;
      }

      const operation = (async () => {
        const fallbackTitle = input.titleSnapshot?.trim() || NEW_CHAT_TITLE;
        let presentation: Awaited<ReturnType<typeof sessionCatalog.createOrdinarySession>>;
        try {
          presentation = await sessionCatalog.createOrdinarySession(
            input.projectId,
            fallbackTitle,
            [input.pageId],
          );
        } catch (error) {
          toast.danger(
            error instanceof Error
              ? error.message
              : getIntl().formatMessage({
                  id: "lib.useWorkbenchSessionCommands.toast.openPageFailed",
                  defaultMessage: "Page could not be opened in a new chat",
                }),
            { id: `open-page-in-new-chat:${operationKey}` },
          );
          return;
        }

        try {
          const result = await sceneNavigator.presentPanelSurface({
            owner: { kind: "session", sessionId: presentation.domain.id },
            request: chatPageRequest(input),
            target: {},
            mode: "durable",
            navigation: "select-owner",
            isCurrent: isSourceCurrent,
          });
          if (withheldForMove(result, isSourceCurrent)) return;
          requirePresentedPage(result);

          const projected = presentWorkbenchSession(presentation);
          panelControllerRef.current.durable.patchPanel(projected, {
            collapsed: false,
            size: {
              ...projected.panel.size,
              fullWidth: false,
            },
          });
          toast.success(
            getIntl().formatMessage({
              id: "lib.useWorkbenchSessionCommands.toast.openedPage",
              defaultMessage: "Opened Page in new chat",
            }),
            {
              id: `open-page-in-new-chat:${operationKey}`,
            },
          );
        } catch (error) {
          toast.danger(
            error instanceof Error
              ? getIntl().formatMessage(
                  {
                    id: "lib.useWorkbenchSessionCommands.toast.cannotPresentPageReason",
                    defaultMessage:
                      "Chat was created, but the Page could not be presented: {reason}",
                  },
                  { reason: error.message },
                )
              : getIntl().formatMessage({
                  id: "lib.useWorkbenchSessionCommands.toast.cannotPresentPage",
                  defaultMessage: "Chat was created, but the Page could not be presented",
                }),
            { id: `open-page-in-new-chat:${operationKey}` },
          );
        }
      })().finally(() => {
        if (pageOpenInFlightRef.current.get(operationKey) === operation) {
          pageOpenInFlightRef.current.delete(operationKey);
        }
      });
      pageOpenInFlightRef.current.set(operationKey, operation);
      await operation;
    },
    [holdPlace, sceneNavigator, sessionCatalog],
  );

  const openPageInChat = useCallback(
    async (input: OpenPageInChatInput): Promise<void> => {
      const result = await sceneNavigator.presentPanelSurface({
        owner: { kind: "session", sessionId: input.sessionId },
        request: chatPageRequest(input.page),
        target: {},
        mode: "durable",
        navigation: "select-owner",
      });
      if (result.status !== "presented") {
        toast.danger(
          getIntl().formatMessage({
            id: "lib.useWorkbenchSessionCommands.toast.cannotOpenPage",
            defaultMessage: "Couldn’t open the Page",
          }),
          { description: result.reason },
        );
      }
    },
    [sceneNavigator],
  );

  /** Shows Pages beside a chat without leaving the current location; the first is active. */
  const showPagesInChat = useCallback(
    async (input: ShowPagesInChatInput): Promise<void> => {
      for (const [index, page] of input.pages.entries()) {
        const result = await sceneNavigator.presentPanelSurface({
          owner: { kind: "session", sessionId: input.sessionId },
          request: chatPageRequest(page),
          target: {},
          mode: "durable",
          navigation: "background",
          tab: index === 0 ? "activate" : "background",
        });
        if (result.status !== "presented") {
          toast.danger(
            getIntl().formatMessage({
              id: "lib.useWorkbenchSessionCommands.toast.chatStartedPageUnavailable",
              defaultMessage: "The chat started, but its Page could not be shown beside it",
            }),
            {
              description: result.reason,
            },
          );
          return;
        }
      }
    },
    [sceneNavigator],
  );

  const pageChatSender = usePageChatSender({
    onEnsureDefaultDraftSessionForProject: ensureDefaultDraftSessionForProject,
    onRefreshSessions: refreshProjectSessions,
    onResolveChatSessionForThread: resolveChatSessionForThread,
    onHandOffPageToChat: handOffPageToChat,
  });

  /**
   * Sends a Page from its card or row the way a Page sends its own content: the message stands in
   * its chat at once, headed by the Page's title, and takes the Page's content once it has loaded,
   * before it is delivered.
   */
  const sendPageToChat = useCallback(
    async (input: SendPageToChatInput): Promise<void> => {
      const source = {
        pageId: input.pageId,
        routingContext: { kind: "project", projectId: input.projectId } as const,
      };
      const promptInput = buildPagePromptContext({
        projectId: input.projectId,
        pageId: input.pageId,
        ...(input.pageKey ? { pageKey: input.pageKey } : {}),
        title: input.titleSnapshot ?? "",
        markdown: "",
      }).promptInput;
      const ready = loadPagePromptContext(input).then((context) => context.promptInput);
      ready.catch(() => {});
      const sent =
        input.target.kind === "thread"
          ? await pageChatSender.sendToThread({
              ...source,
              threadId: input.target.threadId,
              sessionId: input.target.sessionId,
              projectId: input.target.projectId,
              promptInput,
              ready,
            })
          : await pageChatSender.startChat({
              ...source,
              projectId: input.projectId,
              ...(input.target.sessionId ? { targetSessionId: input.target.sessionId } : {}),
              promptInput,
              ready,
            });
      const toastId = `send-page-to-chat:${input.pageId}`;
      const sentToast = toast.success(
        input.target.kind === "thread"
          ? getIntl().formatMessage({
              id: "lib.useWorkbenchSessionCommands.toast.sentToChat",
              defaultMessage: "Sent Page to chat",
            })
          : getIntl().formatMessage({
              id: "lib.useWorkbenchSessionCommands.toast.sentToNewChat",
              defaultMessage: "Sent Page to new chat",
            }),
        { id: toastId },
      );
      void sent.delivered.catch((error: unknown) => {
        if (error instanceof OutgoingMessageWithdrawnError) {
          sentToast.close();
          return;
        }
        const description = error instanceof Error ? error.message.trim() : "";
        toast.danger(
          getIntl().formatMessage({
            id: "lib.useWorkbenchSessionCommands.toast.pageNotSent",
            defaultMessage: "Could not send Page",
          }),
          { id: toastId, ...(description ? { description } : {}) },
        );
      });
    },
    [pageChatSender],
  );

  /** Starts a chat about a Page and goes to it, with the Page beside it to follow what it proposes. */
  const startPageChat = useCallback(
    async (input: StartPageChatInput): Promise<void> => {
      const { pageId, projectId, titleSnapshot } = input;
      try {
        const { sessionId } = await pageChatSender.startChat({
          pageId,
          routingContext: libraryContentRoute,
          projectId,
          promptInput: { text: input.prompt },
          startsWork: false,
        });
        await openPageInChat({ sessionId, page: { pageId, titleSnapshot } });
      } catch (error) {
        toastFailure(
          getIntl().formatMessage({
            id: "lib.useWorkbenchSessionCommands.toast.chatNotStarted",
            defaultMessage: "Couldn’t start the chat",
          }),
          error,
        );
      }
    },
    [openPageInChat, pageChatSender],
  );

  const showNewChat = useCallback(
    (domain: ProjectSessionDomain, chooseProject: boolean, focus = true) => {
      const session = presentWorkbenchSession({
        domain,
        scene: sessionCatalog.resolveScene(domain),
      });
      selectSession(session);
      // An unnecessary panel edit would put the provisional Scene in Back history.
      if (session.panel.size.fullWidth) {
        panelControllerRef.current.durable.patchPanel(session, {
          size: { ...session.panel.size, fullWidth: false },
        });
      }
      if (focus) focusNewChat(session.id, chooseProject);
    },
    [selectSession, sessionCatalog],
  );

  const newChatPresses = useRef(new Map<string | null, NewChatPress>());

  /** Mount and focus in the press itself, before Chromium delivers the next input event. */
  const arriveInNewChat = useCallback(
    async (projectId: string | null, mode: "focus" | "shortcut" | "choose") => {
      const presses = newChatPresses.current;
      const pending = presses.get(projectId);
      if (pending) {
        const here = pending.isCurrent();
        pending.chooseProject = mode === "choose" || (mode === "shortcut" && here);
        if (!here) pending.changed = true;
        flushSync(() => showNewChat(pending.session, pending.chooseProject));
        pending.isCurrent = holdPlace();
        return;
      }

      const opening = flushSync(() => {
        const draft = sessionCatalog.openDefaultDraft(projectId);
        const chat = { kind: "session", sessionId: draft.session.id } as const;
        const { location } = windowOwner.read().windowState;
        const changed = location.kind !== "session" || location.sessionId !== chat.sessionId;
        const repeated = mode === "shortcut" && !changed && ownsComposerFocus(chat);
        const chooseProject = mode === "choose" || repeated;
        const transfer = captureNewChatDraft(store, draft.session.id, draft.provisional);
        showNewChat(draft.session, chooseProject);
        return { ...draft, chat, transfer, chooseProject, changed };
      });
      const { chat, session, changed, chooseProject } = opening;
      const press = { session, changed, chooseProject, isCurrent: holdPlace() };
      presses.set(projectId, press);
      const [confirmation] = await Promise.allSettled([opening.confirmation]);
      presses.delete(projectId);
      if (confirmation.status === "rejected") {
        if (press.changed && press.isCurrent()) windowOwner.navigateBack();
        toastFailure(
          getIntl().formatMessage({
            id: "lib.useWorkbenchSessionCommands.toast.chatNotStarted",
            defaultMessage: "Couldn’t start the chat",
          }),
          confirmation.reason,
        );
      } else {
        const confirmed = confirmation.value;
        if (confirmed.id === chat.sessionId) return;
        const focus = ownsComposerFocus(chat);
        void opening.transfer(confirmed.id)?.catch((error: unknown) =>
          toastFailure(
            getIntl().formatMessage({
              id: "conversation.localConversationThreadComposer.saveDraftFailed",
              defaultMessage: "Couldn’t save your draft",
            }),
            error,
          ),
        );
        if (press.isCurrent()) {
          if (press.changed) windowOwner.navigateBack();
          showNewChat(confirmed, press.chooseProject, focus || press.chooseProject);
        }
      }
      if (opening.provisional) windowOwner.reconcileMissingSession(chat.sessionId);
    },
    [holdPlace, sessionCatalog, showNewChat, store, windowOwner],
  );

  const startNewChatInProject = useCallback(
    (projectId: string | null) => arriveInNewChat(projectId, "focus"),
    [arriveInNewChat],
  );

  /** A second press chooses the Project, including while Core is confirming the draft. */
  const pressNewChat = useCallback(
    (projectId: string | null) => arriveInNewChat(projectId, "shortcut"),
    [arriveInNewChat],
  );

  /** Opens the Project picker of the unstarted chat on screen, or of a new chat elsewhere. */
  const chooseNewChatProject = useCallback(
    async (projectId: string | null) => {
      const { location } = windowOwner.read().windowState;
      if (location.kind === "session" && newChatProjectPicker.isShown(location.sessionId)) {
        newChatProjectPicker.open(location.sessionId);
        return;
      }
      await arriveInNewChat(projectId, "choose");
    },
    [arriveInNewChat, windowOwner],
  );

  const prefillNewChat = useCallback(
    async (
      input: Parameters<NonNullable<ThreadStageActions["onStartNewChatWithPrompt"]>>[0],
      options?: { revealComposer?: boolean },
    ) => {
      if (input.isSourceCurrent?.() === false) return null;
      const session = await ensureDefaultDraftSessionForProject(input.projectId, { select: false });
      if (input.isSourceCurrent?.() === false) return null;
      const { systemPromptId } = input;
      if (systemPromptId) {
        await preloadPersistedAtom(store, agentRuntimeComposerChoicesAtom);
        await store.jotaiStore.set(
          getConcretePersistedAtom(store, agentRuntimeComposerChoicesAtom),
          (current) =>
            withAgentRuntimeComposerChoice(current, agentRuntimeChoiceKey.unstarted(session.id), {
              systemPromptId,
            }),
        );
        if (input.isSourceCurrent?.() === false) return null;
      }
      selectSession(session);
      setSettingsPath(null);
      setAutomationsPath(null);
      const { prompt } = input;
      const text: Omit<CodexComposerIntent, "focusNonce"> = input.keepsText
        ? {
            prompt: "",
            attachmentMode: "append",
            ...(prompt && {
              promptInput: { text: prompt, documentItems: [{ type: "text", text: prompt }] },
            }),
          }
        : { prompt, ...(prompt.length === 0 ? { clearText: true } : {}) };
      composerDraftIntents.set(
        { kind: "session", sessionId: session.id },
        { ...text, focusNonce: Date.now() },
      );
      if (options?.revealComposer)
        panelControllerRef.current.durable.patchPanel(session, {
          size: { ...session.panel.size, fullWidth: false },
        });
      return session;
    },
    [
      ensureDefaultDraftSessionForProject,
      selectSession,
      setAutomationsPath,
      setSettingsPath,
      store,
    ],
  );

  /** Appends a GitHub discussion to one chat's draft and focuses it, started or not. */
  const addToChatComposer = useCallback(
    (input: { readonly composer: ComposerChatKey; readonly promptInput: CodexPromptInput }) => {
      // The discussion arrives as its own paragraphs after any draft, with the caret on a new
      // line below it for the instruction that goes with it.
      const text = input.promptInput.text.trim();
      const intent: CodexComposerIntent = {
        prompt: "",
        attachmentMode: "append",
        focusNonce: Date.now(),
        promptInput: {
          ...input.promptInput,
          documentItems: text ? [{ type: "text", text: `${text}\n\n` }] : [],
        },
      };
      composerDraftIntents.set(input.composer, intent, { reveal: true });
    },
    [],
  );

  const startNewChatWithPrompt = useCallback(
    async (input: Parameters<NonNullable<ThreadStageActions["onStartNewChatWithPrompt"]>>[0]) => {
      await prefillNewChat(input, { revealComposer: true });
    },
    [prefillNewChat],
  );

  const openSidebarCommandPalette = useCallback(() => {
    setCommandPaletteOpenRequest((current) => ({
      tick: current.tick + 1,
      mode: "pages",
      initialQuery: undefined,
    }));
    setCommandPaletteOpen(true);
  }, [setCommandPaletteOpen, setCommandPaletteOpenRequest]);

  const openCommandPalette = useCallback(
    (request?: CommandMenuOpenRequest) => {
      setCommandPaletteOpenRequest((current) => ({
        tick: current.tick + 1,
        mode: request?.mode ?? "root",
        initialQuery: request?.query,
      }));
      setCommandPaletteOpen(true);
    },
    [setCommandPaletteOpen, setCommandPaletteOpenRequest],
  );

  useEffect(() => {
    const keymap =
      commandKeymapState ?? createCommandKeymapState({}, resolveCodexRendererCommandPlatform());
    const onKeyDown = (event: KeyboardEvent) => {
      const matches = (commandId: CommandId) =>
        matchesKeyboardActionCommand(event, keymap, commandId);
      if (matches("newThread") || matches("quickChat")) {
        event.preventDefault();
        // Holding the key is one press, not a second one.
        if (!event.repeat) void pressNewChat(newChatProjectId);
        return;
      }
      if (matches("chooseNewChatProject")) {
        event.preventDefault();
        if (!event.repeat) void chooseNewChatProject(newChatProjectId);
        return;
      }
      if (matches("openProcessManager")) {
        event.preventDefault();
        setProcessManagerOpen(true);
        return;
      }
      const step = matches("nextThread") ? "next" : matches("previousThread") ? "previous" : null;
      if (step) {
        event.preventDefault();
        void chatLifecycle.stepChat(step);
        return;
      }
      if (matches("nextThreadNeedingAttention")) {
        event.preventDefault();
        void chatLifecycle.openNextChatNeedingReader();
        return;
      }
      if (matches("toggleAttentionView")) {
        event.preventDefault();
        chatLifecycle.toggleAttentionView();
        return;
      }
      if (matches("chooseHomeScope")) {
        event.preventDefault();
        chatLifecycle.chooseHomeScope();
        return;
      }
      if (matches("toggleHomeScope")) {
        event.preventDefault();
        chatLifecycle.toggleHomeScope();
        return;
      }
      if (!activeSession) return;

      if (matches("archiveThread")) {
        event.preventDefault();
        void archiveSession(activeSession);
      } else if (matches("copyConversationMarkdown")) {
        if (!resolveSessionMarkdownExport(resolveSessionExecution(activeSession))) return;
        event.preventDefault();
        void copySessionConversationMarkdown(activeSession, activeSession.displayTitle);
      } else if (matches("openThreadInNewWindow") && onOpenProjectSessionInNewWindow) {
        event.preventDefault();
        void onOpenProjectSessionInNewWindow(activeSession);
      } else if (matches("showThreadInSidebar")) {
        event.preventDefault();
        chatLifecycle.showChatInSidebar();
      } else if (matches("toggleThreadPin")) {
        event.preventDefault();
        void toggleSessionPin(activeSession);
      } else if (matches("toggleThreadUnread")) {
        event.preventDefault();
        void toggleSessionUnread(activeSession);
      } else if (matches("settleThread")) {
        event.preventDefault();
        void chatLifecycle.toggleSessionSettled(activeSession);
      } else if (matches("snoozeThread")) {
        event.preventDefault();
        // The palette lists the snooze times for the chat on screen.
        openCommandPalette({ mode: "root", query: snoozeCommandQuery() });
      }
    };

    return listenForAppShortcuts(keymap.platform, onKeyDown);
  }, [
    newChatProjectId,
    activeSession,
    archiveSession,
    commandKeymapState,
    onOpenProjectSessionInNewWindow,
    pressNewChat,
    chooseNewChatProject,
    setProcessManagerOpen,
    toggleSessionPin,
    toggleSessionUnread,
    chatLifecycle,
    openCommandPalette,
  ]);

  const createManualTab = useCallback(
    async (
      kind: Exclude<WorkbenchTabProjection["kind"], "db_view">,
      targetLeafId?: string,
    ): Promise<boolean> => {
      if (!activeSession) return false;
      if (kind === "review" && !activeSession.executionRef && !activeSession.thread) return false;
      if (kind === "review") {
        const existingReviewTab = activeSession.tabs.find((tab) => tab.kind === "review");
        if (existingReviewTab) {
          await selectPanelTab(existingReviewTab.id);
          return true;
        }
      }
      const draft = makeWorkbenchTabProjectionDraft(activeSession, kind);
      if (!draft) return false;

      const createInput: WorkbenchTabCreateInput = {
        sessionId: activeSession.id,
        ...(targetLeafId ? { targetLeafId } : {}),
        ...(draft.kind === "terminal" && "terminalSessionId" in draft.config
          ? { clientTabId: makeClientTerminalTabId(draft.config.terminalSessionId) }
          : {}),
        ...draft,
      };

      const createdTab = await createSessionViewTab(createInput);
      if (!createdTab) return false;
      await ensureActivePanelOpenWithoutRefresh();
      requestTerminalFocus(createdTab);
      return true;
    },
    [activeSession, createSessionViewTab, ensureActivePanelOpenWithoutRefresh, selectPanelTab],
  );
  const activateReviewTab = useCallback(() => createManualTab("review"), [createManualTab]);

  const openSubagentsPanelTab = useCallback(
    async (
      rootThreadId: string,
      subagent: ThreadOpenSubagentPayload | null = null,
      sourceSession: ProjectSession | null = activeSession,
      observed?: Awaited<ReturnType<typeof agentRuntimeRuntime.inspect>>,
    ): Promise<boolean> => {
      if (!sourceSession || (!sourceSession.executionRef && sourceSession.projectId === null))
        return false;
      const projectId = sourceSession.projectId;
      const normalizedRootThreadId = rootThreadId.trim();
      const selectedThreadId = subagent?.conversationId.trim() || null;
      if (!normalizedRootThreadId || selectedThreadId === normalizedRootThreadId) return false;
      const leafId = resolveSessionPanelActiveLeafId(sourceSession);
      const tabId = makeSubagentsPanelTabId(normalizedRootThreadId);
      const requestSequence = ++subagentSelectionRequestRef.current;
      const routeTab = (input: {
        selectedThreadId: string | null;
        selectedDisplayName: string | null;
        selectedCanInteract: boolean;
        selectedNativeWork?: SubagentsPanelTab["selectedNativeWork"];
        selectedWorkflowRun?: SubagentsPanelTab["selectedWorkflowRun"];
        selectedWorkflowParent?: SubagentsPanelTab["selectedWorkflowParent"];
        selectedHydration: SubagentsPanelTab["selectedHydration"];
      }): SubagentsPanelTab => ({
        subagentsPanel: true,
        id: tabId,
        sessionId: sourceSession.id,
        projectId,
        leafId,
        rootThreadId: normalizedRootThreadId,
        ...input,
        title: "Subagents",
        stateKey: Date.now(),
      });
      const overviewTab = () =>
        routeTab({
          selectedThreadId: null,
          selectedDisplayName: null,
          selectedCanInteract: false,
          selectedHydration: null,
        });
      const settlePendingRoute = (tab: SubagentsPanelTab): void => {
        panelControllerRef.current.updateBackgroundAgentTabsBySession((current) =>
          settlePendingSubagentsPanelTab(current, {
            sessionId: sourceSession.id,
            tabId,
            requestId: requestSequence,
            tab,
          }),
        );
      };

      // Only the chosen child starts a read. An unverified link may warm storage, but must
      // wait for inspection before asking the Runtime for another Thread's transcript.
      const target =
        selectedThreadId && sourceSession.executionRef?.threadId === normalizedRootThreadId
          ? { sessionId: sourceSession.id, threadId: selectedThreadId }
          : null;
      const resident = target && isResidentAgentRuntimeChild(target, normalizedRootThreadId);
      if (target && !resident) {
        if (subagent?.status === "unknown") prefetchAgentRuntimeConversation(target);
        else openAgentRuntimeConversation(target, { settled: subagent?.status === "done" });
      }
      panelControllerRef.current.upsertEphemeralTab(
        routeTab({
          selectedThreadId,
          selectedDisplayName: subagent?.displayName.trim() || null,
          ...(subagent?.workflowRun ? { selectedWorkflowParent: subagent.workflowRun } : {}),
          selectedCanInteract: false,
          selectedHydration: selectedThreadId
            ? {
                status: "pending",
                requestId: requestSequence,
                showLoading: sourceSession.executionRef
                  ? !resident
                  : !readLocalConversation(
                      normalizedRootThreadId,
                      sourceSession.thread?.executionHostId,
                    )?.turns.length ||
                    !isResidentSubagentDescendant(
                      normalizedRootThreadId,
                      selectedThreadId,
                      sourceSession.thread?.executionHostId ?? null,
                    ),
              }
            : null,
        }),
      );
      panelControllerRef.current.updatePanelCollapsedOverrides((current) => {
        const slotKey = makeWorkbenchSessionPanelSlotKey(sourceSession.id);
        return {
          ...current,
          [slotKey]: false,
        };
      });
      const panelOpen =
        sourceSession.id === activeSession?.id
          ? ensureActivePanelOpenWithoutRefresh().catch(() => undefined)
          : Promise.resolve();
      if (!selectedThreadId) {
        await panelOpen;
        return true;
      }

      return await runWithCleanup(
        async () => {
          if (sourceSession.executionRef) {
            const inspected =
              observed ??
              (await agentRuntimeRuntime.inspect({
                sessionId: sourceSession.id,
                threadId: selectedThreadId,
              }));
            if (requestSequence !== subagentSelectionRequestRef.current) return true;
            requireMatchingSubagentInspection(
              inspected,
              sourceSession.id,
              selectedThreadId,
              normalizedRootThreadId,
            );
            // A workflow's member opened from anywhere still returns to its run.
            const parentThreadId = inspected.thread.lineage.parentThreadId;
            const workflowParent =
              subagent?.workflowRun ??
              (parentThreadId && parentThreadId !== normalizedRootThreadId
                ? await agentRuntimeRuntime
                    .inspect({ sessionId: sourceSession.id, threadId: parentThreadId })
                    .then((parent) =>
                      parent.thread.workflowRun === true
                        ? {
                            threadId: parentThreadId,
                            displayName: workflowRunDisplayName(
                              { name: parent.thread.title },
                              parent.thread.title,
                            ),
                          }
                        : undefined,
                    )
                    .catch(() => undefined)
                : undefined);
            if (requestSequence !== subagentSelectionRequestRef.current) return true;
            settlePendingRoute(
              routeTab({
                selectedThreadId,
                selectedDisplayName: subagent?.displayName.trim() || inspected.thread.title,
                // A child the provider spawned itself is followed, never continued from here.
                selectedCanInteract:
                  inspected.thread.archivedAt === null &&
                  inspected.thread.creationSource !== "provider",
                ...(inspected.thread.creationSource === "provider" &&
                inspected.thread.lineage.relationshipToParent === "subagent" &&
                inspected.thread.providerDriver === "antigravity"
                  ? {
                      selectedNativeWork: {
                        kind: "antigravity" as const,
                        providerInstanceId: inspected.thread.modelSelection.instanceId,
                        model: inspected.thread.modelSelection.model,
                        effort: readAgentRuntimeEffort(inspected.thread.modelSelection.options),
                      },
                    }
                  : {}),
                ...(inspected.thread.workflowRun === true
                  ? { selectedWorkflowRun: true as const }
                  : {}),
                ...(workflowParent ? { selectedWorkflowParent: workflowParent } : {}),
                selectedHydration: {
                  status: "ready",
                  revision: 0,
                  fidelity: "metadata",
                  checkpoint: null,
                },
              }),
            );
            await panelOpen;
            return true;
          }
          const hydrated = await workbenchCodexControl.hydrateSelectedSubagent({
            rootThreadId: normalizedRootThreadId,
            threadId: selectedThreadId,
            expectedHostId: sourceSession.thread?.executionHostId,
          });
          if (requestSequence !== subagentSelectionRequestRef.current) return true;
          if (
            hydrated.outcome !== "ready" ||
            hydrated.rootThreadId !== normalizedRootThreadId ||
            hydrated.threadId !== selectedThreadId
          ) {
            settlePendingRoute(overviewTab());
            toast.info(
              hydrated.errorMessage ??
                getIntl().formatMessage({
                  id: "lib.useWorkbenchSessionCommands.toast.subagentUnavailable",
                  defaultMessage: "That subagent is not available",
                }),
            );
            await panelOpen;
            return false;
          }
          settlePendingRoute(
            routeTab({
              selectedThreadId,
              selectedDisplayName: subagent?.displayName.trim() || selectedThreadId,
              selectedCanInteract: hydrated.canInteract,
              selectedHydration: {
                status: "ready",
                revision: hydrated.revision,
                fidelity: hydrated.fidelity,
                checkpoint: hydrated.checkpoint,
              },
            }),
          );
          await panelOpen;
          return true;
        },
        {
          onError: async () => {
            if (requestSequence !== subagentSelectionRequestRef.current) return true;
            settlePendingRoute(overviewTab());
            toast.danger(
              getIntl().formatMessage({
                id: "lib.useWorkbenchSessionCommands.toast.openSubagentsFailed",
                defaultMessage: "Failed to open subagents",
              }),
            );
            await panelOpen;
            return false;
          },
        },
      );
    },
    [activeSession, ensureActivePanelOpenWithoutRefresh, workbenchCodexControl],
  );

  const openBackgroundAgentTab = useCallback(
    async (
      rootThreadId: string,
      subagent: ThreadOpenSubagentPayload,
      sourceSession: ProjectSession | null = activeSession,
    ): Promise<boolean> => {
      if (!sourceSession || sourceSession.projectId === null) return false;
      if (sourceSession.executionRef)
        return openSubagentsPanelTab(rootThreadId, subagent, sourceSession);
      const hydrated = await workbenchCodexControl.hydrateSelectedSubagent(
        {
          rootThreadId,
          threadId: subagent.conversationId,
          expectedHostId: sourceSession.thread?.executionHostId,
        },
        { resume: false },
      );
      if (hydrated.outcome !== "ready") {
        toast.info(
          hydrated.errorMessage ??
            getIntl().formatMessage({
              id: "lib.useWorkbenchSessionCommands.toast.subagentUnavailable",
              defaultMessage: "That subagent is not available",
            }),
        );
        return false;
      }
      if (!hydrated.canInteract)
        return openSubagentsPanelTab(
          rootThreadId,
          { ...subagent, canInteract: false },
          sourceSession,
        );
      const tab: BackgroundAgentPanelTab = {
        backgroundAgent: true,
        id: makeBackgroundAgentPanelTabId(subagent.conversationId),
        sessionId: sourceSession.id,
        projectId: sourceSession.projectId,
        leafId: resolveSessionPanelActiveLeafId(sourceSession),
        threadId: subagent.conversationId,
        title: subagent.displayName,
        stateKey: Date.now(),
        subagent: { ...subagent, canInteract: hydrated.canInteract },
      };
      panelControllerRef.current.upsertEphemeralTab(tab);
      panelControllerRef.current.updatePanelCollapsedOverrides((current) => {
        const slotKey = makeWorkbenchSessionPanelSlotKey(sourceSession.id);
        return {
          ...current,
          [slotKey]: false,
        };
      });
      if (sourceSession.id === activeSession?.id) await ensureActivePanelOpenWithoutRefresh();
      return true;
    },
    [
      activeSession,
      workbenchCodexControl,
      openSubagentsPanelTab,
      ensureActivePanelOpenWithoutRefresh,
    ],
  );

  const openAttachedThreadSessionResult = useCallback(
    async (
      threadId: string,
      requested?: Parameters<NonNullable<ThreadStageActions["onOpenThread"]>>[1],
    ): Promise<boolean> => {
      const isAtEntryPlace = holdPlace();
      const isSourceCurrent = () => isAtEntryPlace() && requested?.isSourceCurrent?.() !== false;
      if (!isSourceCurrent()) return false;
      // An Agent chat opens by its Session; a reference may name it by its execution root Thread.
      const runtimeSessionId = requested?.runtimeSessionId;
      if (runtimeSessionId || isAgentExecutionThreadId(threadId)) {
        const navigationRequest = ++runtimeNavigationRequestRef.current;
        const isCurrent = () =>
          navigationRequest === runtimeNavigationRequestRef.current && isSourceCurrent();
        // A chat the window holds with its execution binding opens without a read.
        let session =
          runtimeBound(
            knownSessions.find((candidate) =>
              runtimeSessionId
                ? candidate.id === runtimeSessionId
                : candidate.executionRef?.threadId === threadId,
            ),
          ) ?? null;
        if (!session && runtimeSessionId) {
          const cached = runtimeBound(findKnownChat(queryClient, runtimeSessionId)?.session);
          const domain = cached ?? (await sessionCatalog.readCurrent(runtimeSessionId));
          if (!isCurrent()) return false;
          if (!domain || domain.archived || !domain.executionRef)
            throw new Error("Conversation identity changed");
          if (!cached) sessionCatalog.seed(domain);
          session = presentWorkbenchSession({
            domain,
            scene: sessionCatalog.resolveScene(domain),
          });
        }
        if (!session) {
          // Core binds a Session to its root Thread only, so the Thread's summary names the chat.
          const summary = await readCodexThreadSummary(threadId);
          if (!isCurrent()) return false;
          if (!summary?.sessionId || summary.archived)
            throw new Error(
              getIntl().formatMessage({
                id: "lib.useWorkbenchSessionCommands.chatUnavailable",
                defaultMessage: "This chat is no longer available",
              }),
            );
          closePendingWorktreeRoute();
          openSessionEntry({ id: summary.sessionId, projectId: summary.projectId });
          return true;
        }
        const rootThreadId = session.executionRef?.threadId;
        if (!rootThreadId) throw new Error("Conversation identity changed");
        closePendingWorktreeRoute();
        selectSession(session);
        if (threadId === rootThreadId) return true;
        // A subagent's tab opens at once beside its chat; its inspection confirms it belongs there.
        return openSubagentsPanelTab(
          rootThreadId,
          requested?.subagent ?? {
            conversationId: threadId,
            displayName: "",
            agentRole: null,
            diffStats: null,
            spawnModel: null,
            status: "unknown",
            statusSummary: null,
          },
          session,
        );
      }
      const context = requested;
      const createdInput = context?.createdTarget
        ? createdThreadResolveInput(context.createdTarget)
        : context?.hostId
          ? { threadId, expectedHostId: context.hostId }
          : null;
      if (context?.createdTarget || context?.hostId) {
        if (!createdInput) return false;
        return openCreatedThreadSession({
          createdInput,
          context: { ...context, isSourceCurrent },
          queryClient,
          sessionCatalog,
          threadScopeIdentityRegistry,
          closePendingWorktreeRoute,
          selectSession,
          setSettingsPath,
          setLocalEnvironmentSettingsInitial,
          setAutomationsPath,
          setPendingWorktreeClientThreadId,
          openBackgroundAgentTab,
          openSubagentsPanelTab,
          inheritForkedScene,
        });
      }
      if (threadId.startsWith(CODEX_CLIENT_THREAD_ID_PREFIX)) {
        setSettingsPath(null);
        setLocalEnvironmentSettingsInitial(null);
        setAutomationsPath(null);
        setPendingWorktreeClientThreadId(threadId);
        return true;
      }
      if (context?.subagent) {
        const rootThreadId = activeSession?.thread?.threadId ?? null;
        if (rootThreadId) {
          return context.subagent.canInteract
            ? openBackgroundAgentTab(rootThreadId, context.subagent)
            : openSubagentsPanelTab(rootThreadId, context.subagent);
        }
      }

      const session =
        knownSessions.find(
          (candidate) =>
            (candidate.executionRef?.threadId ?? candidate.thread?.threadId) === threadId,
        ) ?? null;
      if (session) {
        closePendingWorktreeRoute();
        selectSession(session);
        return true;
      }

      try {
        const ensured = await sessionCatalog.ensureThreadSession(threadId);
        if (!ensured) {
          toast.info(
            getIntl().formatMessage({
              id: "lib.useWorkbenchSessionCommands.toast.chatUnavailable",
              defaultMessage: "That chat is not available",
            }),
            {
              id: `thread-open-unattached-${threadId}`,
            },
          );
          return false;
        }
        if (!isSourceCurrent()) return false;
        closePendingWorktreeRoute();
        selectSession(ensured);
        return true;
      } catch {
        toast.danger(
          getIntl().formatMessage({
            id: "lib.useWorkbenchSessionCommands.toast.openChatFailed",
            defaultMessage: "Failed to open chat",
          }),
        );
        return false;
      }
    },
    [
      activeSession?.thread?.threadId,
      closePendingWorktreeRoute,
      holdPlace,
      inheritForkedScene,
      knownSessions,
      openSessionEntry,
      openSubagentsPanelTab,
      openBackgroundAgentTab,
      selectSession,
      sessionCatalog,
      setAutomationsPath,
      setLocalEnvironmentSettingsInitial,
      setPendingWorktreeClientThreadId,
      setSettingsPath,
      queryClient,
      threadScopeIdentityRegistry,
    ],
  );

  const openAttachedThreadSession = useCallback<ThreadStageActions["onOpenThread"]>(
    async (threadId, context) => {
      await openAttachedThreadSessionResult(threadId, context);
    },
    [openAttachedThreadSessionResult],
  );

  const openResolvedPendingThreadSession = useCallback(
    async (
      clientThreadId: string,
      threadId: string,
      expectedHostId?: string,
      isSourceCurrent = holdPlace(),
    ): Promise<boolean> => {
      if (!isSourceCurrent()) return false;
      const resolution = await resolveCreatedThreadTarget({ clientThreadId, expectedHostId });
      if (
        !resolution?.ready ||
        resolution.threadId !== threadId ||
        (expectedHostId !== undefined && resolution.hostId !== expectedHostId)
      )
        return false;
      return openAttachedThreadSessionResult(threadId, {
        createdTarget: { clientThreadId, hostId: resolution.hostId },
        isSourceCurrent,
      });
    },
    [holdPlace, openAttachedThreadSessionResult],
  );

  const openAttachedThreadSessionById = useCallback(
    async (
      threadId: string,
      context?: Parameters<NonNullable<ThreadStageActions["onOpenThread"]>>[1],
    ) => {
      return await openAttachedThreadSessionResult(threadId, context);
    },
    [openAttachedThreadSessionResult],
  );

  /** Opens a scheduled run or Heartbeat chat without leaving Automations. */
  const presentAutomationChat = useCallback(
    async (sessionId: string, scheduledPath: (sessionId: string) => string): Promise<void> => {
      try {
        const session = await resolveChatSessionById(sessionId);
        selectSession(session, { scheduledPath: scheduledPath(session.id) });
      } catch (error) {
        toast.danger(
          getIntl().formatMessage({
            id: "lib.useWorkbenchSessionCommands.toast.openChatError",
            defaultMessage: "Could not open chat",
          }),
          {
            description: error instanceof Error ? error.message : undefined,
          },
        );
      }
    },
    [resolveChatSessionById, selectSession],
  );

  /** Starts a chat about an automation in its Project and shows it within Automations. */
  const replyAboutAutomation = useCallback(
    async (input: {
      readonly projectId: string | null;
      readonly prompt: string;
      readonly scheduledPath: (sessionId: string) => string;
    }): Promise<void> => {
      const isSourceCurrent = holdPlace();
      try {
        const session = await ensureDefaultDraftSessionForProject(input.projectId, {
          select: false,
        });
        await launchAgentRuntimeSession({
          projectId: input.projectId,
          sessionId: session.id,
          prompt: input.prompt,
        });
        await refreshProjectSessions(input.projectId);
        if (isSourceCurrent())
          selectSession(session, { scheduledPath: input.scheduledPath(session.id) });
      } catch (error) {
        toast.danger(
          getIntl().formatMessage({
            id: "lib.useWorkbenchSessionCommands.toast.replyFailed",
            defaultMessage: "Could not send reply",
          }),
          {
            description: error instanceof Error ? error.message : undefined,
          },
        );
        throw error;
      }
    },
    [
      ensureDefaultDraftSessionForProject,
      holdPlace,
      refreshProjectSessions,
      selectSession,
      launchAgentRuntimeSession,
    ],
  );

  const openProcessOutputInCurrentSession = useCallback(
    async (target: ProcessOutputPanelTarget): Promise<boolean> => {
      if (!activeSession?.thread || activeSession.thread.threadId !== target.threadId) return false;

      const leafId = resolveSessionPanelActiveLeafId(activeSession);
      const tabId = makeProcessOutputPanelTabId(target.threadId, target.itemId);
      const tab: ProcessOutputPanelTab = {
        processOutputPanel: true,
        id: tabId,
        sessionId: activeSession.id,
        projectId: activeSession.projectId,
        leafId,
        threadId: target.threadId,
        turnId: target.turnId ?? null,
        itemId: target.itemId,
        title: resolveProcessOutputPanelTitle(target.command),
        stateKey: Date.now(),
        command: target.command,
        cwd: target.cwd,
        terminalSessionId: target.terminalSessionId ?? null,
      };

      panelControllerRef.current.upsertEphemeralTab(tab);
      panelControllerRef.current.updatePanelCollapsedOverrides((current) => {
        const slotKey = makeWorkbenchSessionPanelSlotKey(activeSession.id);
        return {
          ...current,
          [slotKey]: false,
        };
      });
      await ensureActivePanelOpenWithoutRefresh();
      return true;
    },
    [activeSession, ensureActivePanelOpenWithoutRefresh],
  );

  const openProcessOutputForThread = useCallback(
    async (target: ProcessOutputPanelTarget) => {
      panelControllerRef.current.updatePendingProcessOutputOpen(target);
      await openAttachedThreadSession(target.threadId);
    },
    [openAttachedThreadSession],
  );

  useEffect(() => {
    if (!pendingProcessOutputOpen) return;
    if (
      !activeSession?.thread ||
      activeSession.thread.threadId !== pendingProcessOutputOpen.threadId
    )
      return;

    let cancelled = false;
    void openProcessOutputInCurrentSession(pendingProcessOutputOpen).then((opened) => {
      if (cancelled || !opened) return;
      panelControllerRef.current.updatePendingProcessOutputOpen((current) =>
        current === pendingProcessOutputOpen ? null : current,
      );
    });

    return () => {
      cancelled = true;
    };
  }, [activeSession?.thread, openProcessOutputInCurrentSession, pendingProcessOutputOpen]);

  const openProcessManagerOutput = useCallback(
    (row: CodexBackgroundTerminalProcessRow) => {
      const conversation = processManagerConversationsById[row.threadId] ?? null;
      const target = buildProcessOutputTargetFromManagerRow(row, conversation);
      void openProcessOutputForThread(target);
    },
    [openProcessOutputForThread, processManagerConversationsById],
  );

  const openTurnDiffFileInSidePanel = useCallback<
    NonNullable<ThreadStageActions["onOpenTurnDiffFileInSidePanel"]>
  >(
    async (target) => {
      await openWorkspaceFileTab({
        cwd: target.cwd,
        path: target.path,
        title: target.title,
        workspaceRoot: target.workspaceRoot,
        ...(target.line
          ? {
              location: {
                line: target.line,
                ...(target.column ? { column: target.column } : {}),
                ...(target.endLine ? { endLine: target.endLine } : {}),
                ...(target.endColumn ? { endColumn: target.endColumn } : {}),
              },
            }
          : {}),
      });
    },
    [openWorkspaceFileTab],
  );
  const forkSessionFromTurn = useCallback(
    async (input: {
      threadId: string;
      turnId: string;
      message: string;
      collaborationMode: CodexCollaborationModeKind;
    }) => {
      const isSourceCurrent = holdPlace();
      const sourceSession = [
        ...Object.values(sessionsByProject).flat(),
        ...projectlessSessions,
      ].find(
        (candidate) =>
          (candidate.executionRef?.threadId ?? candidate.thread?.threadId) === input.threadId,
      );
      if (!sourceSession) {
        throw new Error(
          getIntl().formatMessage({
            id: "lib.useWorkbenchSessionCommands.noProjectSession",
            defaultMessage: "This thread is not attached to a project session",
          }),
        );
      }

      const result = await sessionCatalog.fork(sourceSession, {
        target: "local",
        turnId: input.turnId,
        message: input.message,
        collaborationMode: input.collaborationMode,
      });
      if (isSourceCurrent()) openFork(result);
      if ("pendingWorktreeId" in result) return;
      // A message written for the fork waits in its composer even when the fork does not open.
      if (result.composerIntent?.prompt)
        composerDraftIntents.set(
          { kind: "session", sessionId: result.session.id },
          result.composerIntent,
        );
      // The selected task owns resume/hydration; it must not extend the source task's fork action.
      if (!result.session.executionRef)
        void workbenchCodexControl
          .requestThreadStreamSnapshot(result.threadId)
          .catch(() => undefined);
    },
    [
      holdPlace,
      openFork,
      projectlessSessions,
      sessionCatalog,
      sessionsByProject,
      workbenchCodexControl,
    ],
  );

  const forkSessionFromTurnIntoWorktree = useCallback(
    async (input: { threadId: string; targetTurnId: string; runtimeSessionId?: string }) => {
      const isSourceCurrent = holdPlace();
      const sourceSession = [
        ...Object.values(sessionsByProject).flat(),
        ...projectlessSessions,
      ].find((candidate) =>
        input.runtimeSessionId
          ? candidate.id === input.runtimeSessionId
          : (candidate.executionRef?.threadId ?? candidate.thread?.threadId) === input.threadId,
      );
      if (!sourceSession) {
        throw new Error(
          getIntl().formatMessage({
            id: "lib.useWorkbenchSessionCommands.noProjectSession",
            defaultMessage: "This thread is not attached to a project session",
          }),
        );
      }

      const runtimeSource = sourceSession.executionRef
        ? await agentRuntimeRuntime.inspect({
            sessionId: sourceSession.id,
            threadId: input.threadId,
          })
        : null;
      const localEnvironmentConfigPath = await resolveForkLocalEnvironmentConfigPath(
        runtimeSource?.thread.worktreePath ??
          sourceSession.thread?.cwd ??
          projects.find((project) => project.id === sourceSession.projectId)?.primaryWorkspaceRoot,
      );
      const result = await sessionCatalog.fork(sourceSession, {
        target: "newWorktree",
        sourceThreadId: input.threadId,
        turnId: input.targetTurnId,
        localEnvironmentConfigPath,
      });
      if (isSourceCurrent()) openFork(result);
    },
    [
      holdPlace,
      openFork,
      projectlessSessions,
      projects,
      resolveForkLocalEnvironmentConfigPath,
      sessionCatalog,
      sessionsByProject,
    ],
  );

  return {
    ensureDefaultDraftSessionForProject,
    linkPageToChat,
    handOffPageToChat,
    resolveChatSessionForThread,
    openProjectSessionById,
    openLinkedChat,
    openPageInNewChat,
    openPageInChat,
    showPagesInChat,
    sendPageToChat,
    startPageChat,
    startNewChatInProject,
    pressNewChat,
    chooseNewChatProject,
    startNewChatWithPrompt,
    addToChatComposer,
    openSidebarCommandPalette,
    openCommandPalette,
    createManualTab,
    activateReviewTab,
    openSubagentsPanelTab,
    openAttachedThreadSession,
    openResolvedPendingThreadSession,
    openAttachedThreadSessionById,
    presentAutomationChat,
    replyAboutAutomation,
    openProcessOutputInCurrentSession,
    openProcessManagerOutput,
    openTurnDiffFileInSidePanel,
    forkSessionFromTurn,
    forkSessionFromTurnIntoWorktree,
  };
}
