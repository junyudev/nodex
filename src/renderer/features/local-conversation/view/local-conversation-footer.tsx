import { useRightPanelOverlayTarget } from "@/features/floating-composer/right-panel-overlay-host";
import { COMPOSER_SURFACE_CLASS_NAME } from "@/components/composer/composer-surface";
import { FLOATING_PILL_CLASS, FLOATING_PILL_HOVER_CLASS } from "@/components/ui/floating-pill";
import { RenderBoundary, RenderFailureNotice } from "@/components/ui/render-boundary";
import { FormattedMessage, useIntl } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  composerDraftIntents,
  requestComposerFocus,
  type ComposerFocusTransfer,
} from "@/lib/composer-draft-intents";
import { outgoingMessageOwner } from "../../conversation-launch/outgoing-message-owner";
import { DownArrowIcon } from "@/components/shared/icons";
import { AnimatePresence, motion } from "motion/react";
import { selectTurnRenderModel } from "../projection/build-turn-render-model";
import { selectVisibleConversationTurnEntries } from "../selectors";
import { useCodexTranscriptTurnFromOwner } from "../normalized-transcript-hooks";
import type { ConversationLatestTurnPreview } from "../use-conversation-body-presentation";
import type { ThreadFooterModel, ThreadStageActions } from "../thread-stage-types";
import { THREAD_CATCH_UP_THRESHOLD_PX } from "./local-conversation-turn-virtualization";
import { LocalConversationComposerShell } from "./composer/local-conversation-composer-shell";
import {
  LocalConversationAboveComposerPortalHost,
  LocalConversationAboveComposerQueuePortalHost,
} from "./local-conversation-above-composer-portal";
import {
  focusThreadScrollRegion,
  useLocalConversationThreadScrollController,
} from "./local-conversation-thread-scroll-controller";
import {
  FloatingConversationCompletionPreview,
  resolveFloatingConversationAnswerPreview,
} from "./floating-conversation-completion-preview";
import {
  FloatingComposer,
  type FloatingComposerPlacement,
} from "@/features/floating-composer/floating-composer";

interface LocalConversationFooterProps {
  model: ThreadFooterModel;
  actions: ThreadStageActions;
  variant?: "thread" | "newThreadHome";
  rightPanelComposerOverlay?: {
    enabled: boolean;
    target?: HTMLElement | null;
    portalOnly?: boolean;
    placement?: FloatingComposerPlacement;
    leadingContent?: ReactNode;
    /** The chat shown when the floating composer expands; without one it stays compact. */
    transcript?: ReactNode;
  };
  normalizedPreview?: ConversationLatestTurnPreview | null;
  /** Dismisses a floating composer's completed-response preview. */
  onMarkConversationRead?: () => void;
}

function LocalConversationFooterChrome({
  model,
  actions,
  catchUpControl,
  contextRailLeadingContent,
  captureUnmountedPromptFocus,
  onReleasePromptFocus,
}: {
  model: ThreadFooterModel;
  actions: ThreadStageActions;
  catchUpControl: ReactNode;
  contextRailLeadingContent?: ReactNode;
  captureUnmountedPromptFocus: (transfer: ComposerFocusTransfer) => void;
  onReleasePromptFocus?: (editor: HTMLElement | null | undefined) => boolean;
}) {
  return (
    <div
      className="group/footer flex flex-col has-[[data-above-composer-fixed-spacer=floating]]:-mt-8"
      data-thread-find-composer="true"
    >
      {catchUpControl}
      <div className="relative flex flex-col" data-thread-footer-stack="true">
        <LocalConversationAboveComposerPortalHost conversationId={model.threadId} />
        <LocalConversationAboveComposerQueuePortalHost conversationId={model.threadId} />
        <RenderBoundary
          resetKey={model.composerScopeIdentity ?? model.threadId}
          renderFailure={({ retry }) => (
            <div
              className={cn(
                COMPOSER_SURFACE_CLASS_NAME,
                "flex min-h-24 items-center justify-center rounded-3xl px-4",
              )}
            >
              <RenderFailureNotice className="text-size-chat-sm" onRetry={retry}>
                <FormattedMessage
                  id="conversation.footer.composerFailed"
                  defaultMessage="The composer couldn’t be shown"
                />
              </RenderFailureNotice>
            </div>
          )}
        >
          <LocalConversationComposerShell
            model={model}
            actions={actions}
            contextRailLeadingContent={contextRailLeadingContent}
            captureUnmountedPromptFocus={captureUnmountedPromptFocus}
            onReleasePromptFocus={onReleasePromptFocus}
          />
        </RenderBoundary>
      </div>
    </div>
  );
}

function LocalConversationFooterComponent({
  rightPanelComposerOverlay,
  ...props
}: LocalConversationFooterProps) {
  // The owner whose floating composer shows its conversation; any other owner starts compact.
  // Held here so switching between floating and docked presentations keeps it.
  const [expandedOwnerKey, setExpandedOwnerKey] = useState<string | null>(null);
  const sceneTarget = useRightPanelOverlayTarget(rightPanelComposerOverlay?.enabled === true);
  const target = rightPanelComposerOverlay?.target ?? sceneTarget;
  const floating =
    rightPanelComposerOverlay?.enabled === true &&
    (target !== null || rightPanelComposerOverlay.portalOnly === true);
  const owner = props.model.composerScopeIdentity ?? props.model.threadId;
  const previousPresentationRef = useRef({ floating, owner });
  const transferRef = useRef<ComposerFocusTransfer | null>(null);
  const captureUnmountedPromptFocus = useCallback((transfer: ComposerFocusTransfer) => {
    transferRef.current = transfer;
  }, []);
  const chat = props.model.composerChatKey;
  useLayoutEffect(() => {
    const transfer = transferRef.current;
    transferRef.current = null;
    const previous = previousPresentationRef.current;
    previousPresentationRef.current = { floating, owner };
    if (floating === previous.floating || owner !== previous.owner) return;
    if (chat && transfer?.isCurrent() && !composerDraftIntents.read(chat)) {
      requestComposerFocus(chat, transfer);
    }
  });

  if (floating) {
    return (
      <FloatingLocalConversationFooter
        {...props}
        overlay={rightPanelComposerOverlay}
        target={target}
        captureUnmountedPromptFocus={captureUnmountedPromptFocus}
        expandedOwnerKey={expandedOwnerKey}
        onExpandedOwnerKeyChange={setExpandedOwnerKey}
      />
    );
  }
  return (
    <DockedLocalConversationFooter
      {...props}
      captureUnmountedPromptFocus={captureUnmountedPromptFocus}
    />
  );
}

type LocalConversationFooterBranchProps = Omit<
  LocalConversationFooterProps,
  "rightPanelComposerOverlay"
> & { captureUnmountedPromptFocus: (transfer: ComposerFocusTransfer) => void };

/**
 * The composer floating over full-width content expands into its own view of the thread.
 */
function FloatingLocalConversationFooter({
  model,
  actions,
  normalizedPreview = null,
  onMarkConversationRead,
  overlay,
  target,
  captureUnmountedPromptFocus,
  expandedOwnerKey,
  onExpandedOwnerKeyChange,
}: LocalConversationFooterBranchProps & {
  overlay: NonNullable<LocalConversationFooterProps["rightPanelComposerOverlay"]>;
  target: HTMLElement | null;
  expandedOwnerKey: string | null;
  onExpandedOwnerKeyChange: (ownerKey: string | null) => void;
}) {
  const intl = useIntl();
  const transcriptOwnerKey = model.composerScopeIdentity?.trim() || model.threadId;
  const control = overlay.placement?.control;
  useLayoutEffect(() => {
    const intent = model.composerIntent;
    const chat = model.composerChatKey;
    if (
      control &&
      !control.state.visible &&
      chat &&
      intent &&
      composerDraftIntents.shouldReveal(chat, intent)
    ) {
      control.onStateChange({ visible: true });
    }
  }, [control, model.composerChatKey, model.composerIntent]);
  const hasTranscript = Boolean(overlay.transcript);
  const expanded = Boolean(
    hasTranscript && transcriptOwnerKey && expandedOwnerKey === transcriptOwnerKey,
  );
  // A completed, unread response is announced beside the compact composer.
  const announceCompletion = hasTranscript && model.conversation?.hasUnreadTurn === true;
  const previewEntry = announceCompletion ? normalizedPreview?.entry : null;
  const normalizedTurn = useCodexTranscriptTurnFromOwner(
    announceCompletion ? (normalizedPreview?.owner ?? null) : null,
    previewEntry?.historyEntityKey ?? null,
    null,
  );
  const legacyPreviewConversation = normalizedPreview ? null : model.conversation;
  const previewCwd = model.conversation?.cwd;
  const previewOutputDirectory = model.conversation?.projectlessOutputDirectory;
  const completedTurn = useMemo(() => {
    if (!announceCompletion) return null;

    const visibleTurns = normalizedPreview
      ? []
      : selectVisibleConversationTurnEntries({
          conversation: legacyPreviewConversation,
        });
    const latestVisibleTurn = normalizedPreview
      ? previewEntry && normalizedTurn
        ? { ...previewEntry, turn: normalizedTurn }
        : null
      : (visibleTurns[visibleTurns.length - 1] ?? null);
    if (!latestVisibleTurn) return null;

    const turn = selectTurnRenderModel({
      entry: latestVisibleTurn,
      surface: "preview",
      hostId: model.hostId,
      canEditTurnUserPrefix: false,
      canForkTurn: false,
      cwd: previewCwd,
      projectlessOutputDirectory: previewOutputDirectory,
    });
    return turn.isStreamingTurn ? null : turn;
  }, [
    announceCompletion,
    normalizedPreview,
    normalizedTurn,
    previewEntry,
    legacyPreviewConversation,
    previewCwd,
    previewOutputDirectory,
    model.hostId,
  ]);
  return (
    <FloatingComposer
      target={target}
      {...overlay.placement}
      attention={model.isThreadRunning ? "activity" : "none"}
      transcript={hasTranscript ? overlay.transcript : null}
      expanded={expanded}
      onExpandedChange={(next) => onExpandedOwnerKeyChange(next ? transcriptOwnerKey : null)}
      previews={
        completedTurn ? (
          <FloatingConversationCompletionPreview
            title={
              overlay.placement?.title ||
              model.conversation?.threadName?.trim() ||
              intl.formatMessage({ id: "conversation.footer.chat", defaultMessage: "Chat" })
            }
            preview={resolveFloatingConversationAnswerPreview(completedTurn)}
            onOpen={() => onExpandedOwnerKeyChange(transcriptOwnerKey)}
            onDismiss={() => onMarkConversationRead?.()}
          />
        ) : null
      }
    >
      <LocalConversationFooterChrome
        model={model}
        actions={actions}
        catchUpControl={null}
        captureUnmountedPromptFocus={captureUnmountedPromptFocus}
        contextRailLeadingContent={overlay.leadingContent}
      />
    </FloatingComposer>
  );
}

function DockedLocalConversationFooter({
  model,
  actions,
  variant = "thread",
  captureUnmountedPromptFocus,
}: LocalConversationFooterBranchProps) {
  const intl = useIntl();
  const {
    addScrollListener,
    finishLatestTurnSubmitPlacement,
    getLastScrollDistanceFromBottomPx,
    getScrollElement,
    prepareLatestTurnSubmitPlacement,
    catchUpToLatestTurn,
  } = useLocalConversationThreadScrollController();
  const [scrollDistanceFromBottomPx, setScrollDistanceFromBottomPx] = useState(() =>
    getLastScrollDistanceFromBottomPx(),
  );
  useEffect(() => addScrollListener(setScrollDistanceFromBottomPx), [addScrollListener]);

  const watchedClientId = useRef<string | null>(null);
  const { composerChatKey, projectId, threadId } = model;
  const originSessionId =
    composerChatKey?.kind === "session" || composerChatKey?.kind === "session-thread"
      ? composerChatKey.sessionId
      : threadId;
  useLayoutEffect(() => {
    if (variant !== "thread" || threadId === null) return;
    let previous = outgoingMessageOwner.getSnapshot();
    let placement: ReturnType<typeof prepareLatestTurnSubmitPlacement> | null = null;
    const releasePlacement = () => {
      if (placement) finishLatestTurnSubmitPlacement(placement, true);
      placement = null;
      watchedClientId.current = null;
    };
    // Capture at admission, before either the optimistic row or the collapsed Composer commits.
    const unsubscribe = outgoingMessageOwner.subscribe(() => {
      const snapshot = outgoingMessageOwner.getSnapshot();
      const admitted = snapshot.submissions.findLast(
        (candidate) =>
          !candidate.launch &&
          candidate.followUp !== "queue" &&
          candidate.threadId === threadId &&
          candidate.originSessionId === originSessionId &&
          candidate.originProjectId === projectId,
      );
      const wasPresent = previous.submissions.some(
        (candidate) => candidate.clientUserMessageId === admitted?.clientUserMessageId,
      );
      previous = snapshot;
      const clientId =
        admitted?.phase === "failed" ? null : (admitted?.clientUserMessageId ?? null);
      if (clientId === watchedClientId.current) return;
      releasePlacement();
      if (clientId === null || wasPresent || !getScrollElement()?.clientHeight) return;
      watchedClientId.current = clientId;
      placement = prepareLatestTurnSubmitPlacement();
    });
    return () => {
      unsubscribe();
      releasePlacement();
    };
  }, [
    finishLatestTurnSubmitPlacement,
    getScrollElement,
    originSessionId,
    prepareLatestTurnSubmitPlacement,
    projectId,
    threadId,
    variant,
  ]);

  const actionsWithSubmitPlacement = useMemo<ThreadStageActions>(() => {
    const runWithSubmitPlacement = async (operation: () => Promise<unknown>, clientId?: string) => {
      if (clientId && clientId === watchedClientId.current) {
        await operation();
        return;
      }
      const placement = prepareLatestTurnSubmitPlacement();
      await runWithCleanup(operation, {
        onError: (error) => {
          finishLatestTurnSubmitPlacement(placement, true);
          throw error;
        },
        cleanup: () => finishLatestTurnSubmitPlacement(placement),
      });
    };
    const resumeInterruptedTurn = actions.onResumeInterruptedTurn;
    return {
      ...actions,
      onSendPrompt: (prompt, options) =>
        runWithSubmitPlacement(
          () => actions.onSendPrompt(prompt, options),
          options?.submissionIdentity?.clientUserMessageId,
        ),
      onSteerPrompt: (input) =>
        runWithSubmitPlacement(
          () => actions.onSteerPrompt(input),
          input.submissionIdentity?.clientUserMessageId,
        ),
      ...(resumeInterruptedTurn
        ? {
            onResumeInterruptedTurn: () => runWithSubmitPlacement(resumeInterruptedTurn),
          }
        : {}),
      onSendQueuedFollowUpNow: (...args) =>
        runWithSubmitPlacement(() => actions.onSendQueuedFollowUpNow(...args)),
    };
  }, [actions, finishLatestTurnSubmitPlacement, prepareLatestTurnSubmitPlacement]);

  const showCatchUpControl =
    model.threadId !== null &&
    model.body.turnCount > 0 &&
    scrollDistanceFromBottomPx > THREAD_CATCH_UP_THRESHOLD_PX;
  const releasePromptFocus = (editor: HTMLElement | null | undefined) =>
    focusThreadScrollRegion(
      getScrollElement() ?? editor?.closest<HTMLElement>("[data-new-thread-home-main]"),
    );
  const catchUpControl = (
    <div
      // The step pill returns to the latest message too, and says more, so it takes the arrow's
      // place. The arrow fades where it stood while the footer makes room for the pill.
      className="relative h-0 transition-[opacity,visibility] duration-150 ease-in-out group-has-[[data-above-composer-fixed-spacer=floating]]/footer:top-8 group-has-[[data-turn-steps=pill]]/footer:invisible group-has-[[data-turn-steps=pill]]/footer:opacity-0 motion-reduce:transition-none"
      data-thread-catch-up-control="true"
    >
      <AnimatePresence initial={false}>
        {showCatchUpControl ? (
          <motion.div
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            initial={{ opacity: 0 }}
            transition={{ duration: 0.15, ease: "easeInOut" }}
            className="pointer-events-none absolute inset-x-0 bottom-[calc(100%+6*var(--spacing))] z-30 flex justify-center print:hidden"
          >
            <button
              type="button"
              aria-label={intl.formatMessage({
                id: "conversation.footer.scrollToLatest",
                defaultMessage: "Scroll to latest message",
              })}
              onClick={catchUpToLatestTurn}
              className={cn(
                FLOATING_PILL_CLASS,
                FLOATING_PILL_HOVER_CLASS,
                "pointer-events-auto inline-flex size-8 cursor-interaction items-center justify-center text-token-foreground",
              )}
            >
              <DownArrowIcon className="size-5" />
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );

  return (
    <div
      className={
        variant === "newThreadHome"
          ? "min-w-0 w-full"
          : "mx-auto flex w-full max-w-(--thread-content-max-width) flex-col px-toolbar"
      }
    >
      <LocalConversationFooterChrome
        model={model}
        actions={actionsWithSubmitPlacement}
        catchUpControl={catchUpControl}
        captureUnmountedPromptFocus={captureUnmountedPromptFocus}
        onReleasePromptFocus={releasePromptFocus}
      />
    </div>
  );
}

export const LocalConversationFooter = memo(LocalConversationFooterComponent);
