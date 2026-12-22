import { getIntl, type IntlShape } from "@/lib/i18n";
import { isLocalConversationWriterConflict } from "../conversation-attachment-state";
import type {
  CodexConversationSnapshot,
  CodexConversationTurn,
  PageRunInTarget,
} from "../../../lib/types";
import type { ThreadBodyModel, ThreadStageRouteInput } from "../thread-stage-types";
import type { LocalConversationAttachmentState } from "../conversation-attachment-state";
import type { OutgoingMessage } from "../../conversation-launch/outgoing-message-owner";
import { selectVisibleConversationTurnStructure } from "../selectors";

export interface ThreadBodyModelInput {
  activeThreadId: string | null;
  conversation: CodexConversationSnapshot | null;
  conversationPresentation?: ThreadBodyConversationPresentation | null;
  attachmentState?: LocalConversationAttachmentState;
  activeThreadArchived: boolean;
  parentTurns: readonly CodexConversationTurn[];
  isNewThreadTab: boolean;
  newThreadTarget: ThreadStageRouteInput["newThreadTarget"];
  threadStartProgress: {
    runInTarget: PageRunInTarget;
    threadId?: string | null;
    phase: "creatingWorktree" | "runningSetup" | "startingThread" | "ready" | "failed";
    message: string;
    outputText: string;
    updatedAt: number;
  } | null;
  /**
   * The message on its way to this chat. It stands in the transcript whatever the chat's own
   * history is doing, so no loading, failed or empty state may take the transcript's place.
   */
  outgoingMessage?: Pick<OutgoingMessage, "launch" | "phase"> | null;
  readOnly?: boolean;
  /** Replaces the generic empty transcript when the conversation explains its own history. */
  emptyHistory?: { readonly title: string; readonly description: string } | null;
}

export interface ThreadBodyConversationPresentation extends Pick<
  CodexConversationSnapshot,
  "threadId" | "resumeState" | "archived" | "statusType"
> {
  readonly visibleEntries: readonly Pick<CodexConversationTurn, "turnId" | "status">[];
  readonly canReadBoundedHistory: boolean;
  readonly hasRealtimeHistory: boolean;
}

export type ThreadStartProgressPresentation = "hidden" | "panel";

export interface ThreadStartProgressPresentationInput {
  runInTarget: PageRunInTarget;
  phase: "creatingWorktree" | "runningSetup" | "startingThread" | "ready" | "failed";
}

export function resolveThreadStartProgressPresentation(
  progress: ThreadStartProgressPresentationInput | null,
): ThreadStartProgressPresentation {
  if (!progress) {
    return "hidden";
  }

  if (progress.phase === "failed") {
    return "panel";
  }

  if (progress.runInTarget !== "newWorktree") {
    return "hidden";
  }

  if (progress.phase === "ready") {
    return "hidden";
  }

  return "panel";
}

function describeRestoringHistory(
  resumeState: CodexConversationSnapshot["resumeState"],
  intl: IntlShape,
): { title: string; description: string } {
  return resumeState === "resuming"
    ? {
        title: intl.formatMessage({
          id: "conversation.buildThreadBodyModel.restoring",
          defaultMessage: "Restoring thread",
        }),
        description: intl.formatMessage({
          id: "conversation.buildThreadBodyModel.loadingConversation",
          defaultMessage: "Loading the latest conversation state before rendering the thread.",
        }),
      }
    : {
        title: intl.formatMessage({
          id: "conversation.buildThreadBodyModel.preparing",
          defaultMessage: "Preparing thread",
        }),
        description: intl.formatMessage({
          id: "conversation.buildThreadBodyModel.resumeBeforeRendering",
          defaultMessage:
            "This thread needs to resume before the mounted conversation view can render.",
        }),
      };
}

export function buildThreadBodyModel(
  input: ThreadBodyModelInput,
  intl: IntlShape = getIntl(),
): ThreadBodyModel {
  const presentation =
    input.conversationPresentation?.threadId === input.activeThreadId
      ? input.conversationPresentation
      : null;
  const snapshot =
    input.conversation?.threadId === input.activeThreadId ? input.conversation : null;
  const conversation = presentation ?? snapshot;
  const resumeState = conversation?.resumeState ?? (input.activeThreadId ? "needs_resume" : null);
  const attachmentState: LocalConversationAttachmentState =
    input.attachmentState ??
    (resumeState === "resuming" ? { status: "attaching" } : { status: "idle" });
  const outgoing = input.outgoingMessage ?? null;
  const outgoingRunning = outgoing !== null && outgoing.phase !== "failed";
  // A chat this message is creating has no history to wait for, and a failure explains itself.
  const restoringHistory =
    outgoing && !outgoing.launch && resumeState && attachmentState.status !== "failed"
      ? describeRestoringHistory(resumeState, intl)
      : null;
  const isArchivedThread = Boolean(
    input.activeThreadId && (input.activeThreadArchived || conversation?.archived),
  );
  const threadStartProgressPresentation = resolveThreadStartProgressPresentation(
    input.threadStartProgress,
  );
  const hasThreadStartProgress = Boolean(input.threadStartProgress);
  const showThreadStartProgressPanel = threadStartProgressPresentation === "panel";
  const hasSilentThreadStartProgress = hasThreadStartProgress && !showThreadStartProgressPanel;
  const showDetachedThreadStartProgressPanel = Boolean(
    input.isNewThreadTab && !conversation && input.newThreadTarget && showThreadStartProgressPanel,
  );

  if (isArchivedThread) {
    return {
      threadId: input.activeThreadId,
      turnCount: 0,
      isThreadRunning: false,
      activeTurnId: null,
      latestTurnId: null,
      showThreadStartProgressPanel: false,
      emptyState: {
        type: "archivedThread",
        title: intl.formatMessage({
          id: "conversation.buildThreadBodyModel.archivedThread",
          defaultMessage: "Archived thread",
        }),
        description: intl.formatMessage({
          id: "conversation.buildThreadBodyModel.restoreBeforeContinuing",
          defaultMessage: "Restore this thread before continuing.",
        }),
      },
    };
  }

  if (!conversation) {
    if (outgoing) {
      return {
        threadId: input.activeThreadId,
        turnCount: 1,
        isThreadRunning: outgoingRunning,
        activeTurnId: null,
        latestTurnId: null,
        showThreadStartProgressPanel: false,
        emptyState: { type: "none" },
        restoringHistory,
      };
    }
    if (input.activeThreadId && resumeState) {
      if (
        attachmentState.status === "failed" &&
        !isLocalConversationWriterConflict(attachmentState)
      ) {
        return {
          threadId: input.activeThreadId,
          turnCount: 0,
          isThreadRunning: false,
          activeTurnId: null,
          latestTurnId: null,
          showThreadStartProgressPanel: false,
          emptyState: {
            type: "threadAttachmentFailed",
            title: intl.formatMessage({
              id: "conversation.buildThreadBodyModel.couldNotRestore",
              defaultMessage: "Thread could not be restored",
            }),
            description: attachmentState.message,
          },
        };
      }
      if (hasThreadStartProgress) {
        return {
          threadId: input.activeThreadId,
          turnCount: 0,
          isThreadRunning: false,
          activeTurnId: null,
          latestTurnId: null,
          showThreadStartProgressPanel,
          emptyState: {
            type: "resumingThread",
            title: intl.formatMessage({
              id: "conversation.buildThreadBodyModel.preparing",
              defaultMessage: "Preparing thread",
            }),
            description: intl.formatMessage({
              id: "conversation.buildThreadBodyModel.waitingFirstTurn",
              defaultMessage:
                "Waiting for the first visible turn before presenting the attached thread.",
            }),
            status: resumeState,
          },
        };
      }

      return {
        threadId: input.activeThreadId,
        turnCount: 0,
        isThreadRunning: false,
        activeTurnId: null,
        latestTurnId: null,
        showThreadStartProgressPanel: false,
        emptyState: {
          type: "resumingThread",
          ...describeRestoringHistory(resumeState, intl),
          status: resumeState,
        },
      };
    }

    if (input.isNewThreadTab) {
      if (hasSilentThreadStartProgress) {
        return {
          threadId: null,
          turnCount: 0,
          isThreadRunning: false,
          activeTurnId: null,
          latestTurnId: null,
          showThreadStartProgressPanel: false,
          emptyState: { type: "none" },
        };
      }

      return {
        threadId: null,
        turnCount: 0,
        isThreadRunning: false,
        activeTurnId: null,
        latestTurnId: null,
        showThreadStartProgressPanel: showDetachedThreadStartProgressPanel,
        emptyState: {
          type: "newThread",
          title: intl.formatMessage({
            id: "conversation.buildThreadBodyModel.startNewThread",
            defaultMessage: "Start a new thread",
          }),
          description: input.newThreadTarget
            ? intl.formatMessage({
                id: "conversation.buildThreadBodyModel.firstPrompt",
                defaultMessage: "Write the first prompt and send to create a new session thread.",
              })
            : intl.formatMessage({
                id: "conversation.buildThreadBodyModel.selectProjectSession",
                defaultMessage: "Select a project session to start a new thread.",
              }),
        },
      };
    }

    if (hasSilentThreadStartProgress) {
      return {
        threadId: null,
        turnCount: 0,
        isThreadRunning: false,
        activeTurnId: null,
        latestTurnId: null,
        showThreadStartProgressPanel: false,
        emptyState: { type: "none" },
      };
    }

    return {
      threadId: null,
      turnCount: 0,
      isThreadRunning: false,
      activeTurnId: null,
      latestTurnId: null,
      showThreadStartProgressPanel: showDetachedThreadStartProgressPanel,
      emptyState: {
        type: "noThread",
        title: intl.formatMessage({
          id: "conversation.buildThreadBodyModel.noThreadSelected",
          defaultMessage: "No thread selected",
        }),
        description: intl.formatMessage({
          id: "conversation.buildThreadBodyModel.selectFromSidebar",
          defaultMessage: "Select a thread from the sidebar to view the conversation.",
        }),
      },
    };
  }

  const canReadAttachedHistory = input.readOnly === true && attachmentState.status === "attached";
  const history = snapshot?.canonicalState?.turnHistory?.history;
  const canReadBoundedHistory =
    presentation?.canReadBoundedHistory ??
    (snapshot?.canonicalState?.historyMode === "paginated" &&
      history !== undefined &&
      history.islands.some((island) =>
        island.entries.some((entry) => {
          const turn = history.entitiesByKey[entry.value];
          return (
            turn !== undefined &&
            (turn.items.length > 0 || turn.params.input.length > 0 || Boolean(turn.diff?.trim()))
          );
        }),
      ));
  const hasRealtimeHistory =
    presentation?.hasRealtimeHistory ??
    snapshot?.canonicalState?.itemTimeline?.entries.some(
      (entry) =>
        entry.type === "realtime" &&
        (entry.item.type === "transcriptSegment" ||
          entry.item.type === "bemItemPromoted" ||
          entry.item.type === "realtimeSessionClosed"),
    ) === true;
  const awaitsHistory =
    conversation.resumeState !== "resumed" &&
    attachmentState.status !== "failed" &&
    !canReadAttachedHistory &&
    !canReadBoundedHistory &&
    !hasRealtimeHistory;
  if (awaitsHistory && !outgoing) {
    if (hasThreadStartProgress) {
      return {
        threadId: conversation.threadId,
        turnCount: 0,
        isThreadRunning: false,
        activeTurnId: null,
        latestTurnId: null,
        showThreadStartProgressPanel,
        emptyState: { type: "none" },
      };
    }

    return {
      threadId: conversation.threadId,
      turnCount: 0,
      isThreadRunning: false,
      activeTurnId: null,
      latestTurnId: null,
      showThreadStartProgressPanel: false,
      emptyState: {
        type: "resumingThread",
        ...describeRestoringHistory(conversation.resumeState, intl),
        status: conversation.resumeState,
      },
    };
  }

  const visibleEntries =
    presentation?.visibleEntries ??
    selectVisibleConversationTurnStructure({
      conversation: snapshot,
      parentTurns: input.parentTurns,
    });
  const activeTurnId =
    [...visibleEntries].reverse().find((entry) => entry.status === "inProgress")?.turnId ?? null;
  const latestTurnId = visibleEntries[visibleEntries.length - 1]?.turnId ?? null;
  const visibleTurnCount = visibleEntries.length;
  const isThreadRunning = conversation.statusType === "active" || activeTurnId !== null;

  if (
    visibleTurnCount === 0 &&
    !hasRealtimeHistory &&
    !outgoing &&
    attachmentState.status === "failed" &&
    !isLocalConversationWriterConflict(attachmentState)
  ) {
    return {
      threadId: conversation.threadId,
      turnCount: 0,
      isThreadRunning,
      activeTurnId,
      latestTurnId,
      showThreadStartProgressPanel: false,
      emptyState: {
        type: "threadAttachmentFailed",
        title: intl.formatMessage({
          id: "conversation.buildThreadBodyModel.couldNotRestore",
          defaultMessage: "Thread could not be restored",
        }),
        description: attachmentState.message,
      },
    };
  }

  if (visibleTurnCount === 0 && !hasRealtimeHistory) {
    if (hasThreadStartProgress || outgoing) {
      return {
        threadId: conversation.threadId,
        turnCount: outgoing ? 1 : 0,
        isThreadRunning: outgoingRunning || isThreadRunning,
        activeTurnId,
        latestTurnId,
        showThreadStartProgressPanel,
        emptyState: { type: "none" },
        restoringHistory: awaitsHistory ? restoringHistory : null,
      };
    }

    return {
      threadId: conversation.threadId,
      turnCount: 0,
      isThreadRunning,
      activeTurnId,
      latestTurnId,
      showThreadStartProgressPanel: false,
      emptyState: {
        type: "emptyThread",
        title:
          input.emptyHistory?.title ??
          intl.formatMessage({
            id: "conversation.buildThreadBodyModel.noMessages",
            defaultMessage: "No messages yet",
          }),
        description: input.readOnly
          ? ""
          : (input.emptyHistory?.description ??
            intl.formatMessage({
              id: "conversation.buildThreadBodyModel.sendPrompt",
              defaultMessage: "Send a prompt to begin.",
            })),
      },
    };
  }

  return {
    threadId: conversation.threadId,
    turnCount: visibleTurnCount,
    isThreadRunning,
    activeTurnId,
    latestTurnId,
    showThreadStartProgressPanel: false,
    emptyState: { type: "none" },
    restoringHistory: awaitsHistory ? restoringHistory : null,
  };
}
