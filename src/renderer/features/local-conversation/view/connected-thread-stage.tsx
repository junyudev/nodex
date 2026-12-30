import { agentDefinition } from "../../../../shared/agents/registry";
import { getIntl, useIntl, type IntlShape } from "@/lib/i18n";
import { isHostedChat } from "@/lib/hosted-chat";
import { toastFailure } from "@/lib/failure-toast";
import {
  composerDraftIntents,
  useComposerDraftIntent,
  type ComposerChatKey,
} from "@/lib/composer-draft-intents";
import {
  readConversationFollowUpTurns,
  useConversationBodyPresentation,
} from "../use-conversation-body-presentation";
import { useShownConversationReadState } from "../use-shown-conversation-read-state";
import { ConversationTaskDialog } from "./conversation-task-dialog";
import { ConversationRuntimeContext } from "../conversation-runtime";
import { useCodexConversationTranscriptStructure } from "../normalized-transcript-hooks";
import { appScope, useScopeHandle } from "@/lib/maitai";
import { RouteScope } from "@/lib/workbench-ui-scopes";
import { openModal } from "@/lib/modal-registry";
import { useBackgroundSubagentRows } from "../use-background-subagent-rows";
import { NO_HEARTBEATS } from "../projection/thread-summary-panel-automation-model";
import {
  ConversationImageInputContext,
  resolveConversationImageInput,
} from "../conversation-image-input";
import { supportsConversationProviderControl } from "../conversation-provider-controls";
import { isLocalConversationWriterConflict } from "../conversation-attachment-state";
import {
  CHAT_RECONNECTING_NOTICE_DELAY_MS,
  chatCatchingUpNotice,
  chatConnectionSendGate,
  startedChatSendGate,
} from "../composer-send-gate";
import { resolveWorkspaceSearchContext } from "@/lib/workspace-search-context";
import { DEFAULT_CODEX_HOST_ID } from "../../../../shared/codex-host";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useId,
  useRef,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { MotionValue } from "motion/react";
import { gitRepositoryIdentityQueryOptions } from "@/lib/query-options";
import { sessionForkDestinations, type SessionForkDestination } from "@/lib/session-fork";
import {
  AppShellHeaderContentRegistrar,
  ConversationSkillsReloadRegistrar,
  WorkspaceSearchContextRegistrar,
  type ConversationSkillsReloadControl,
} from "@/lib/workbench-ui-scopes";
import { composerContextOperations } from "../composer-context-operations";
import { resolveCodexElectronDisplayThreadTitle } from "../../../../shared/codex-thread-title";
import { buildComposerShellModel } from "../projection/build-composer-shell-model";
import { selectPrimaryBackgroundConversationRequest } from "../conversation-request-helpers";
import { copyConversationMarkdown } from "../copy-conversation-markdown";
import {
  buildThreadBodyModel,
  resolveThreadStartProgressPresentation,
} from "../projection/build-thread-body-model";
import type {
  ThreadBodyPresentation,
  ThreadBodySurfaceModel,
  ComposerSendGate,
  ThreadBodyUiStateOverrides,
  ThreadFooterModel,
  ThreadStageActions,
  ThreadStageHeaderModel,
  ThreadStageRouteInput,
} from "../thread-stage-types";
import {
  useConversationBackgroundTerminalRows,
  useConversationCapabilityFlags,
  useConversationChildMemberships,
  useConversation,
  useConversationRuntime,
  useConversationAttachmentState,
  useConversationCollaborationMode,
  useConversationThreadSettings,
  useConversationCwd,
  useConversationPendingSteers,
  useConversationPrimaryRequest,
  useConversationQueuedFollowUps,
  useConversationRequests,
  useConversationResumeState,
  useConversationStreamRole,
  useConversationStatusActiveFlags,
  useConversationStatusType,
  useConversationSubset,
  useConversationSummaryFields,
  useConversationTurns,
  useCodexDictationState,
  useCodexAppServerManagerForConversationId,
  useConversationParentThreadId,
  useConversationAgentNickname,
  useLocalConversationAccount,
  useLocalConversationConnection,
} from "../local-conversation-store";
import { useConversationRuntimeHistory } from "../conversation-runtime-hooks";
import { LocalConversationFooter } from "./local-conversation-footer";
import { DecisionRunRecordNotice } from "./decision-run-record-notice";
import { EnsureLocalConversationThreadScrollController } from "./local-conversation-thread-scroll-controller";
import type { FloatingComposerPlacement } from "@/features/floating-composer/floating-composer";
import { LocalConversationNewThreadHomeScreen } from "./local-conversation-new-thread-home-screen";
import { LocalConversationStageScreen } from "./local-conversation-stage-screen";
import { CodexAfterPaintMarker } from "../codex-turn-first-response-view";
import { codexTurnFirstResponseTracker } from "../codex-turn-first-response";
import { RemoteHostedPipHostLayoutReporter } from "./remote-hosted-pip-host-layout-reporter";
import { InlineVisualizationSurfaceProvider } from "./inline-visualization-window";
import { ThreadStageHeader } from "./local-conversation-stage-header";
import { LocalConversationThreadBody } from "./local-conversation-thread-body";
import { useRightPanelComposerPresentation } from "./right-panel-composer-presentation";
import { SideChatStageActions } from "./side-chat-stage-actions";
import { useElapsed } from "@/lib/use-elapsed";
import { ThreadMoveDialog } from "./thread-move-dialog";
import { useWorkspaceSendGate } from "./workspace-send-gate";
import { useReconnectWhenShown } from "./use-reconnect-when-shown";
import { NewThreadHomeHero } from "./new-thread-home-hero";
import { ThreadFloatingSummaryPanel, ThreadSummaryPanelBoundary } from "./summary-panel";
import { usePublishThreadSummaryContent } from "./summary-panel/thread-summary-content";
import { createCodexBackgroundTerminalTasks } from "../codex-background-tasks";
import {
  resolveChildConversationIds,
  resolveEffectiveThreadStageSettings,
} from "./connected-thread-stage-model";
import {
  codexComposerChatGptConversationsListQueryOptions,
  codexComposerPluginsListQueryOptions,
  codexComposerSitesListQueryOptions,
  codexComposerSkillsListQueryOptions,
  mcpAppsQueryOptions,
} from "@/lib/query-options";
import {
  useAcknowledgeOutgoingMessage,
  useOutgoingMessagesSnapshot,
  useQueueVisibilityCutoff,
  useOutgoingFollowUps,
  useOutgoingMessage,
  useOutgoingMessageTurns,
} from "../../conversation-launch/use-outgoing-message";
import {
  projectOutgoingFollowUps,
  selectOutgoingFollowUps,
  outgoingMessageOwner,
  buildOutgoingMessagePresentationTurn,
  type OutgoingMessage,
} from "../../conversation-launch/outgoing-message-owner";
import type { CodexConversationTurn } from "../../../lib/types";
import { useRuntimeExecutionLocation } from "@/lib/use-session-execution";

export type ConnectedThreadStageInput = Omit<
  ThreadStageRouteInput,
  | "conversation"
  | "parentTurns"
  | "knownConversationsById"
  | "connection"
  | "account"
  | "composerIntent"
  | "primaryRequest"
>;

function useRetainedConversation(
  conversationId: string | null,
  active: boolean,
  foreground = false,
  preferredHostId?: string | null,
): void {
  const runtime = useConversationRuntime(conversationId, preferredHostId);
  useEffect(() => {
    if (!conversationId || !active) return;
    return runtime.retain(conversationId, foreground);
  }, [runtime, conversationId, active, foreground]);
}

function usePresentedConversationIds(
  conversationIds: readonly string[],
  preferredHostId?: string | null,
): void {
  const runtime = useConversationRuntime(conversationIds[0] ?? null, preferredHostId);
  const surfaceId = `connected-thread-stage:${useId()}`;
  const currentIdsRef = useRef(new Map<string, typeof runtime>());
  const updateQueueRef = useRef<Promise<void>>(Promise.resolve());
  const updatePresentedIds = useEffectEvent((nextIds: readonly string[]) => {
    const next = new Set(nextIds.map((conversationId) => conversationId.trim()).filter(Boolean));
    const current = currentIdsRef.current;
    const sameSource = (previous: typeof runtime | undefined) =>
      previous?.kind === runtime.kind && previous.hostId === runtime.hostId;
    const removed = [...current].filter(([id, source]) => !next.has(id) || !sameSource(source));
    const added = [...next].filter((id) => !sameSource(current.get(id)));
    currentIdsRef.current = new Map(
      [...next].map((id) => [id, sameSource(current.get(id)) ? current.get(id)! : runtime]),
    );
    updateQueueRef.current = updateQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        for (const [conversationId, source] of removed) {
          await source.setPresented(conversationId, surfaceId, false).catch(() => undefined);
        }
        for (const conversationId of added) {
          await runtime.setPresented(conversationId, surfaceId, true).catch(() => undefined);
        }
      });
  });

  useEffect(() => {
    updatePresentedIds(conversationIds);
  }, [conversationIds]);

  useEffect(
    () => () => {
      updatePresentedIds([]);
    },
    [],
  );
}

interface ConnectedThreadStageProps extends ConnectedThreadStageInput {
  /** Imported native history has no Nodex execution owner. Read capabilities remain available. */
  executionAvailable?: boolean;
  /** How Nodex made one decision: its history reads like a chat but never takes a message. */
  decisionRecord?: boolean;
  visualizationSurfaceId?: string;
  actions: ThreadStageActions;
  composerScopeIdentity?: string | null;
  onForkFromTurnIntoWorktree?: (input: { threadId: string; targetTurnId: string }) => Promise<void>;
  initialUiState?: ThreadBodyUiStateOverrides;
  backgroundAgentDetail?: boolean;
  backgroundAgentCanInteract?: boolean;
  rightPanelComposerOverlayEnabled?: boolean;
  rightPanelComposerOverlayPlacement?: FloatingComposerPlacement;
  turnDiffHoverPreviewDisabled?: boolean;
  summaryPanelMounted?: boolean;
  summaryPanelOpen?: boolean;
  summaryPanelHideImmediately?: boolean;
  summaryPanelContentShift?: MotionValue<number>;
  routeActive?: boolean;
  threadBodyVisible?: boolean;
  presentation?: "primary" | "panel";
}

function resolveThreadTitle(
  input: ConnectedThreadStageInput,
  summary: ReturnType<typeof useConversationSummaryFields>,
  activeThreadId: string | null,
  intl: IntlShape,
): string {
  if (input.sideChatContext?.tabTitle) {
    return input.sideChatContext.tabTitle;
  }

  return resolveCodexElectronDisplayThreadTitle({
    threadName: summary.threadName || input.activeThreadSummary?.threadName,
    threadPreview:
      summary.threadPreview ||
      input.activeThreadSummary?.threadPreview ||
      input.newThreadTarget?.threadTitle,
    fallback:
      input.isNewThreadTab || activeThreadId
        ? intl.formatMessage({
            id: "conversation.connectedThreadStage.newThread",
            defaultMessage: "New thread",
          })
        : intl.formatMessage({
            id: "conversation.connectedThreadStage.noThread",
            defaultMessage: "No thread",
          }),
  });
}

function resolveConnectedStageActiveThreadId(input: ConnectedThreadStageInput): string | null {
  if (input.activeThreadId && !input.isNewThreadTab) {
    return input.activeThreadId;
  }

  if (!input.isNewThreadTab || input.threadStartProgress?.phase !== "ready") {
    return null;
  }

  const readyThreadId = input.threadStartProgress.threadId?.trim();
  return readyThreadId ? readyThreadId : null;
}

/**
 * Where a fork of this chat can run, as the header's Fork menu and the Composer's Fork command
 * both offer it.
 */
function useThreadForkDestinations(input: {
  readonly activeThreadId: string | null;
  readonly isWorktree: boolean;
  readonly stage: ConnectedThreadStageInput;
  readonly actions: ThreadStageActions;
}): readonly SessionForkDestination[] {
  const activeSummary =
    input.stage.activeThreadSummary?.threadId === input.activeThreadId
      ? input.stage.activeThreadSummary
      : null;
  const cwd = useConversationCwd(input.activeThreadId) ?? activeSummary?.cwd ?? null;
  const canUseLocalRepository = Boolean(
    !isHostedChat() &&
    input.actions.onForkThread &&
    cwd &&
    (activeSummary?.executionHostId ?? DEFAULT_CODEX_HOST_ID) === DEFAULT_CODEX_HOST_ID,
  );
  const repositoryIdentity = useQuery({
    ...gitRepositoryIdentityQueryOptions(cwd ?? ""),
    enabled: canUseLocalRepository,
    retry: false,
  });
  return sessionForkDestinations({
    isWorktree: input.isWorktree,
    canCreateWorktree: canUseLocalRepository && Boolean(repositoryIdentity.data),
  });
}

function ConnectedThreadStageHeader({
  activeThreadId,
  forkDestinations,
  input,
  actions,
}: {
  activeThreadId: string | null;
  forkDestinations: readonly SessionForkDestination[];
  input: ConnectedThreadStageInput;
  actions: ThreadStageActions;
}) {
  const intl = useIntl();
  const summaryFields = useConversationSummaryFields(activeThreadId);
  const activeSummary =
    input.activeThreadSummary?.threadId === activeThreadId ? input.activeThreadSummary : null;
  const cwd = useConversationCwd(activeThreadId) ?? activeSummary?.cwd ?? null;
  const parentConversationId = useConversationParentThreadId(activeThreadId);
  const agentNickname = useConversationAgentNickname(activeThreadId);
  const subagentName =
    (parentConversationId ?? activeSummary?.source?.parentThreadId)
      ? agentNickname?.trim().replace(/^@/u, "").trim() || null
      : null;
  const title = resolveThreadTitle(input, summaryFields, activeThreadId, intl);
  const handleCopyConversationMarkdown = useCallback(async () => {
    if (!activeThreadId) return;
    await copyConversationMarkdown({
      conversationId: activeThreadId,
      executionHostId: input.activeThreadSummary?.executionHostId ?? null,
      parentConversationId,
      title,
    });
  }, [activeThreadId, input.activeThreadSummary?.executionHostId, parentConversationId, title]);

  const headerActions = useMemo<ThreadStageActions>(
    () => ({
      ...actions,
      ...(activeThreadId && !actions.onCopyConversationMarkdown
        ? { onCopyConversationMarkdown: handleCopyConversationMarkdown }
        : {}),
    }),
    [actions, activeThreadId, handleCopyConversationMarkdown],
  );

  const model = useMemo<ThreadStageHeaderModel>(
    () => ({
      projectId: summaryFields.projectId ?? input.projectId,
      sessionId: input.sessionId ?? null,
      threadId: summaryFields.threadId ?? input.activeThreadSummary?.threadId ?? activeThreadId,
      title,
      cwd,
      pinned: input.threadPinned,
      snooze: input.threadSnooze ?? null,
      subagentName,
      shortcuts: input.threadActionShortcuts,
      showSideChatAction: Boolean(
        activeThreadId && !input.sideChatContext && actions.onOpenSideChat,
      ),
      forkDestinations,
    }),
    [
      activeThreadId,
      actions.onOpenSideChat,
      cwd,
      input,
      summaryFields,
      title,
      subagentName,
      forkDestinations,
    ],
  );

  return <ThreadStageHeader model={model} actions={headerActions} provider={input.provider} />;
}

interface ConnectedThreadStageBodyProps {
  activeThreadId: string | null;
  input: ConnectedThreadStageInput;
  actions: ThreadStageActions;
  composerScopeIdentity: string | null;
  onForkFromTurnIntoWorktree?: (input: { threadId: string; targetTurnId: string }) => Promise<void>;
  isWorktreeThread: boolean;
  contentShiftX?: MotionValue<number>;
  footer?: ReactNode;
  initialUiState?: ThreadBodyUiStateOverrides;
  transcriptVisible?: boolean;
  turnDiffHoverPreviewDisabled?: boolean;
  presentedTurns?: CodexConversationTurn[];
  outgoingMessage?: OutgoingMessage | null;
  readOnly?: boolean;
  presentation?: ThreadBodyPresentation;
}

function ConnectedThreadStageBody({
  activeThreadId,
  input,
  actions,
  composerScopeIdentity,
  onForkFromTurnIntoWorktree,
  isWorktreeThread,
  contentShiftX,
  footer,
  initialUiState,
  transcriptVisible = true,
  turnDiffHoverPreviewDisabled = false,
  presentedTurns,
  outgoingMessage = null,
  readOnly = false,
  presentation = "main",
}: ConnectedThreadStageBodyProps) {
  const intl = useIntl();
  const parentThreadId = useConversationParentThreadId(activeThreadId);
  const parentTurns = useConversationTurns(parentThreadId);
  const bodyPresentation = useConversationBodyPresentation(activeThreadId, parentTurns);
  const canonicalTurns = bodyPresentation.turns;
  const turns = presentedTurns ?? canonicalTurns;
  const { structure: transcriptStructure } =
    useCodexConversationTranscriptStructure(activeThreadId);
  useAcknowledgeOutgoingMessage(
    {
      projectId: input.projectId,
      sessionId: input.sessionId ?? input.newThreadTarget?.sessionId ?? null,
      threadId: activeThreadId,
    },
    canonicalTurns,
    presentation === "main" && activeThreadId !== null && !input.isNewThreadTab,
    transcriptStructure?.turns,
  );
  const preferredHostId = input.activeThreadSummary?.executionHostId ?? null;
  const runtime = useConversationRuntime(activeThreadId, preferredHostId);
  const manager = useCodexAppServerManagerForConversationId(activeThreadId, preferredHostId);
  const hostId = manager.getHostId();
  const conversationSnapshot = useConversation(activeThreadId);
  const requests = bodyPresentation.requests;
  const cwd = useConversationCwd(activeThreadId);
  const resumeState = useConversationResumeState(activeThreadId);
  const attachmentState = useConversationAttachmentState(activeThreadId);
  const statusType = useConversationStatusType(activeThreadId);
  const summaryFields = useConversationSummaryFields(activeThreadId);
  const archived = input.activeThreadSummary?.archived === true || summaryFields.archived;
  const liveCapabilityFlags = useConversationCapabilityFlags(activeThreadId);
  const capabilityFlags = useMemo(
    () =>
      readOnly
        ? { ...liveCapabilityFlags, canEditUserTurns: false, canForkFromTurn: false }
        : liveCapabilityFlags,
    [liveCapabilityFlags, readOnly],
  );
  const childMemberships = useConversationChildMemberships(activeThreadId);
  const backgroundAgentRows = useBackgroundSubagentRows(activeThreadId, preferredHostId);
  const actionsWithAttachmentRetry = useMemo<ThreadStageActions>(
    () => ({
      ...actions,
      onRetryThreadAttachment: async (threadId) => {
        if (readOnly) {
          await runtime.loadHistory(threadId).catch(() => null);
          return;
        }
        await runtime.resume(threadId).catch(() => null);
      },
    }),
    [actions, runtime, readOnly],
  );

  const outgoingFollowUps = useOutgoingFollowUps(activeThreadId);
  const transcriptMessage =
    outgoingMessage ?? outgoingFollowUps.find((message) => message.followUp === "steer") ?? null;
  // Compared by value: the provider rebuilds its presentation object on every render.
  const emptyHistoryTitle = input.provider?.emptyHistory?.title;
  const emptyHistoryDescription = input.provider?.emptyHistory?.description;
  const body = useMemo(
    () =>
      buildThreadBodyModel(
        {
          activeThreadId,
          conversation: bodyPresentation.fallbackConversation,
          conversationPresentation: bodyPresentation.presentation,
          attachmentState,
          activeThreadArchived: archived,
          parentTurns,
          isNewThreadTab: input.isNewThreadTab,
          newThreadTarget: input.newThreadTarget,
          threadStartProgress: input.threadStartProgress,
          outgoingMessage: transcriptMessage,
          readOnly,
          emptyHistory:
            emptyHistoryTitle === undefined || emptyHistoryDescription === undefined
              ? null
              : { title: emptyHistoryTitle, description: emptyHistoryDescription },
        },
        intl,
      ),
    [
      intl,
      emptyHistoryTitle,
      emptyHistoryDescription,
      activeThreadId,
      attachmentState,
      archived,
      bodyPresentation.fallbackConversation,
      bodyPresentation.presentation,
      input.isNewThreadTab,
      input.newThreadTarget,
      input.threadStartProgress,
      parentTurns,
      transcriptMessage,
      readOnly,
    ],
  );

  const liveModel = useConversationThreadSettings(activeThreadId)?.model;
  const imageInput = useMemo(
    () =>
      resolveConversationImageInput({
        provider: input.provider,
        availableModels: input.availableModels,
        selectedModel: liveModel ?? input.selectedModel,
      }),
    [input.availableModels, input.provider, input.selectedModel, liveModel],
  );
  const history = useConversationRuntimeHistory(runtime, activeThreadId, conversationSnapshot);
  const outgoingMessageTurn = outgoingMessage
    ? buildOutgoingMessagePresentationTurn(outgoingMessage)
    : null;
  const model = useMemo<ThreadBodySurfaceModel>(
    () => ({
      skills: input.provider?.skills,
      projectId: input.projectId,
      hostId,
      composerScopeIdentity,
      composerChatKey:
        input.composerChatKey ??
        (input.sessionId
          ? { kind: "session", sessionId: input.sessionId }
          : activeThreadId
            ? { kind: "remote-thread", hostId, threadId: activeThreadId }
            : null),
      sessionId: input.sessionId ?? null,
      threadId: activeThreadId,
      isSideChat: Boolean(input.sideChatContext),
      cwd,
      turns,
      outgoingMessageTurn,
      turnPagination: conversationSnapshot?.turnPagination ?? null,
      historyRows: conversationSnapshot?.historyRows,
      history,
      historyTopologyGeneration: conversationSnapshot?.historyTopologyGeneration,
      turnItemsPaginationById: conversationSnapshot?.turnItemsPaginationById,
      requests,
      canonicalRequests: bodyPresentation.canonicalRequests,
      resumeState,
      attachmentState,
      statusType,
      capabilityFlags,
      body,
      parentTurns,
      childMemberships,
      backgroundAgentRows,
      parentModel:
        conversationSnapshot?.canonicalState?.latestModel ??
        conversationSnapshot?.latestThreadSettings?.model ??
        null,
      projectWorkspacePath: input.projectWorkspacePath ?? null,
      projectlessOutputDirectory: conversationSnapshot?.projectlessOutputDirectory ?? null,
      searchOpenTick: input.searchOpenTick,
      threadStartProgress: input.threadStartProgress,
    }),
    [
      activeThreadId,
      body,
      backgroundAgentRows,
      capabilityFlags,
      childMemberships,
      composerScopeIdentity,
      conversationSnapshot?.canonicalState?.latestModel,
      conversationSnapshot?.latestThreadSettings?.model,
      conversationSnapshot?.turnPagination,
      conversationSnapshot?.historyRows,
      history,
      conversationSnapshot?.historyTopologyGeneration,
      conversationSnapshot?.turnItemsPaginationById,
      bodyPresentation.canonicalRequests,
      cwd,
      input.projectId,
      input.provider?.skills,
      input.sessionId,
      input.composerChatKey,
      hostId,
      input.projectWorkspacePath,
      conversationSnapshot?.projectlessOutputDirectory,
      input.searchOpenTick,
      input.sideChatContext,
      input.threadStartProgress,
      parentTurns,
      requests,
      resumeState,
      attachmentState,
      statusType,
      turns,
      outgoingMessageTurn,
    ],
  );

  return (
    <ConversationImageInputContext value={imageInput}>
      <LocalConversationThreadBody
        model={model}
        actions={actionsWithAttachmentRetry}
        isWorktreeThread={isWorktreeThread}
        onForkFromTurnIntoWorktree={onForkFromTurnIntoWorktree}
        contentShiftX={contentShiftX}
        footer={footer}
        resolveHistoryImage={input.provider?.resolveHistoryImage}
        resolveRuntimeAttachment={input.provider?.resolveRuntimeAttachment}
        nativeToolOutputThreadId={input.provider?.nativeToolOutputThreadId}
        initialUiState={initialUiState}
        transcriptVisible={transcriptVisible}
        planSidePanelState={input.planSidePanelState ?? null}
        turnDiffHoverPreviewDisabled={turnDiffHoverPreviewDisabled}
        presentation={presentation}
      />
    </ConversationImageInputContext>
  );
}

type ConnectedFloatingThreadTranscriptProps = Omit<
  ConnectedThreadStageBodyProps,
  | "contentShiftX"
  | "footer"
  | "initialUiState"
  | "transcriptVisible"
  | "turnDiffHoverPreviewDisabled"
  | "presentedTurns"
  | "outgoingMessage"
  | "presentation"
>;

/**
 * The chat, read inside an expanded floating composer, including a first message still being
 * sent. It stays mounted while the composer is minimized and marks the conversation read only
 * while the composer is shown, as the main Conversation does while visible.
 */
function ConnectedFloatingThreadTranscript(props: ConnectedFloatingThreadTranscriptProps) {
  const { activeThreadId, input } = props;
  const { turns } = useConversationBodyPresentation(activeThreadId);
  const outgoing = useOutgoingMessageTurns(
    {
      projectId: input.projectId,
      sessionId: input.sessionId ?? input.newThreadTarget?.sessionId ?? null,
      threadId: activeThreadId,
    },
    turns,
  );
  const { visible: composerShown } = useRightPanelComposerPresentation();
  const { onReadInteraction } = useShownConversationReadState({
    conversationId: activeThreadId,
    summary: input.activeThreadSummary,
    shown: composerShown,
  });
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onPointerDownCapture={onReadInteraction}
      onKeyDownCapture={onReadInteraction}
    >
      <ConnectedThreadStageBody
        {...props}
        presentation="floating"
        turnDiffHoverPreviewDisabled={true}
        presentedTurns={outgoing.turns}
        outgoingMessage={outgoing.submission}
      />
    </div>
  );
}

export function ConnectedThreadStageFooter({
  activeThreadId,
  input,
  actions,
  composerScopeIdentity,
  variant = "thread",
  rightPanelComposerOverlayEnabled = false,
  composerDock = false,
  rightPanelComposerOverlayPlacement,
  rightPanelComposerLeadingContent,
  floatingTranscript,
  worktreeSendGate = null,
  forkDestinations,
}: {
  activeThreadId: string | null;
  input: ConnectedThreadStageInput;
  actions: ThreadStageActions;
  composerScopeIdentity: string | null;
  /** Where a fork can run; a single local fork when not given. */
  forkDestinations?: readonly SessionForkDestination[];
  variant?: "thread" | "newThreadHome";
  rightPanelComposerOverlayEnabled?: boolean;
  composerDock?: boolean;
  rightPanelComposerOverlayPlacement?: FloatingComposerPlacement;
  rightPanelComposerLeadingContent?: ReactNode;
  /** The chat an expanded floating composer shows, once it exists or is being started. */
  floatingTranscript?: ReactNode;
  /** What the chat's worktree keeps it from sending; it comes before the chat's connection. */
  worktreeSendGate?: ComposerSendGate | null;
}) {
  const intl = useIntl();
  const preferredHostId = input.activeThreadSummary?.executionHostId ?? null;
  const runtime = useConversationRuntime(activeThreadId, preferredHostId);
  const connection = useLocalConversationConnection(activeThreadId);
  const hostId = useCodexAppServerManagerForConversationId(
    activeThreadId,
    preferredHostId,
  ).getHostId();
  const bodyPresentation = useConversationBodyPresentation(activeThreadId);
  // A message on its way counts as the chat's reply in progress: Stop applies to it and a
  // follow-up waits behind it.
  const outgoingMessage = useOutgoingMessageTurns(
    { projectId: input.projectId, sessionId: input.sessionId ?? null, threadId: activeThreadId },
    bodyPresentation.turns,
  );
  const turns = activeThreadId === null ? bodyPresentation.turns : outgoingMessage.turns;
  const conversationSnapshot = useConversation(activeThreadId);
  const requests = bodyPresentation.requests;
  const cwd = useConversationCwd(activeThreadId);
  const resumeState = useConversationResumeState(activeThreadId);
  const attachmentState = useConversationAttachmentState(activeThreadId);
  const statusType = useConversationStatusType(activeThreadId);
  const statusActiveFlags = useConversationStatusActiveFlags(activeThreadId);
  const summaryFields = useConversationSummaryFields(activeThreadId);
  const archived = input.activeThreadSummary?.archived === true || summaryFields.archived;
  const childMemberships = useConversationChildMemberships(activeThreadId);
  const pendingSteers = useConversationPendingSteers(activeThreadId);
  const queue = useConversationQueuedFollowUps(activeThreadId);
  const outgoingSnapshot = useOutgoingMessagesSnapshot();
  const { confirmedQueueTimes } = outgoingSnapshot;
  const queuedFollowUpProjection = useMemo(() => {
    if (!confirmedQueueTimes) return queue;
    return {
      ...queue,
      entries: queue.entries.map((entry) => {
        const submittedAt = confirmedQueueTimes.get(entry.clientUserMessageId);
        return submittedAt === undefined ? entry : { ...entry, createdAtMs: submittedAt };
      }),
    };
  }, [confirmedQueueTimes, queue]);
  const { entries: queuedFollowUps } = queuedFollowUpProjection;
  const backgroundTerminalRows = useConversationBackgroundTerminalRows(activeThreadId);
  const sessionId = input.sessionId ?? input.newThreadTarget?.sessionId ?? null;
  const composerChatKey = useMemo<ComposerChatKey | null>(
    () =>
      input.composerChatKey ??
      (sessionId
        ? { kind: "session", sessionId }
        : activeThreadId
          ? { kind: "remote-thread", hostId, threadId: activeThreadId }
          : null),
    [input.composerChatKey, sessionId, activeThreadId, hostId],
  );
  const composerIntent = useComposerDraftIntent(composerChatKey);
  useLayoutEffect(() => {
    if (composerChatKey && activeThreadId && !input.sideChatContext) {
      composerDraftIntents.adoptResolvedWorktree(composerChatKey, hostId, activeThreadId);
    }
  }, [activeThreadId, composerChatKey, hostId, input.sideChatContext]);
  const primaryRequest = useConversationPrimaryRequest(activeThreadId);
  const liveCollaborationMode = useConversationCollaborationMode(activeThreadId);
  const liveThreadSettings = useConversationThreadSettings(activeThreadId);
  const account = useLocalConversationAccount();
  const dictation = useCodexDictationState();

  // A hosted chat's workspace is on its Space host; no path here belongs to it.
  const hostedChat = isHostedChat();
  const workspaceSearchContext = useMemo(
    () =>
      hostedChat
        ? null
        : resolveWorkspaceSearchContext({
            hostId,
            projectRoots:
              hostId === DEFAULT_CODEX_HOST_ID
                ? (input.projectWorkspaceRoots ??
                  (input.projectWorkspacePath ? [input.projectWorkspacePath] : []))
                : (conversationSnapshot?.canonicalState?.currentPermissions
                    ?.runtimeWorkspaceRoots ?? []),
            executionCwd: cwd ?? input.newThreadTarget?.runInEnvironmentPath ?? null,
            workspaceBrowserRoot: conversationSnapshot?.projectlessWorkspaceBrowserRoot ?? null,
            isWorktree:
              Boolean(summaryFields.managedWorktreePath) ||
              input.newThreadTarget?.runInTarget === "newWorktree",
          }),
    [
      hostedChat,
      hostId,
      input.projectWorkspaceRoots,
      input.projectWorkspacePath,
      cwd,
      input.newThreadTarget?.runInEnvironmentPath,
      input.newThreadTarget?.runInTarget,
      conversationSnapshot?.projectlessWorkspaceBrowserRoot,
      conversationSnapshot?.canonicalState?.currentPermissions?.runtimeWorkspaceRoots,
      summaryFields.managedWorktreePath,
    ],
  );
  const composerPluginCwds = workspaceSearchContext?.skillRoots ?? [];
  const queryClient = useQueryClient();
  // The composer's catalogs come from this desktop's own Codex; a hosted chat's are its host's.
  const desktopCatalogs =
    agentDefinition(runtime.kind).capabilities.desktopCatalogs === true && !hostedChat;
  const composerPluginsQuery = useQuery({
    ...codexComposerPluginsListQueryOptions(composerPluginCwds, hostId),
    enabled: desktopCatalogs && workspaceSearchContext !== null,
  });
  const composerSkillsQuery = useQuery({
    ...codexComposerSkillsListQueryOptions(composerPluginCwds, hostId),
    enabled: desktopCatalogs && workspaceSearchContext !== null,
  });
  const composerAppsQuery = useQuery({
    ...mcpAppsQueryOptions(),
    enabled: desktopCatalogs,
  });
  const composerSitesQuery = useQuery({
    ...codexComposerSitesListQueryOptions(),
    enabled: desktopCatalogs,
  });
  const composerChatGptConversationsQuery = useQuery({
    ...codexComposerChatGptConversationsListQueryOptions(""),
    enabled: desktopCatalogs,
  });
  const { refetch: refetchComposerPlugins } = composerPluginsQuery;
  const { refetch: refetchComposerSkills } = composerSkillsQuery;
  const claudeSkillsReload =
    input.provider?.kind === "claudeAgent" ? input.provider.refreshSkills : null;
  // A hosted chat's skills are its host's: reloading asks the host's catalog again.
  const hostedSkillsReload = hostedChat ? (input.provider?.refreshSkills ?? null) : null;
  const skillsReloadControl = useMemo<ConversationSkillsReloadControl | null>(() => {
    if (hostedSkillsReload)
      return {
        provider: runtime.kind === "claudeAgent" ? "claude" : "codex",
        reload: hostedSkillsReload,
      };
    if (runtime.kind !== "codex") {
      return runtime.kind === "claudeAgent" && claudeSkillsReload
        ? { provider: "claude", reload: claudeSkillsReload }
        : null;
    }
    if (!desktopCatalogs) return null;
    if (!workspaceSearchContext) return null;
    const { hostId: executionHostId, skillRoots } = workspaceSearchContext;
    const options = codexComposerSkillsListQueryOptions(skillRoots, executionHostId);
    return {
      provider: "codex",
      reload: async () => {
        const skills = await composerContextOperations.reloadSkills(executionHostId, skillRoots);
        queryClient.setQueryData(options.queryKey, skills);
      },
    };
  }, [
    runtime.kind,
    claudeSkillsReload,
    hostedSkillsReload,
    desktopCatalogs,
    workspaceSearchContext,
    queryClient,
  ]);
  const onComposerCapabilitiesChanged = actions.onComposerCapabilitiesChanged;
  const refreshComposerCapabilities = useCallback(async () => {
    // Only this desktop's own Codex catalogs refetch here; refetching ignores `enabled`.
    if (!desktopCatalogs) {
      await onComposerCapabilitiesChanged?.();
      return;
    }
    await Promise.all([refetchComposerPlugins(), refetchComposerSkills()]);
  }, [
    desktopCatalogs,
    refetchComposerPlugins,
    refetchComposerSkills,
    onComposerCapabilitiesChanged,
  ]);
  const actionsWithComposerCapabilityRefresh = useMemo<ThreadStageActions>(
    () => ({
      ...actions,
      onComposerCapabilitiesChanged: refreshComposerCapabilities,
    }),
    [actions, refreshComposerCapabilities],
  );
  const backgroundAgentRows = useBackgroundSubagentRows(activeThreadId, preferredHostId);
  const childThreadIds = useMemo(
    () => [
      ...new Set([
        ...resolveChildConversationIds(activeThreadId, childMemberships),
        ...backgroundAgentRows.map((row) => row.conversationId),
      ]),
    ],
    [activeThreadId, childMemberships, backgroundAgentRows],
  );
  const knownConversationsById = useConversationSubset(childThreadIds);

  const outgoingFollowUps = selectOutgoingFollowUps(outgoingSnapshot, activeThreadId);
  const queueCutoff = useQueueVisibilityCutoff(queuedFollowUps);
  const followUps = useMemo(
    () =>
      projectOutgoingFollowUps({
        followUps: outgoingFollowUps,
        turns: readConversationFollowUpTurns(bodyPresentation.structure, bodyPresentation.turns),
        ...(queue.completePageSequence !== undefined
          ? { durableQueueRevision: queue.completePageSequence }
          : {}),
        durableQueue: queuedFollowUps.map((row) => ({
          clientUserMessageId: row.clientUserMessageId,
          mature: row.createdAtMs <= queueCutoff || row.pause?.kind === "failed",
        })),
      }),
    [
      bodyPresentation.structure,
      bodyPresentation.turns,
      outgoingFollowUps,
      queue.completePageSequence,
      queueCutoff,
      queuedFollowUps,
    ],
  );
  useEffect(() => {
    for (const clientId of followUps.retire) outgoingMessageOwner.retire(clientId);
  }, [followUps.retire]);
  const composerShell = useMemo(
    () =>
      buildComposerShellModel(
        {
          threadId: activeThreadId,
          turns,
          requests,
          canonicalRequests: bodyPresentation.canonicalRequests,
          outgoingFollowUps: followUps.outgoingQueue,
          queuedFollowUpProjection,
          queueVisibilityCutoff: queueCutoff,
          backgroundAgentRows,
          childMemberships,
          statusType,
          statusActiveFlags,
          knownConversationsById,
          primaryRequest,
        },
        intl,
      ),
    [
      intl,
      activeThreadId,
      backgroundAgentRows,
      childMemberships,
      bodyPresentation.canonicalRequests,
      knownConversationsById,
      followUps.outgoingQueue,
      queueCutoff,
      primaryRequest,
      queuedFollowUpProjection,
      requests,
      statusActiveFlags,
      statusType,
      turns,
    ],
  );

  const activeTurn = useMemo(
    () => [...turns].reverse().find((turn) => turn.status === "inProgress") ?? null,
    [turns],
  );
  const selectedExecutionProfile = input.selectedExecutionProfile ?? null;
  const savedExecutionProfile = input.activeThreadSummary?.executionProfile ?? null;
  const liveModel = liveThreadSettings?.model;
  const liveReasoningEffort = liveThreadSettings?.reasoningEffort;
  const liveServiceTier = liveThreadSettings?.serviceTier;
  const executionProfile = useMemo(() => {
    if (!activeThreadId) return selectedExecutionProfile;
    if (!liveModel) return savedExecutionProfile;
    return {
      modelId: liveModel,
      reasoningEffort: liveReasoningEffort ?? null,
      serviceTier: liveServiceTier ?? null,
    };
  }, [
    activeThreadId,
    savedExecutionProfile,
    selectedExecutionProfile,
    liveModel,
    liveReasoningEffort,
    liveServiceTier,
  ]);
  const effectiveSettings = resolveEffectiveThreadStageSettings({
    activeThreadId,
    liveThreadSettings,
    liveMode: liveCollaborationMode,
    fallbackMode: input.selectedCollaborationMode,
    fallbackModel: input.selectedModel,
    fallbackReasoningEffort: input.selectedReasoningEffort,
    threadExecutionProfile: executionProfile,
    availableModes: input.collaborationModes,
  });
  const { selectedCollaborationMode, selectedModel, selectedReasoningEffort } = effectiveSettings;
  const body = useMemo(
    () =>
      buildThreadBodyModel(
        {
          activeThreadId,
          conversation: bodyPresentation.fallbackConversation,
          conversationPresentation: bodyPresentation.presentation,
          attachmentState,
          activeThreadArchived: archived,
          parentTurns: [],
          isNewThreadTab: input.isNewThreadTab,
          newThreadTarget: input.newThreadTarget,
          threadStartProgress: input.threadStartProgress,
        },
        intl,
      ),
    [
      intl,
      activeThreadId,
      attachmentState,
      archived,
      bodyPresentation.fallbackConversation,
      bodyPresentation.presentation,
      input.isNewThreadTab,
      input.newThreadTarget,
      input.threadStartProgress,
    ],
  );
  const startedChat = activeThreadId !== null && !input.isNewThreadTab;
  const catchingUp =
    startedChat && attachmentState.status === "attached" && attachmentState.isCatchingUp === true;
  const reconnecting =
    startedChat &&
    (attachmentState.status === "attaching" || (resumeState !== null && resumeState !== "resumed"));
  const waitingLong = useElapsed(reconnecting || catchingUp, CHAT_RECONNECTING_NOTICE_DELAY_MS);
  const executionBusy = connection.busy === true;
  const notice = useMemo(
    () => (catchingUp && waitingLong ? chatCatchingUpNotice({ executionBusy }) : null),
    [catchingUp, executionBusy, waitingLong],
  );
  const failureShownInTranscript = body.emptyState.type === "threadAttachmentFailed";
  const sendGate = useMemo<ComposerSendGate | null>(() => {
    const agent = input.provider?.sendGate ?? null;
    if (activeThreadId === null || input.isNewThreadTab) return agent;
    return startedChatSendGate({
      worktree: worktreeSendGate,
      connection: chatConnectionSendGate({
        resumeState,
        attachmentState,
        reconnectingLong: waitingLong,
        failureShownInTranscript,
        executionBusy,
        retry: () => runtime.resume(activeThreadId),
      }),
      agent,
    });
  }, [
    activeThreadId,
    attachmentState,
    executionBusy,
    failureShownInTranscript,
    input.isNewThreadTab,
    input.provider?.sendGate,
    resumeState,
    runtime,
    waitingLong,
    worktreeSendGate,
  ]);
  const model = useMemo<ThreadFooterModel>(
    () => ({
      connectionStatus: connection.status,
      provider: input.provider,
      runtimeMode: input.provider?.runtimeMode ?? null,
      supportedRuntimeModes: input.provider?.supportedRuntimeModes,
      defaultRuntimeMode: input.provider?.defaultRuntimeMode,
      workspaceSearchContext,
      projectId: input.projectId,
      hostId,
      projectWorkspacePath: input.projectWorkspacePath ?? null,
      threadId: activeThreadId,
      cwd,
      account: runtime.kind === "codex" ? account : null,
      conversation: activeThreadId
        ? {
            ...(conversationSnapshot ?? {}),
            threadId: activeThreadId,
            projectId: input.projectId,
            source: conversationSnapshot?.source ?? null,
            threadName: input.activeThreadSummary?.threadName ?? null,
            threadPreview: input.activeThreadSummary?.threadPreview ?? "",
            cwd,
            statusType: statusType ?? "notLoaded",
            statusActiveFlags,
            archived,
            createdAt: input.activeThreadSummary?.createdAt ?? 0,
            updatedAt: input.activeThreadSummary?.updatedAt ?? 0,
            linkedAt: input.activeThreadSummary?.linkedAt ?? "",
            latestCollaborationMode: liveCollaborationMode ?? undefined,
            latestThreadSettings: liveThreadSettings,
            resumeState: resumeState ?? "needs_resume",
            turns,
            requests,
            queuedFollowUps: {
              status: "ready",
              ledgerRevision: 0,
              projectionRevision: 0,
              entries: queuedFollowUps,
              inFlightFollowUpId: null,
              editingFollowUpId: null,
              error: null,
            },
            pendingSteers,
            backgroundTerminalRows,
            childMemberships,
            capabilityFlags: {
              canEditUserTurns: false,
              canForkFromTurn: false,
              canSearch: true,
              canCollapseTurns: true,
            },
            ephemeral: conversationSnapshot?.ephemeral,
          }
        : null,
      resumeState,
      attachmentState,
      activeTurn,
      isThreadRunning: Boolean(activeTurn || statusType === "active"),
      isNewThreadTab: input.isNewThreadTab,
      newThreadTarget: input.newThreadTarget,
      newThreadProjectSelector: input.newThreadProjectSelector ?? null,
      newThreadStartInSelector: input.newThreadStartInSelector ?? null,
      newThreadStartBlockedReason: input.newThreadStartBlockedReason ?? null,
      snooze: input.threadSnooze ?? null,
      settledAt: input.threadSettledAt ?? null,
      sendGate,
      notice,
      composerShell,
      body,
      collaborationModes: input.collaborationModes,
      selectedCollaborationMode,
      selectedModel,
      modelPickerShortcut:
        input.modelPickerShortcut === undefined
          ? {
              label: "Ctrl+Shift+M",
              ariaKeyShortcuts: "Control+Shift+M",
            }
          : input.modelPickerShortcut,
      availableModels: input.availableModels,
      executionProfile,
      executionIdentityLocked: Boolean(activeThreadId && executionProfile),
      selectedReasoningEffort,
      selectedPersonality:
        liveThreadSettings?.personality ?? input.selectedPersonality ?? "friendly",
      reasoningEffortOptions: input.reasoningEffortOptions,

      isQueueingEnabled: input.isQueueingEnabled,
      composerEnterBehavior: input.composerEnterBehavior,
      composerIntent,
      composerChatKey,
      composerScopeIdentity,
      dictation,
      composerPlugins: desktopCatalogs ? (composerPluginsQuery.data ?? []) : [],
      composerPluginsLoading: desktopCatalogs && composerPluginsQuery.isPending,
      // A hosted chat offers the skills its Space host's Agents report, read through the host.
      composerSkills: desktopCatalogs
        ? (composerSkillsQuery.data ?? [])
        : supportsConversationProviderControl(input.provider, "skills")
          ? [...(input.provider?.skills ?? [])]
          : [],
      ...(forkDestinations ? { forkDestinations } : {}),
      composerSkillsLoading: desktopCatalogs
        ? composerSkillsQuery.isPending
        : input.provider?.skillsLoading,
      composerApps: desktopCatalogs ? (composerAppsQuery.data ?? []) : [],
      composerAppsLoading: desktopCatalogs && composerAppsQuery.isPending,
      composerSites: desktopCatalogs ? (composerSitesQuery.data?.sites ?? []) : [],
      composerSitesAvailable: desktopCatalogs && composerSitesQuery.data?.available === true,
      composerSitesLoading: desktopCatalogs && composerSitesQuery.isPending,
      composerChatGptConversations:
        runtime.kind === "codex"
          ? (composerChatGptConversationsQuery.data?.conversations ?? [])
          : [],
      composerChatGptConversationsAvailable:
        desktopCatalogs && composerChatGptConversationsQuery.data?.available === true,
      composerChatGptConversationsLoading:
        desktopCatalogs && composerChatGptConversationsQuery.isPending,
    }),
    [
      desktopCatalogs,
      activeThreadId,
      activeTurn,
      archived,
      account,
      body,
      backgroundTerminalRows,
      childMemberships,
      conversationSnapshot,
      composerIntent,
      composerScopeIdentity,
      connection.status,
      composerAppsQuery.data,
      composerAppsQuery.isPending,
      composerPluginsQuery.data,
      composerPluginsQuery.isPending,
      composerSkillsQuery.data,
      composerSkillsQuery.isPending,
      composerSitesQuery.data,
      composerSitesQuery.isPending,
      composerChatGptConversationsQuery.data,
      composerChatGptConversationsQuery.isPending,
      composerChatKey,
      dictation,
      composerShell,
      cwd,
      input.provider,
      runtime,
      input.availableModels,
      input.collaborationModes,
      input.composerEnterBehavior,
      input.activeThreadSummary,
      executionProfile,
      forkDestinations,
      input.isNewThreadTab,
      input.isQueueingEnabled,
      input.modelPickerShortcut,
      input.newThreadProjectSelector,
      input.newThreadStartBlockedReason,
      input.newThreadStartInSelector,
      input.newThreadTarget,
      input.threadSnooze,
      input.threadSettledAt,
      input.projectId,
      input.projectWorkspacePath,
      workspaceSearchContext,
      hostId,
      input.reasoningEffortOptions,
      input.selectedPersonality,
      liveCollaborationMode,
      liveThreadSettings,
      pendingSteers,
      queuedFollowUps,
      requests,
      selectedCollaborationMode,
      selectedModel,
      selectedReasoningEffort,
      resumeState,
      attachmentState,
      sendGate,
      notice,
      statusActiveFlags,
      statusType,
      turns,
    ],
  );

  const markConversationRead = useCallback(() => {
    if (!activeThreadId) return;
    void runtime.markRead(activeThreadId).catch(() => {});
  }, [activeThreadId, runtime]);

  return (
    <>
      {!input.sideChatContext ? (
        <>
          <WorkspaceSearchContextRegistrar context={workspaceSearchContext} />
          <ConversationSkillsReloadRegistrar control={skillsReloadControl} />
        </>
      ) : null}
      <LocalConversationFooter
        model={model}
        onMarkConversationRead={markConversationRead}
        normalizedPreview={bodyPresentation.preview}
        actions={actionsWithComposerCapabilityRefresh}
        variant={variant}
        rightPanelComposerOverlay={{
          enabled: rightPanelComposerOverlayEnabled,
          portalOnly: composerDock,
          placement: rightPanelComposerOverlayPlacement,
          leadingContent: rightPanelComposerLeadingContent,
          transcript: floatingTranscript,
        }}
      />
    </>
  );
}

export interface ConnectedThreadComposerDockProps extends ConnectedThreadStageInput {
  readonly actions: ThreadStageActions;
  readonly composerScopeIdentity?: string | null;
  readonly routeActive: boolean;
  readonly visible: boolean;
  readonly overlayPlacement?: FloatingComposerPlacement;
  readonly leadingContent: ReactNode;
}

/**
 * Composer-only projection of a canonical Session/Thread. It owns no Conversation pane or
 * app-shell header; its floating composer expands into its own view of the thread.
 */
export function ConnectedThreadComposerDock({
  actions,
  composerScopeIdentity = null,
  routeActive,
  visible,
  overlayPlacement,
  leadingContent,
  ...input
}: ConnectedThreadComposerDockProps) {
  const activeThreadId = resolveConnectedStageActiveThreadId(input);
  const preferredHostId = input.activeThreadSummary?.executionHostId ?? null;
  const runtime = useConversationRuntime(activeThreadId, preferredHostId);
  const connection = useLocalConversationConnection(activeThreadId);
  const outgoingMessage = useOutgoingMessage({
    projectId: input.projectId,
    sessionId: input.sessionId ?? input.newThreadTarget?.sessionId ?? null,
    threadId: activeThreadId,
  });
  // A chat being started has nothing to reconnect to until its launch adopts it.
  const launch = outgoingMessage?.launch ? outgoingMessage : null;
  const resumeState = useConversationResumeState(activeThreadId);
  const attachmentState = useConversationAttachmentState(activeThreadId);
  const streamRole = useConversationStreamRole(activeThreadId);
  const statusType = useConversationStatusType(activeThreadId);
  const statusActiveFlags = useConversationStatusActiveFlags(activeThreadId);
  const requests = useConversationRequests(activeThreadId);
  const primaryRequest = useConversationPrimaryRequest(activeThreadId);
  const summaryFields = useConversationSummaryFields(activeThreadId);
  const archived = input.activeThreadSummary?.archived === true || summaryFields.archived;

  const childMemberships = useConversationChildMemberships(activeThreadId);
  const backgroundAgentRows = useBackgroundSubagentRows(activeThreadId, preferredHostId);
  const childThreadIds = useMemo(
    () => [
      ...new Set([
        ...resolveChildConversationIds(activeThreadId, childMemberships),
        ...backgroundAgentRows.map((row) => row.conversationId),
      ]),
    ],
    [activeThreadId, childMemberships, backgroundAgentRows],
  );
  const knownConversationsById = useConversationSubset(childThreadIds);
  const visibleBackgroundRequestConversationId = useMemo(() => {
    for (const row of backgroundAgentRows) {
      const conversation = knownConversationsById[row.conversationId];
      const projectedRequest = childMemberships.find(
        (membership) => membership.threadId === row.conversationId,
      )?.pendingRequest;
      if (
        projectedRequest !== undefined
          ? projectedRequest !== null
          : selectPrimaryBackgroundConversationRequest(conversation ?? null) !== null
      ) {
        return row.conversationId;
      }
    }
    return null;
  }, [backgroundAgentRows, knownConversationsById, childMemberships]);
  const presentedConversationIds = useMemo(() => {
    if (!routeActive || !visible) return [];
    return [activeThreadId, visibleBackgroundRequestConversationId].filter(
      (conversationId): conversationId is string => Boolean(conversationId),
    );
  }, [activeThreadId, routeActive, visible, visibleBackgroundRequestConversationId]);
  usePresentedConversationIds(presentedConversationIds, preferredHostId);

  const hasRuntimeWork = Boolean(
    (statusType ?? input.activeThreadSummary?.statusType) === "active" ||
    statusActiveFlags.length > 0 ||
    (input.activeThreadSummary?.statusActiveFlags.length ?? 0) > 0 ||
    requests.length > 0 ||
    primaryRequest,
  );
  const lifecycleActive = routeActive || hasRuntimeWork;

  useRetainedConversation(activeThreadId, lifecycleActive, false, preferredHostId);
  useReconnectWhenShown({
    threadId: input.isNewThreadTab ? null : (input.activeThreadId ?? null),
    shown: routeActive && visible,
    canConnect: connection.status === "connected" && !archived && !launch,
    connectionFailed:
      attachmentState.status === "failed" && !isLocalConversationWriterConflict(attachmentState),
    reconnect: (threadId) => runtime.resume(threadId),
  });

  useEffect(() => {
    if (!input.activeThreadId || input.isNewThreadTab || archived) return;
    if (connection.status !== "connected") return;
    if (launch) return;
    if (!lifecycleActive || attachmentState.status === "attaching") return;
    if (attachmentState.status === "failed") return;
    if (resumeState === "resumed" && (streamRole === "owner" || streamRole === "follower")) {
      return;
    }
    void runtime.resume(input.activeThreadId).catch(() => {});
  }, [
    archived,
    connection.status,
    attachmentState,
    launch,
    input.activeThreadId,
    input.isNewThreadTab,
    lifecycleActive,
    runtime,
    resumeState,
    streamRole,
  ]);

  return (
    <EnsureLocalConversationThreadScrollController>
      <ConnectedThreadStageFooter
        activeThreadId={activeThreadId}
        input={input}
        actions={actions}
        composerScopeIdentity={composerScopeIdentity}
        rightPanelComposerOverlayEnabled
        composerDock
        rightPanelComposerOverlayPlacement={overlayPlacement}
        rightPanelComposerLeadingContent={leadingContent}
        floatingTranscript={
          activeThreadId !== null || launch !== null ? (
            <ConnectedFloatingThreadTranscript
              activeThreadId={activeThreadId}
              input={input}
              actions={actions}
              composerScopeIdentity={composerScopeIdentity}
              isWorktreeThread={Boolean(
                summaryFields.managedWorktreePath ?? input.activeThreadSummary?.managedWorktreePath,
              )}
              readOnly={archived}
            />
          ) : null
        }
      />
    </EnsureLocalConversationThreadScrollController>
  );
}

export function ConnectedThreadStage({
  visualizationSurfaceId,
  ...props
}: ConnectedThreadStageProps) {
  const instanceId = useId();
  const threadId = resolveConnectedStageActiveThreadId(props);
  const runtime = useConversationRuntime(threadId, props.activeThreadSummary?.executionHostId);
  const routeActive = props.routeActive ?? true;
  return (
    <InlineVisualizationSurfaceProvider
      id={visualizationSurfaceId ?? instanceId}
      hostId={runtime.hostId}
      threadId={threadId}
      active={routeActive && (props.threadBodyVisible ?? routeActive)}
    >
      <ConnectedThreadStageContent {...props} />
    </InlineVisualizationSurfaceProvider>
  );
}

function ConnectedThreadStageContent({
  actions: providedActions,
  composerScopeIdentity = null,
  onForkFromTurnIntoWorktree,
  initialUiState,
  backgroundAgentDetail = false,
  backgroundAgentCanInteract = false,
  executionAvailable: executionOwnerAvailable = true,
  decisionRecord = false,
  rightPanelComposerOverlayEnabled = false,
  rightPanelComposerOverlayPlacement,
  turnDiffHoverPreviewDisabled = false,
  summaryPanelMounted = false,
  summaryPanelOpen = false,
  summaryPanelHideImmediately = false,
  summaryPanelContentShift,
  routeActive = true,
  threadBodyVisible = routeActive,
  presentation = "primary",
  ...input
}: ConnectedThreadStageProps) {
  // A decision run is a record: its history loads like any chat's, but nothing executes from here.
  const executionAvailable = executionOwnerAvailable && !decisionRecord;
  const intl = useIntl();
  const activeThreadId = resolveConnectedStageActiveThreadId(input);
  const preferredHostId = input.activeThreadSummary?.executionHostId ?? null;
  const runtime = useConversationRuntime(activeThreadId, preferredHostId);
  const appHandle = useScopeHandle(appScope);
  const parentContext = useScopeHandle(RouteScope);
  const actions = useMemo<ThreadStageActions>(() => {
    if (
      !activeThreadId ||
      backgroundAgentDetail ||
      runtime.sessionId !== undefined ||
      input.provider?.controls?.nativeTaskDetails !== true
    )
      return providedActions;
    const openTasks = (initialTaskId?: string) => {
      if (
        initialTaskId !== undefined &&
        !runtime.children(activeThreadId).some((task) => task.threadId === initialTaskId)
      )
        return;
      openModal(appHandle, ConversationTaskDialog, {
        runtime,
        parentThreadId: activeThreadId,
        parentContext,
        initialTaskId,
        stopTask: input.provider?.controls?.stopTask ? input.provider.stopTask : undefined,
        renderDetail: (child) => (
          <ConversationRuntimeContext.Provider value={runtime}>
            <ConnectedThreadStage
              {...input}
              sessionId={null}
              activeThreadId={child.threadId}
              activeThreadSummary={child}
              isNewThreadTab={false}
              newThreadTarget={null}
              actions={providedActions}
              backgroundAgentDetail
              backgroundAgentCanInteract={false}
              presentation="panel"
            />
          </ConversationRuntimeContext.Provider>
        ),
      });
    };
    return {
      ...providedActions,
      onOpenSubagentsPanel: () => openTasks(),
      onOpenTaskObservation: openTasks,
    };
  }, [
    activeThreadId,
    backgroundAgentDetail,
    input,
    providedActions,
    appHandle,
    parentContext,
    runtime,
  ]);
  const connection = useLocalConversationConnection(activeThreadId);
  const isSideChat = Boolean(input.sideChatContext);
  const isNewThreadRoute = input.isNewThreadTab && activeThreadId === null && !isSideChat;
  const resumeState = useConversationResumeState(activeThreadId);
  const attachmentState = useConversationAttachmentState(activeThreadId);
  const streamRole = useConversationStreamRole(activeThreadId);
  const writerConflict = isLocalConversationWriterConflict(attachmentState);
  const summaryFields = useConversationSummaryFields(activeThreadId);
  const requests = useConversationRequests(activeThreadId);
  const statusType = useConversationStatusType(activeThreadId);
  const statusActiveFlags = useConversationStatusActiveFlags(activeThreadId);
  const primaryRequest = useConversationPrimaryRequest(activeThreadId);
  const { turns } = useConversationBodyPresentation(activeThreadId);
  const outgoingProjection = useOutgoingMessageTurns(
    {
      projectId: input.projectId,
      sessionId: input.sessionId ?? input.newThreadTarget?.sessionId ?? null,
      threadId: activeThreadId,
    },
    turns,
  );
  const presentedTurns = outgoingProjection.turns;
  const hasLaunch = outgoingProjection.submission?.launch === true;
  const launchRouteId = hasLaunch ? (outgoingProjection.submission?.launchId ?? null) : null;
  const markLaunchPageVisible = useCallback(() => {
    if (launchRouteId === null) return;
    codexTurnFirstResponseTracker.markNewThreadPageVisible(launchRouteId);
  }, [launchRouteId]);
  const hasThreadStartProgress = Boolean(
    input.threadStartProgress &&
    resolveThreadStartProgressPresentation(input.threadStartProgress) === "panel",
  );
  const showNewThreadHome = isNewThreadRoute && !hasLaunch && !hasThreadStartProgress;
  const residentParentThreadId = useConversationParentThreadId(activeThreadId);
  const parentThreadId =
    residentParentThreadId ?? input.activeThreadSummary?.source?.parentThreadId ?? null;
  const isActiveThreadArchived =
    input.activeThreadSummary?.archived === true || summaryFields.archived;
  const childControlsUnavailable =
    !executionAvailable ||
    (backgroundAgentDetail
      ? !backgroundAgentCanInteract || isActiveThreadArchived
      : isActiveThreadArchived);
  const backgroundTerminalRows = useConversationBackgroundTerminalRows(activeThreadId);
  const cwd = useConversationCwd(activeThreadId);
  const childMemberships = useConversationChildMemberships(activeThreadId);
  const backgroundAgentRows = useBackgroundSubagentRows(activeThreadId, preferredHostId);
  const childThreadIds = useMemo(
    () => [
      ...new Set([
        ...resolveChildConversationIds(activeThreadId, childMemberships),
        ...backgroundAgentRows.map((row) => row.conversationId),
      ]),
    ],
    [activeThreadId, childMemberships, backgroundAgentRows],
  );
  const knownConversationsById = useConversationSubset(childThreadIds);
  const visibleBackgroundRequestConversationId = useMemo(() => {
    if (backgroundAgentDetail) return null;
    for (const row of backgroundAgentRows) {
      const conversation = knownConversationsById[row.conversationId];
      const projectedRequest = childMemberships.find(
        (membership) => membership.threadId === row.conversationId,
      )?.pendingRequest;
      if (
        projectedRequest !== undefined
          ? projectedRequest !== null
          : selectPrimaryBackgroundConversationRequest(conversation ?? null) !== null
      ) {
        return row.conversationId;
      }
    }
    return null;
  }, [backgroundAgentDetail, backgroundAgentRows, knownConversationsById, childMemberships]);
  const presentedConversationIds = useMemo(() => {
    const overlayManuallyVisible =
      rightPanelComposerOverlayPlacement?.control?.state.visible ?? true;
    const requestSurfaceVisible =
      threadBodyVisible || (rightPanelComposerOverlayEnabled && overlayManuallyVisible);
    if (!routeActive || !requestSurfaceVisible) return [];
    return [
      ...new Set(
        [activeThreadId, visibleBackgroundRequestConversationId].filter(
          (conversationId): conversationId is string =>
            typeof conversationId === "string" && conversationId.length > 0,
        ),
      ),
    ];
  }, [
    activeThreadId,
    rightPanelComposerOverlayEnabled,
    rightPanelComposerOverlayPlacement,
    routeActive,
    threadBodyVisible,
    visibleBackgroundRequestConversationId,
  ]);
  usePresentedConversationIds(presentedConversationIds, preferredHostId);
  const activeThreadProjectless = summaryFields.threadId
    ? summaryFields.projectId === null
    : input.activeThreadSummary?.projectId === null;
  const activeThreadTitle = resolveThreadTitle(input, summaryFields, activeThreadId, intl);
  // App-owned Sessions read the location their move admission classifies; native Threads
  // carry it in their Core summary.
  const runtimeSession = runtime.sessionId !== undefined;
  const runtimeLocation = useRuntimeExecutionLocation(
    runtimeSession && (summaryPanelMounted || routeActive) ? activeThreadId : null,
    "on-demand",
  );
  const activeManagedWorktreePath = runtimeSession
    ? (runtimeLocation?.managedWorktreePath ?? null)
    : (summaryFields.managedWorktreePath ?? input.activeThreadSummary?.managedWorktreePath ?? null);
  const activeThreadIsManagedWorktree = Boolean(activeManagedWorktreePath);
  const forkDestinations = useThreadForkDestinations({
    activeThreadId,
    isWorktree: activeThreadIsManagedWorktree,
    stage: input,
    actions,
  });
  // Runtime handoff serves every local provider; native ACP has no move owner.
  // A side chat moves only with its source.
  const canMoveExecution =
    executionAvailable &&
    !isSideChat &&
    !activeThreadProjectless &&
    (runtimeSession || runtime.kind !== "acpRegistry") &&
    runtime.hostId === "local";
  const workspace = useWorkspaceSendGate(activeThreadId, {
    // A cold native chat knows from its Core summary that it runs in a worktree before its
    // resident cwd arrives; that is enough to check, and nothing resumes until it is checked.
    inspect:
      !input.isNewThreadTab &&
      (runtimeSession ? runtimeLocation !== null : Boolean(cwd) || activeThreadIsManagedWorktree),
    requiresCheck: !runtimeSession && activeThreadIsManagedWorktree,
    canMove: canMoveExecution,
  });
  const worktreeSendGate = workspace.gate;
  // Nothing resumes into a worktree that holds sending.
  const worktreeRuntimeAvailable = worktreeSendGate === null;
  const activeThreadHasRuntimeWork = Boolean(
    (statusType ?? input.activeThreadSummary?.statusType) === "active" ||
    statusActiveFlags.length > 0 ||
    (input.activeThreadSummary?.statusActiveFlags.length ?? 0) > 0 ||
    requests.length > 0 ||
    primaryRequest,
  );
  const threadLifecycleActive = routeActive || activeThreadHasRuntimeWork;
  const { onReadInteraction } = useShownConversationReadState({
    conversationId: activeThreadId,
    summary: input.activeThreadSummary,
    shown: routeActive && threadBodyVisible,
  });
  const summaryPanelContentProps = useMemo(
    () => ({
      activeThreadId,
      chatThreadId: runtimeSession ? (activeThreadId ?? undefined) : undefined,
      activeThreadTitle,
      activeThreadIsManagedWorktree,
      activeThreadProjectless,
      cwd,
      projectlessOutputDirectory: summaryFields.projectlessOutputDirectory,
      projectWorkspacePath: input.projectWorkspacePath ?? null,
      turns,
      sessionId: input.sessionId ?? null,
      canForkSession: runtimeSession,
      backgroundTasks:
        input.provider?.backgroundTasks ??
        createCodexBackgroundTerminalTasks(activeThreadId, backgroundTerminalRows, actions, intl),
      backgroundAgentRows,
      childMemberships,
      knownConversationsById,
      sideChatRows: input.summarySideChatRows ?? [],
      browserRows: input.summaryBrowserRows ?? [],
      heartbeats: input.summaryHeartbeats ?? NO_HEARTBEATS,
      computerUsePip: input.summaryComputerUsePip ?? null,
      executionLocation:
        activeThreadId && (!runtimeSession || runtimeLocation)
          ? {
              threadId: activeThreadId,
              kind: activeThreadIsManagedWorktree ? ("worktree" as const) : ("local" as const),
              canMove: canMoveExecution,
              source: workspace.source,
            }
          : null,
      actions,
      taskDetailsKind: runtime.kind === "codex" ? ("thread" as const) : ("observation" as const),
      onOpenThread: actions.onOpenThread,
      sourceRoot:
        runtime.kind === "codex" && activeThreadId
          ? { hostId: runtime.hostId, threadId: activeThreadId }
          : undefined,
    }),
    [
      activeThreadId,
      activeThreadTitle,
      activeThreadIsManagedWorktree,
      activeThreadProjectless,
      canMoveExecution,
      workspace.source,
      runtimeSession,
      runtimeLocation,
      intl,
      backgroundTerminalRows,
      input.provider?.backgroundTasks,
      backgroundAgentRows,
      childMemberships,
      input.summaryComputerUsePip,
      input.summaryBrowserRows,
      input.summaryHeartbeats,
      input.summarySideChatRows,
      knownConversationsById,
      cwd,
      summaryFields.projectlessOutputDirectory,
      runtime.kind,
      runtime.hostId,
      input.projectWorkspacePath,
      input.sessionId,
      actions,
      turns,
    ],
  );
  const ownsAppShellHeader = presentation === "primary" && !isSideChat && !backgroundAgentDetail;
  usePublishThreadSummaryContent(activeThreadId, summaryPanelContentProps, ownsAppShellHeader);
  useRetainedConversation(
    activeThreadId,
    threadLifecycleActive,
    presentation === "primary" && routeActive && !isSideChat && !backgroundAgentDetail,
    preferredHostId,
  );

  useReconnectWhenShown({
    threadId: input.isNewThreadTab ? null : (input.activeThreadId ?? null),
    shown: routeActive,
    canConnect:
      connection.status === "connected" &&
      !hasLaunch &&
      !childControlsUnavailable &&
      worktreeRuntimeAvailable,
    connectionFailed: attachmentState.status === "failed" && !writerConflict,
    reconnect: (threadId) => runtime.resume(threadId),
  });

  useEffect(() => {
    if (!input.activeThreadId || input.isNewThreadTab) {
      return;
    }
    if (hasLaunch || childControlsUnavailable) return;
    if (connection.status !== "connected") return;
    if (isActiveThreadArchived) {
      return;
    }
    if (!threadLifecycleActive) {
      return;
    }
    if (!worktreeRuntimeAvailable) return;

    const nextResumeState = resumeState ?? "needs_resume";
    if (attachmentState.status === "attaching" || attachmentState.status === "failed") {
      return;
    }
    if (nextResumeState === "resumed" && (streamRole === "owner" || streamRole === "follower")) {
      return;
    }

    void runtime.resume(input.activeThreadId).catch(() => {});
  }, [
    isActiveThreadArchived,
    connection.status,
    attachmentState,
    hasLaunch,
    childControlsUnavailable,
    resumeState,
    streamRole,
    input.activeThreadId,
    input.isNewThreadTab,
    runtime,
    threadLifecycleActive,
    worktreeRuntimeAvailable,
  ]);

  useEffect(() => {
    if (!activeThreadId || !threadLifecycleActive || connection.status !== "connected") return;
    if (!childControlsUnavailable && !writerConflict) return;
    const historyIds = [activeThreadId, parentThreadId].filter((id): id is string => id !== null);
    let current = true;
    void Promise.all(historyIds.map((id) => runtime.loadHistory(id))).catch((cause: unknown) => {
      if (current)
        toastFailure(
          getIntl().formatMessage({
            id: "conversation.connectedThreadStage.historyLoadFailed",
            defaultMessage: "Couldn’t load this chat’s history",
          }),
          cause,
        );
    });
    return () => {
      current = false;
    };
  }, [
    activeThreadId,
    parentThreadId,
    threadLifecycleActive,
    connection.status,
    childControlsUnavailable,
    writerConflict,
    runtime,
  ]);

  const ownsRemoteHostedPipHost =
    presentation === "primary" && routeActive && !isSideChat && !backgroundAgentDetail;

  if (showNewThreadHome) {
    return (
      <>
        {ownsRemoteHostedPipHost ? (
          <RemoteHostedPipHostLayoutReporter isCodexHomeAvailable={summaryPanelMounted} />
        ) : null}
        <LocalConversationNewThreadHomeScreen
          hero={
            <NewThreadHomeHero
              actions={actions}
              projectName={input.newThreadTarget?.projectName ?? "this project"}
              projectSelector={input.newThreadProjectSelector}
            />
          }
          footer={
            <ConnectedThreadStageFooter
              activeThreadId={activeThreadId}
              input={input}
              actions={actions}
              composerScopeIdentity={composerScopeIdentity}
              variant="newThreadHome"
              rightPanelComposerOverlayEnabled={false}
              worktreeSendGate={worktreeSendGate}
            />
          }
          floatingContent={
            <ThreadSummaryPanelBoundary
              hideImmediately={summaryPanelHideImmediately}
              mounted={summaryPanelMounted}
              open={summaryPanelOpen}
              threadId={activeThreadId}
            >
              <ThreadFloatingSummaryPanel
                hideImmediately={summaryPanelHideImmediately}
                mounted={summaryPanelMounted}
                open={summaryPanelOpen}
                {...summaryPanelContentProps}
              />
            </ThreadSummaryPanelBoundary>
          }
          contentShiftX={summaryPanelContentShift}
        />
      </>
    );
  }

  const threadHeaderContent = ownsAppShellHeader ? (
    <ConnectedThreadStageHeader
      activeThreadId={activeThreadId}
      forkDestinations={forkDestinations}
      input={input}
      actions={actions}
    />
  ) : null;

  return (
    <>
      {launchRouteId === null ? null : (
        <CodexAfterPaintMarker key={launchRouteId} onPaint={markLaunchPageVisible} />
      )}
      {ownsRemoteHostedPipHost ? (
        <RemoteHostedPipHostLayoutReporter isCodexHomeAvailable={summaryPanelMounted} />
      ) : null}
      {ownsAppShellHeader ? <AppShellHeaderContentRegistrar content={threadHeaderContent} /> : null}
      {activeThreadId ? (
        <ThreadMoveDialog
          location={workspace.location}
          destination={workspace.confirmation.open ? "local" : null}
          source={workspace.source}
          onClose={workspace.confirmation.close}
        />
      ) : null}
      <LocalConversationStageScreen
        onReadInteraction={onReadInteraction}
        // The side chat's floating actions sit over the top of its transcript.
        className={isSideChat ? "[--thread-content-top-inset:calc(var(--spacing)*13)]" : undefined}
        header={null}
        body={
          <ConnectedThreadStageBody
            activeThreadId={activeThreadId}
            input={input}
            actions={actions}
            composerScopeIdentity={composerScopeIdentity}
            isWorktreeThread={activeThreadIsManagedWorktree}
            onForkFromTurnIntoWorktree={onForkFromTurnIntoWorktree}
            contentShiftX={summaryPanelContentShift}
            footer={
              decisionRecord ? (
                <DecisionRunRecordNotice />
              ) : childControlsUnavailable ? null : (
                <ConnectedThreadStageFooter
                  activeThreadId={activeThreadId}
                  input={input}
                  actions={actions}
                  composerScopeIdentity={composerScopeIdentity}
                  forkDestinations={forkDestinations}
                  rightPanelComposerOverlayEnabled={rightPanelComposerOverlayEnabled && !isSideChat}
                  rightPanelComposerOverlayPlacement={rightPanelComposerOverlayPlacement}
                  floatingTranscript={
                    activeThreadId !== null || hasLaunch ? (
                      <ConnectedFloatingThreadTranscript
                        activeThreadId={activeThreadId}
                        input={input}
                        actions={actions}
                        composerScopeIdentity={composerScopeIdentity}
                        isWorktreeThread={activeThreadIsManagedWorktree}
                        onForkFromTurnIntoWorktree={onForkFromTurnIntoWorktree}
                      />
                    ) : null
                  }
                  worktreeSendGate={worktreeSendGate}
                />
              )
            }
            initialUiState={initialUiState}
            transcriptVisible={threadBodyVisible}
            turnDiffHoverPreviewDisabled={turnDiffHoverPreviewDisabled}
            presentedTurns={presentedTurns}
            outgoingMessage={outgoingProjection.submission}
            readOnly={childControlsUnavailable || writerConflict}
          />
        }
        floatingContent={
          isSideChat ? (
            <SideChatStageActions
              // The summary's Git and file actions run on this computer.
              summary={
                activeThreadId && runtime.hostId === "local"
                  ? { ...summaryPanelContentProps, pipHome: false }
                  : null
              }
            />
          ) : (
            <ThreadSummaryPanelBoundary
              hideImmediately={summaryPanelHideImmediately}
              mounted={summaryPanelMounted}
              open={summaryPanelOpen}
              threadId={activeThreadId}
            >
              <ThreadFloatingSummaryPanel
                hideImmediately={summaryPanelHideImmediately}
                mounted={summaryPanelMounted}
                open={summaryPanelOpen}
                {...summaryPanelContentProps}
              />
            </ThreadSummaryPanelBoundary>
          )
        }
      />
    </>
  );
}
