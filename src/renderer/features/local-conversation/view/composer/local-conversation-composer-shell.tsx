import { useContentImage } from "@/lib/content-image/use-content-image";
import { ConversationImageScopeProvider } from "../conversation-markdown-source";
import type { ComposerFocusTransfer } from "@/lib/composer-draft-intents";
import { getIntl, useIntl } from "@/lib/i18n";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { AsyncQuestionComposer } from "./async-question-surface";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import {
  closestCenter,
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type Modifier,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { AnimatePresence, motion } from "motion/react";
import {
  forwardRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ButtonHTMLAttributes,
  type FormEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  ActivitySpinnerIcon,
  AutomationMoreIcon,
  ComposerResumeIcon,
  DeleteIcon,
  EditIcon,
  PluginsIcon,
  QueueFailureIcon,
  ReadFilesIcon,
  QueuePauseIcon,
  QueueSteerIcon,
  QueuedFollowUpIcon,
  SidePanelSideChatIcon,
  SidebarManualOrderIcon,
} from "@/components/shared/icons";
import { serializeSortableTranslation } from "@/lib/sortable-transform";
import {
  NodexDialog,
  NodexDialogAction,
  NodexDialogBody,
  NodexDialogContent,
  NodexDialogDescription,
  NodexDialogFooter,
  NodexDialogForm,
  NodexDialogHeader,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import { NodexTooltip } from "@/components/ui/tooltip";
import { toast } from "@/components/ui/toast";
import { toastFailure } from "@/lib/failure-toast";
import { useCanonicalOrderHandoff } from "@/lib/use-canonical-order-handoff";
import { cn } from "@/lib/utils";
import { outgoingMessageOwner } from "@/features/conversation-launch/outgoing-message-owner";
import { HeldMessageActions, HeldMessageReason } from "@/features/conversation-launch/held-message";
import {
  OutgoingMessageStatus,
  useSlowOutgoingMessage,
} from "@/features/conversation-launch/outgoing-message-status";
import type {
  ThreadComposerShellQueuedFollowUpRowModel,
  ThreadFooterModel,
  ThreadStageActions,
} from "../../thread-stage-types";
import { getThreadGoalMessage } from "../../thread-goal-copy";
import { ModelSelectorDropdown, ThreadComposer } from "./local-conversation-thread-composer";
import { ComposerAdaptiveFooter } from "@/components/composer/composer-adaptive-footer";
import {
  useComposerIntelligenceController,
  type ComposerIntelligenceController,
} from "./use-composer-intelligence-controller";
import {
  shouldShowThreadComposerStatusStrip,
  ThreadComposerStatusStrip,
} from "./local-conversation-thread-composer-status-strip";
import { ComposerContextRail, ComposerContextRailSlot } from "../composer-context-rail";
import { CodexPendingRequestCard } from "./request-cards/codex-pending-request-card";
import { CODEX_THREAD_ACCORDION_TRANSITION } from "../shared/thread-motion";
import {
  LOCAL_CONVERSATION_FIXED_ABOVE_COMPOSER_QUEUE_PORTAL_ATTRIBUTE,
  LOCAL_CONVERSATION_FIXED_ABOVE_COMPOSER_QUEUE_PORTAL_ID,
} from "../local-conversation-above-composer-portal";
import { buildCodexCanonicalRequestIdentityKey } from "../../../../../shared/codex-conversation-state/codex-conversation-state";
import { usePortalHost } from "../use-portal-host";
import { ThreadGoalStatusRow } from "./local-conversation-thread-goal-status-row";
import {
  isConversationGoalOpen,
  selectConversationGoal,
} from "../../../../../shared/conversation-goal";

import {
  ComposerScope,
  ThreadScope,
  resolveComposerScopeIdentity,
} from "@/lib/workbench-ui-scopes";
import { ScopeProvider, useScopeHandle, useScopedAtom } from "@/lib/maitai";
import { activeComposerFocusNonceAtom } from "./composer-draft-state";
import { useContextualKeyboardActionTarget } from "@/lib/use-contextual-keyboard-action-target";
import { markContextualKeyboardActionTargetActive } from "@/lib/contextual-keyboard-actions";

interface LocalConversationComposerShellProps {
  model: ThreadFooterModel;
  actions: ThreadStageActions;
  contextRailLeadingContent?: ReactNode;
  onReleasePromptFocus?: (editor: HTMLElement | null | undefined) => boolean;
  captureUnmountedPromptFocus?: (transfer: ComposerFocusTransfer) => void;
}

const QUEUE_GHOST_BUTTON_CLASS_NAME =
  "no-drag cursor-interaction inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-transparent text-token-text-tertiary select-none electron:rounded-md enabled:hover:bg-token-list-hover-background data-[state=open]:bg-token-list-hover-background focus:outline-none focus-visible:ring-2 focus-visible:ring-token-focus-border focus-visible:ring-offset-0 disabled:cursor-default disabled:pointer-events-none";
const QUEUE_MENU_ICON_CLASS_NAME =
  "icon-xs text-token-foreground opacity-75 group-focus:opacity-100 group-hover:opacity-100";

const QueueActionButton = forwardRef<
  HTMLButtonElement,
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> & { ariaLabel: string }
>(function QueueActionButton({ ariaLabel, className, children, ...buttonProps }, ref) {
  return (
    <button
      {...buttonProps}
      ref={ref}
      type="button"
      aria-label={ariaLabel}
      aria-disabled={buttonProps.disabled || undefined}
      className={cn(
        QUEUE_GHOST_BUTTON_CLASS_NAME,
        "flex items-center justify-center p-0.5 electron:p-1",
        className,
      )}
    >
      {children}
    </button>
  );
});

function QueueLabelActionButton({
  ariaLabel,
  onClick,
  disabled = false,
  children,
}: {
  ariaLabel: string;
  onClick?: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={cn(QUEUE_GHOST_BUTTON_CLASS_NAME, "px-2 py-0.5 text-sm leading-[18px]")}
      aria-label={ariaLabel}
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      aria-disabled={disabled || undefined}
    >
      {children}
    </button>
  );
}

function ComposerShellCard({ children, hidden }: { children: ReactNode; hidden?: boolean }) {
  return (
    <div hidden={hidden} className="relative overflow-clip text-token-foreground">
      {children}
    </div>
  );
}

function clampTransformToRect(
  transform: { x: number; y: number; scaleX: number; scaleY: number },
  rect: {
    top: number;
    left: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  },
  containerRect: {
    top: number;
    left: number;
    width: number;
    height: number;
  },
) {
  const nextTransform = { ...transform };

  if (rect.top + transform.y <= containerRect.top) {
    nextTransform.y = containerRect.top - rect.top;
  } else if (rect.bottom + transform.y >= containerRect.top + containerRect.height) {
    nextTransform.y = containerRect.top + containerRect.height - rect.bottom;
  }

  if (rect.left + transform.x <= containerRect.left) {
    nextTransform.x = containerRect.left - rect.left;
  } else if (rect.right + transform.x >= containerRect.left + containerRect.width) {
    nextTransform.x = containerRect.left + containerRect.width - rect.right;
  }

  return nextTransform;
}

const restrictHorizontalTransform: Modifier = ({ transform }) => {
  return {
    ...transform,
    x: 0,
  };
};

const restrictToScrollableAncestor: Modifier = ({
  draggingNodeRect,
  transform,
  scrollableAncestorRects,
}) => {
  const scrollRect = scrollableAncestorRects[0];
  if (!draggingNodeRect || !scrollRect) {
    return transform;
  }

  return clampTransformToRect(transform, draggingNodeRect, scrollRect);
};

function QueuedFollowUpTooltipContent() {
  const intl = useIntl();
  return (
    <>
      {intl.formatMessage({
        id: "conversation.localConversationComposerShell.steerWithoutInterrupting",
        defaultMessage: "Submit without interrupting the model",
      })}
    </>
  );
}

function FailedQueuedFollowUpWarningTooltipContent() {
  const intl = useIntl();
  return (
    <div className="max-w-sm space-y-1 text-center whitespace-normal">
      <p>
        {intl.formatMessage({
          id: "conversation.localConversationComposerShell.queueSendFailed",
          defaultMessage: "This queued message could not be sent",
        })}
      </p>
      <p className="opacity-65">
        {intl.formatMessage({
          id: "conversation.localConversationComposerShell.continueQueueHint",
          defaultMessage: "Retry, edit, or delete it to continue the queue",
        })}
      </p>
    </div>
  );
}

function FailedQueuedFollowUpRetryTooltipContent() {
  const intl = useIntl();
  return (
    <div className="max-w-sm space-y-1 text-center whitespace-normal">
      <p>
        {intl.formatMessage({
          id: "conversation.localConversationComposerShell.retryQueueSend",
          defaultMessage: "Try sending this queued message again",
        })}
      </p>
      <p className="opacity-65">
        {intl.formatMessage({
          id: "conversation.localConversationComposerShell.queueRetryFailedHint",
          defaultMessage: "Edit or delete it if retry keeps failing",
        })}
      </p>
    </div>
  );
}

function useDecodedQueueImage(source: string | null) {
  const { previewSrc, isLoading, isError } = useContentImage(source ?? "");
  const [decoded, setDecoded] = useState<{ src: string; failed: boolean } | null>(null);
  useEffect(() => {
    if (!previewSrc) return;
    const image = new Image();
    image.src = previewSrc;
    let current = true;
    const result = typeof image.decode === "function" ? image.decode() : Promise.resolve();
    void result.then(
      () => {
        if (current) setDecoded({ src: previewSrc, failed: false });
      },
      () => {
        if (current) setDecoded({ src: previewSrc, failed: true });
      },
    );
    return () => {
      current = false;
    };
  }, [previewSrc]);
  const current = decoded?.src === previewSrc ? decoded : null;
  return {
    ready: current && !current.failed ? current.src : null,
    failed: isError || (!isLoading && previewSrc === null) || current?.failed === true,
  };
}

function QueueImagePreview({
  source,
  optimisticSource,
  alt,
}: {
  source: string;
  optimisticSource?: string | null;
  alt: string;
}) {
  const [submittedSource, setSubmittedSource] = useState(optimisticSource ?? null);
  if (optimisticSource && submittedSource !== optimisticSource)
    setSubmittedSource(optimisticSource);
  const submission = useDecodedQueueImage(submittedSource);
  const saved = useDecodedQueueImage(source === submittedSource ? null : source);
  const preview = source === submittedSource ? submission : saved;
  const [shown, setShown] = useState<string | null>(null);
  if (preview.ready && shown !== preview.ready) setShown(preview.ready);
  const tile = "composer-attachment-surface size-6 shrink-0 rounded border border-strong";
  if (preview.failed)
    return (
      <span role="img" aria-label={alt} className={cn(tile, "flex items-center justify-center")}>
        <QueueFailureIcon aria-hidden="true" className="size-3" />
      </span>
    );
  const image = preview.ready ?? shown ?? submission.ready;
  return image ? (
    <img src={image} alt={alt} draggable={false} className={cn(tile, "object-cover")} />
  ) : (
    <span aria-hidden="true" className={tile} />
  );
}

/** Says which Mods rewrite a waiting message once it leaves the queue. */
function QueuedRewriteMark({
  rewriting,
}: {
  readonly rewriting: NonNullable<ThreadComposerShellQueuedFollowUpRowModel["rewriting"]>;
}) {
  const intl = useIntl();
  const label = intl.formatMessage(
    { id: "messageMods.willRewrite", defaultMessage: "{names} will rewrite this" },
    {
      names: intl.formatList(
        rewriting.map(({ name }) => name),
        { type: "conjunction" },
      ),
    },
  );
  return (
    <NodexTooltip side="top" tooltipContent={label}>
      <span role="img" aria-label={label} className="flex shrink-0 text-token-text-tertiary">
        <PluginsIcon className="icon-2xs" />
      </span>
    </NodexTooltip>
  );
}

function QueuedFollowUpRow({
  row,
  actions,
  isQueueingEnabled,
  threadId,
  canDrag,
  queueReadFailed,
}: {
  row: ThreadComposerShellQueuedFollowUpRowModel;
  actions: ThreadStageActions;
  isQueueingEnabled: boolean;
  threadId: string;
  canDrag: boolean;
  queueReadFailed: boolean;
}) {
  const intl = useIntl();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: row.followUpId, disabled: !canDrag });
  const isFailed = row.pauseKind === "failed";
  const outgoing = row.outgoing;
  const isInFlight = row.isInFlight === true;
  const needsRefresh = queueReadFailed && outgoing !== undefined && outgoing.failure === null;
  const disabled = isInFlight || outgoing !== undefined;
  const heldBy = outgoing?.held?.failure?.held;
  const slowOutgoing = useSlowOutgoingMessage(outgoing ? row.clientUserMessageId : null);
  const pastedTextCount = row.promptInput?.textAttachments?.length ?? 0;

  return (
    <motion.div
      ref={setNodeRef}
      style={{
        transform: serializeSortableTranslation(transform),
        transition,
      }}
      initial={false}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={CODEX_THREAD_ACCORDION_TRANSITION}
      className={row.preloading ? "hidden" : "overflow-visible"}
    >
      <div
        data-queued-follow-up-row={row.preloading ? undefined : row.followUpId}
        aria-busy={outgoing ? !needsRefresh && outgoing.failure === null : undefined}
        className={cn(
          "group flex min-w-0 items-center justify-between gap-2 py-0.5 text-sm",
          (isDragging || isInFlight) && "opacity-60",
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="flex h-4 shrink-0 items-center justify-center">
            {canDrag ? (
              <span
                ref={setActivatorNodeRef}
                className="relative -ms-3 flex h-4 cursor-grab items-center justify-center ps-3 active:cursor-grabbing"
                {...attributes}
                {...listeners}
              >
                <SidebarManualOrderIcon
                  className={cn(
                    "icon-2xs text-token-text-tertiary/70 pointer-events-none absolute start-0 top-1/2 -translate-y-1/2 transition-opacity",
                    isDragging ? "opacity-100" : "opacity-0 group-hover:opacity-100",
                  )}
                />
                <QueuedFollowUpIcon className="text-token-text-tertiary/70" />
              </span>
            ) : (
              <QueuedFollowUpIcon className="text-token-text-tertiary/70" />
            )}
          </span>
          <div className="min-w-0 flex-1 leading-4">
            <div className="flex min-w-0 items-start gap-1.5">
              {isFailed ? (
                <NodexTooltip tooltipContent={<FailedQueuedFollowUpWarningTooltipContent />}>
                  <span
                    className="mt-0.5 inline-flex shrink-0"
                    aria-label={intl.formatMessage({
                      id: "conversation.localConversationComposerShell.queueDeliveryFailed",
                      defaultMessage: "Queue delivery failed",
                    })}
                  >
                    <QueueFailureIcon className="text-[var(--color-text-warning)]" />
                  </span>
                </NodexTooltip>
              ) : null}
              {needsRefresh ? (
                <QueueFailureIcon
                  aria-label={intl.formatMessage({
                    id: "conversation.localConversationComposerShell.loadQueueFailed",
                    defaultMessage: "Queued messages could not be loaded",
                  })}
                  className="shrink-0 text-[var(--color-text-warning)]"
                />
              ) : null}
              {row.imagePreviewSource ? (
                <QueueImagePreview
                  source={row.imagePreviewSource}
                  optimisticSource={row.optimisticImagePreviewSource}
                  alt={intl.formatMessage({
                    id: "conversation.localConversationComposerShell.imageAttachment",
                    defaultMessage: "Image attachment",
                  })}
                />
              ) : null}
              {pastedTextCount > 0 ? (
                <span
                  role="img"
                  aria-label={intl.formatMessage(
                    {
                      id: "conversation.localConversationComposerShell.pastedText",
                      defaultMessage: "{count, plural, one {Pasted text} other {# pasted texts}}",
                    },
                    { count: pastedTextCount },
                  )}
                  className="flex shrink-0 items-center gap-0.5 self-center text-xs text-token-text-secondary tabular-nums"
                >
                  <ReadFilesIcon className="icon-2xs" />
                  {pastedTextCount > 1 ? intl.formatNumber(pastedTextCount) : null}
                </span>
              ) : null}
              <span className="text-size-chat line-clamp-1 max-h-lh min-w-0 self-center leading-5 whitespace-pre-wrap text-token-foreground">
                {row.displayText ||
                  intl.formatMessage({
                    id: "conversation.localConversationComposerShell.queuedFollowUp",
                    defaultMessage: "Queued follow-up",
                  })}
              </span>
            </div>
            {heldBy ? <HeldMessageReason held={heldBy} className="block text-xs" /> : null}
          </div>
        </div>
        {isInFlight ? <ActivitySpinnerIcon className="icon-2xs shrink-0" /> : null}
        {row.rewriting?.length && !isInFlight && !outgoing ? (
          <QueuedRewriteMark rewriting={row.rewriting} />
        ) : null}
        {outgoing?.failure ? (
          <div className="flex shrink-0 items-center gap-1">
            {heldBy && outgoing.held ? (
              <HeldMessageActions message={outgoing.held} held={heldBy} />
            ) : (
              <NodexTooltip tooltipContent={outgoing.failure}>
                <span className="text-xs text-[var(--color-text-warning)]">
                  {intl.formatMessage({
                    id: "conversation.localConversationComposerShell.followUpNotSent",
                    defaultMessage: "Not sent",
                  })}
                </span>
              </NodexTooltip>
            )}
            <QueueActionButton
              ariaLabel={intl.formatMessage({
                id: "conversation.localConversationComposerShell.dismissUnsentFollowUp",
                defaultMessage: "Dismiss unsent message",
              })}
              onClick={() => outgoingMessageOwner.dismiss(outgoing.launchId)}
            >
              <DeleteIcon className="icon-2xs" />
            </QueueActionButton>
          </div>
        ) : slowOutgoing ? (
          <OutgoingMessageStatus message={slowOutgoing} className="me-1 shrink-0" />
        ) : (
          <div className="flex shrink-0 items-center gap-1">
            {row.canSendNow !== false ? (
              <NodexTooltip
                side="top"
                tooltipContent={
                  isFailed ? (
                    <FailedQueuedFollowUpRetryTooltipContent />
                  ) : (
                    <QueuedFollowUpTooltipContent />
                  )
                }
                tooltipBodyClassName="max-w-80 text-center whitespace-normal leading-snug"
              >
                <QueueLabelActionButton
                  ariaLabel={
                    isFailed
                      ? intl.formatMessage({
                          id: "conversation.localConversationComposerShell.retryQueueSend",
                          defaultMessage: "Try sending this queued message again",
                        })
                      : intl.formatMessage({
                          id: "conversation.localConversationComposerShell.steerWithoutInterrupting",
                          defaultMessage: "Submit without interrupting the model",
                        })
                  }
                  disabled={disabled}
                  onClick={() => {
                    void actions.onSendQueuedFollowUpNow(threadId, row.followUpId);
                  }}
                >
                  <QueueSteerIcon />
                  <span>
                    {isFailed
                      ? intl.formatMessage({
                          id: "conversation.localConversationComposerShell.retry",
                          defaultMessage: "Retry",
                        })
                      : intl.formatMessage({
                          id: "conversation.localConversationComposerShell.steer",
                          defaultMessage: "Steer",
                        })}
                  </span>
                </QueueLabelActionButton>
              </NodexTooltip>
            ) : null}
            <QueueActionButton
              ariaLabel={intl.formatMessage({
                id: "conversation.localConversationComposerShell.deleteQueuedMessage",
                defaultMessage: "Delete queued message",
              })}
              disabled={disabled}
              onClick={() => {
                void actions.onRemoveQueuedFollowUp(threadId, row.followUpId);
              }}
            >
              <DeleteIcon className="icon-2xs" />
            </QueueActionButton>
            <NodexDropdownMenu
              triggerButton={
                <QueueActionButton
                  ariaLabel={intl.formatMessage({
                    id: "conversation.localConversationComposerShell.queuedMessageActions",
                    defaultMessage: "Queued message actions",
                  })}
                  disabled={disabled}
                >
                  <AutomationMoreIcon className="icon-2xs" />
                </QueueActionButton>
              }
              side="top"
              align="end"
              contentWidth="xs"
            >
              <NodexDropdownItem
                disabled={disabled}
                onSelect={() => {
                  void actions.onEditQueuedFollowUp({
                    threadId,
                    followUpId: row.followUpId,
                    prompt: row.prompt,
                    promptInput: row.promptInput,
                    ledgerRevision: row.ledgerRevision,
                  });
                }}
                leftSlot={<EditIcon className={QUEUE_MENU_ICON_CLASS_NAME} />}
              >
                {intl.formatMessage({
                  id: "conversation.localConversationComposerShell.editMessage",
                  defaultMessage: "Edit message",
                })}
              </NodexDropdownItem>
              {actions.onOpenSideChat ? (
                <NodexDropdownItem
                  disabled={disabled}
                  onSelect={() => {
                    void actions.onOpenSideChat?.({
                      kind: "submit",
                      prompt: row.prompt,
                      promptInput: row.promptInput,
                    });
                  }}
                  leftSlot={<SidePanelSideChatIcon className={QUEUE_MENU_ICON_CLASS_NAME} />}
                >
                  {intl.formatMessage({
                    id: "conversation.localConversationComposerShell.openSideChat",
                    defaultMessage: "Open in side chat",
                  })}
                </NodexDropdownItem>
              ) : null}
              <NodexDropdownSeparator />
              <NodexDropdownItem
                onSelect={() => {
                  actions.onQueueingEnabledChange(!isQueueingEnabled);
                }}
                leftSlot={<QueuedFollowUpIcon className={QUEUE_MENU_ICON_CLASS_NAME} />}
              >
                {isQueueingEnabled
                  ? intl.formatMessage({
                      id: "conversation.localConversationComposerShell.disableQueue",
                      defaultMessage: "Turn off queueing",
                    })
                  : intl.formatMessage({
                      id: "conversation.localConversationComposerShell.enableQueue",
                      defaultMessage: "Turn on queueing",
                    })}
              </NodexDropdownItem>
            </NodexDropdownMenu>
          </div>
        )}
      </div>
    </motion.div>
  );
}

const isWaitingRow = (row: ThreadComposerShellQueuedFollowUpRowModel) =>
  !row.outgoing && !row.preloading;

/** Rows on their way in or out keep their places; the waiting ones fill the rest in this order. */
function orderWaitingRows(
  rows: readonly ThreadComposerShellQueuedFollowUpRowModel[],
  waitingIds: readonly string[],
): readonly ThreadComposerShellQueuedFollowUpRowModel[] {
  const waiting = new Map(rows.filter(isWaitingRow).map((row) => [row.followUpId, row] as const));
  const ordered = waitingIds.flatMap((id) => waiting.get(id) ?? []);
  return rows.map((row) => (isWaitingRow(row) ? (ordered.shift() ?? row) : row));
}

const reportQueueReorderFailure = (error: unknown) =>
  toastFailure(
    getIntl().formatMessage({
      id: "conversation.localConversationComposerShell.reorderQueueFailed",
      defaultMessage: "Could not reorder the queue",
    }),
    error,
  );

function QueuePanel({ model, actions }: { model: ThreadFooterModel; actions: ThreadStageActions }) {
  const intl = useIntl();
  const threadId = model.threadId;
  const queuedFollowUpRows = model.composerShell.queuedFollowUpRows;
  const queueStatus = model.composerShell.queuedFollowUpStatus ?? "ready";
  const queueError = model.composerShell.queuedFollowUpError ?? null;
  const pausedRow = queuedFollowUpRows.find(
    (row) => row.pauseKind === "interrupted" || row.pauseKind === "held",
  );
  const queuePause =
    model.composerShell.queuedFollowUpPause ??
    (pausedRow ? { kind: pausedRow.pauseKind, reason: pausedRow.pausedReason } : null);
  const hasInFlightRow = queuedFollowUpRows.some((row) => row.isInFlight === true);
  const [isResumePending, setResumePending] = useState(false);
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 6,
      },
    }),
  );
  const { displayedIds: queuedFollowUpIds, submit: submitOrder } = useCanonicalOrderHandoff({
    canonicalIds: queuedFollowUpRows.filter(isWaitingRow).map((row) => row.followUpId),
    reportError: reportQueueReorderFailure,
  });

  if (!threadId) return null;
  const preloading =
    queueStatus === "ready" && !queuePause && queuedFollowUpRows.every((row) => row.preloading);

  const handleDragEnd = (event: DragEndEvent) => {
    if (hasInFlightRow) return;
    const overId = event.over?.id;
    if (!overId) {
      return;
    }

    const activeId = String(event.active.id);
    const nextOverId = String(overId);
    if (activeId === nextOverId) {
      return;
    }

    const previousIndex = queuedFollowUpIds.indexOf(activeId);
    const nextIndex = queuedFollowUpIds.indexOf(nextOverId);
    if (previousIndex < 0 || nextIndex < 0) {
      return;
    }

    const nextIds = arrayMove([...queuedFollowUpIds], previousIndex, nextIndex);
    submitOrder(nextIds, () => actions.onReorderQueuedFollowUps(threadId, nextIds));
  };

  const handleResume = async () => {
    const resume = actions.onResumeQueuedFollowUps;
    if (!resume || isResumePending) return;
    setResumePending(true);
    return runWithCleanup(
      async () => {
        await resume(threadId);
      },
      {
        onError: (error) => {
          toast.danger(
            error instanceof Error
              ? error.message
              : getIntl().formatMessage({
                  id: "conversation.localConversationComposerShell.resumeQueueFailed",
                  defaultMessage: "Could not resume the queue",
                }),
            {
              id: "queued-follow-up-resume-failed",
            },
          );
        },
        cleanup: () => {
          setResumePending(false);
        },
      },
    );
  };

  return (
    <ComposerShellCard hidden={preloading}>
      <div className="vertical-scroll-fade-mask hide-scrollbar flex max-h-[30dvh] flex-col gap-px overflow-x-hidden overflow-y-auto px-3 py-row-y">
        {queuePause ? (
          <>
            <div className="group flex min-w-0 items-center justify-between gap-2 py-0.5 text-sm">
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <span className="flex h-4 shrink-0 items-center justify-center">
                  <QueuePauseIcon className="text-token-text-tertiary/70" />
                </span>
                <div className="text-size-chat min-w-0 flex-1 leading-4 text-token-foreground">
                  {queuePause.kind === "held"
                    ? queuePause.reason
                    : intl.formatMessage({
                        id: "conversation.localConversationComposerShell.queueInterrupted",
                        defaultMessage: "Queue paused because you interrupted",
                      })}
                </div>
              </div>
              <QueueLabelActionButton
                ariaLabel={intl.formatMessage({
                  id: "conversation.localConversationComposerShell.resume",
                  defaultMessage: "Resume",
                })}
                disabled={isResumePending || !actions.onResumeQueuedFollowUps}
                onClick={() => void handleResume()}
              >
                {isResumePending ? (
                  <ActivitySpinnerIcon className="icon-2xs shrink-0" />
                ) : (
                  <ComposerResumeIcon className="icon-2xs shrink-0" />
                )}
                <span>
                  {intl.formatMessage({
                    id: "conversation.localConversationComposerShell.resume",
                    defaultMessage: "Resume",
                  })}
                </span>
              </QueueLabelActionButton>
            </div>
            <div className="border-t border-subtle" aria-hidden="true" />
          </>
        ) : null}
        {queueStatus === "loading" ? (
          <div className="text-secondary flex items-center gap-2 py-1 text-sm" role="status">
            <ActivitySpinnerIcon className="icon-2xs" />
            <span>
              {intl.formatMessage({
                id: "conversation.localConversationComposerShell.loadingQueue",
                defaultMessage: "Loading queued messages…",
              })}
            </span>
          </div>
        ) : null}
        {queueStatus === "error" ? (
          <div className="flex items-start gap-2 py-1 text-sm text-danger" role="alert">
            <QueueFailureIcon />
            <span>
              {queueError ||
                intl.formatMessage({
                  id: "conversation.localConversationComposerShell.loadQueueFailed",
                  defaultMessage: "Queued messages could not be loaded",
                })}
            </span>
          </div>
        ) : null}
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={[restrictHorizontalTransform, restrictToScrollableAncestor]}
          onDragEnd={handleDragEnd}
        >
          <SortableContext items={[...queuedFollowUpIds]} strategy={verticalListSortingStrategy}>
            <ConversationImageScopeProvider
              hostId={model.hostId}
              cwd={model.conversation?.cwd ?? null}
              composerTarget={null}
              resolveRuntimeAttachment={model.provider?.resolveRuntimeAttachment}
            >
              <AnimatePresence initial={false}>
                {orderWaitingRows(queuedFollowUpRows, queuedFollowUpIds).map((row) => (
                  <QueuedFollowUpRow
                    key={row.clientUserMessageId ?? row.followUpId}
                    row={row}
                    actions={actions}
                    isQueueingEnabled={model.isQueueingEnabled}
                    threadId={threadId}
                    queueReadFailed={queueStatus === "error"}
                    canDrag={
                      !row.preloading &&
                      !row.outgoing &&
                      queuedFollowUpIds.length > 1 &&
                      !hasInFlightRow
                    }
                  />
                ))}
              </AnimatePresence>
            </ConversationImageScopeProvider>
          </SortableContext>
        </DndContext>
        {model.composerShell.queuedFollowUpHasPreviousPage ||
        model.composerShell.queuedFollowUpHasNextPage ? (
          <div className="flex justify-end gap-2 px-3 pb-2 text-xs">
            <button
              type="button"
              disabled={!model.composerShell.queuedFollowUpHasPreviousPage}
              onClick={() => {
                void actions.onPreviousQueuedFollowUpPage?.();
              }}
            >
              {intl.formatMessage({
                id: "conversation.localConversationComposerShell.previous",
                defaultMessage: "Previous",
              })}
            </button>
            <button
              type="button"
              disabled={!model.composerShell.queuedFollowUpHasNextPage}
              onClick={() => {
                void actions.onNextQueuedFollowUpPage?.();
              }}
            >
              {intl.formatMessage({
                id: "conversation.localConversationComposerShell.next",
                defaultMessage: "Next",
              })}
            </button>
          </div>
        ) : null}
      </div>
    </ComposerShellCard>
  );
}

function RequestCardStack({
  model,
  actions,
  intelligenceController,
}: {
  model: ThreadFooterModel;
  actions: ThreadStageActions;
  intelligenceController: ComposerIntelligenceController;
}) {
  const entries = [model.composerShell.backgroundRequest, model.composerShell.activeRequest].filter(
    (entry) => entry !== null,
  );

  return (
    <div className="relative flex flex-col gap-2">
      {entries.map((entry) => {
        if (!entry) {
          return null;
        }
        return (
          <div
            key={`${entry.surface}:${buildCodexCanonicalRequestIdentityKey(entry.request.requestId)}`}
            data-workbench-pending-request={
              entry === (model.composerShell.activeRequest ?? model.composerShell.backgroundRequest)
                ? ""
                : undefined
            }
            className="flex flex-col"
          >
            <CodexPendingRequestCard
              entry={entry}
              actions={actions}
              intelligenceController={intelligenceController}
            />
          </div>
        );
      })}
      {model.composerShell.activeRequest?.request.type === "implementPlan" ? (
        <div data-implement-plan-intelligence-footer="true">
          <ComposerAdaptiveFooter
            input={null}
            layout="multiline"
            leadingControls={
              <ModelSelectorDropdown model={model} controller={intelligenceController} />
            }
            trailingControls={null}
          />
        </div>
      ) : null}
    </div>
  );
}

export type ComposerReplacementOwner = "normal" | "requestStack";

export function resolveComposerReplacementOwner(input: {
  threadId: string | null;
  isResponseInProgress: boolean;
  hasRequestCards: boolean;
}): ComposerReplacementOwner {
  if (!input.threadId) return "normal";
  if (input.hasRequestCards) return "requestStack";
  return "normal";
}

function ThreadGoalResumeConfirmationDialog({
  model,
  actions,
}: {
  model: ThreadFooterModel;
  actions: ThreadStageActions;
}) {
  const intl = useIntl();
  const goal = model.conversation?.threadGoalResumeConfirmation ?? null;
  const threadId = model.threadId;
  const [pendingAction, setPendingAction] = useState<"dismiss" | "resume" | null>(null);

  if (!threadId || !goal) {
    return null;
  }

  const isPaused = goal.status === "paused";
  const title = isPaused
    ? getThreadGoalMessage("composer.threadGoal.resumeConfirmation.title", intl)
    : getThreadGoalMessage("composer.threadGoal.resumeConfirmation.resumableTitle", intl);
  const dismissLabel = isPaused
    ? getThreadGoalMessage("composer.threadGoal.resumeConfirmation.keepPaused", intl)
    : getThreadGoalMessage("composer.threadGoal.resumeConfirmation.notNow", intl);
  const isBusy = pendingAction !== null;

  const handleDismiss = async () => {
    const dismiss = actions.onDismissThreadGoalResumeConfirmation;
    if (!dismiss) {
      return;
    }

    setPendingAction("dismiss");
    return runWithCleanup(
      async () => {
        await dismiss(threadId);
      },
      {
        onError: () => {
          toast.danger(getThreadGoalMessage("composer.threadGoal.resumeConfirmation.dismissError"));
        },
        cleanup: () => {
          setPendingAction(null);
        },
      },
    );
  };

  const handleResume = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const setGoal = actions.onSetThreadGoal;
    if (!setGoal) {
      return;
    }

    setPendingAction("resume");
    return runWithCleanup(
      async () => {
        await setGoal({
          threadId,
          status: "active",
        });
      },
      {
        onError: () => {
          toast.danger(getThreadGoalMessage("composer.threadGoal.statusUpdateError"));
        },
        cleanup: () => {
          setPendingAction(null);
        },
      },
    );
  };

  return (
    <NodexDialog
      open
      onOpenChange={(open) => {
        if (!open) {
          void handleDismiss();
        }
      }}
    >
      <NodexDialogContent showCloseButton={false}>
        <NodexDialogForm onSubmit={handleResume}>
          <NodexDialogHeader>
            <NodexDialogTitle>{title}</NodexDialogTitle>
            <NodexDialogDescription>
              {getThreadGoalMessage("composer.threadGoal.resumeConfirmation.subtitle", intl)}
            </NodexDialogDescription>
          </NodexDialogHeader>
          <NodexDialogBody>
            <div className="line-clamp-4 rounded-lg bg-token-bg-secondary px-3 py-2 text-sm text-token-foreground">
              {goal.objective}
            </div>
          </NodexDialogBody>
          <NodexDialogFooter>
            <NodexDialogAction
              disabled={isBusy || !actions.onDismissThreadGoalResumeConfirmation}
              onClick={() => {
                void handleDismiss();
              }}
            >
              {dismissLabel}
            </NodexDialogAction>
            <NodexDialogAction
              type="submit"
              tone="primary"
              disabled={isBusy || !actions.onSetThreadGoal}
            >
              {getThreadGoalMessage("composer.threadGoal.resumeConfirmation.resume", intl)}
            </NodexDialogAction>
          </NodexDialogFooter>
        </NodexDialogForm>
      </NodexDialogContent>
    </NodexDialog>
  );
}

export function LocalConversationComposerShell(props: LocalConversationComposerShellProps) {
  const requestedFocusNonce = props.model.composerIntent?.focusNonce ?? null;
  const [activeFocusNonce, setActiveFocusNonce] = useScopedAtom(activeComposerFocusNonceAtom);
  const threadHandle = useScopeHandle(ThreadScope);
  useLayoutEffect(() => {
    if (requestedFocusNonce === null || requestedFocusNonce === activeFocusNonce) return;
    setActiveFocusNonce(requestedFocusNonce);
  }, [activeFocusNonce, requestedFocusNonce, setActiveFocusNonce]);
  const focusComposerNonce = requestedFocusNonce ?? activeFocusNonce;
  const descriptor = resolveComposerScopeIdentity({
    kind: props.model.isNewThreadTab ? "new-conversation" : "task",
    stableIdentity: props.model.composerScopeIdentity?.trim() || threadHandle.path,
    focusComposerNonce,
  });

  return (
    <ScopeProvider scope={ComposerScope} descriptor={descriptor}>
      <ScopedLocalConversationComposerShell {...props} />
    </ScopeProvider>
  );
}

function ScopedLocalConversationComposerShell({
  model,
  actions,
  contextRailLeadingContent,
  onReleasePromptFocus,
  captureUnmountedPromptFocus,
}: LocalConversationComposerShellProps) {
  const intelligenceController = useComposerIntelligenceController(model, actions);

  const replacementOwner = resolveComposerReplacementOwner({
    threadId: model.threadId,
    isResponseInProgress: model.isThreadRunning,
    hasRequestCards: model.composerShell.showRequestCards,
  });
  const selectorAvailable = model.availableModels.some((candidate) => !candidate.hidden);
  const selectorOwnedBySurface =
    replacementOwner === "normal" ||
    (replacementOwner === "requestStack" &&
      model.composerShell.activeRequest?.request.type === "implementPlan");
  const selectorSurfaceId = `composer-model-picker:${model.composerScopeIdentity?.trim() || model.threadId || "new-thread"}`;
  const selectorPresentationId =
    model.composerScopeIdentity?.trim() || model.threadId || selectorSurfaceId;
  const contextualSelectorTarget = useMemo(
    () => ({
      surfaceId: selectorSurfaceId,
      presentationId: selectorPresentationId,
      canExecute: (commandId: import("../../../../../shared/command-keybindings").CommandId) =>
        commandId === "openModelPicker" && selectorAvailable && selectorOwnedBySurface,
      execute: (commandId: import("../../../../../shared/command-keybindings").CommandId) => {
        if (commandId !== "openModelPicker" || !selectorAvailable || !selectorOwnedBySurface) {
          return false;
        }
        intelligenceController.open();
        return true;
      },
    }),
    [
      intelligenceController,
      selectorAvailable,
      selectorOwnedBySurface,
      selectorPresentationId,
      selectorSurfaceId,
    ],
  );
  useContextualKeyboardActionTarget(contextualSelectorTarget);
  const queuePortalHost = usePortalHost({
    attribute: LOCAL_CONVERSATION_FIXED_ABOVE_COMPOSER_QUEUE_PORTAL_ATTRIBUTE,
    fallbackId: LOCAL_CONVERSATION_FIXED_ABOVE_COMPOSER_QUEUE_PORTAL_ID,
    conversationId: model.threadId,
  });
  const mountQueuePanel =
    model.composerShell.queuedFollowUpRows.length > 0 ||
    Boolean(model.composerShell.queuedFollowUpPause);
  const showQueuePanel =
    model.composerShell.queuedFollowUpRows.some((row) => !row.preloading) ||
    Boolean(model.composerShell.queuedFollowUpPause);
  const threadGoal = selectConversationGoal(model.conversation);
  const showThreadGoalStatusRow = isConversationGoalOpen(threadGoal);
  const showAuxiliaryLaneStack = showQueuePanel || showThreadGoalStatusRow;
  const auxiliaryLaneStack =
    mountQueuePanel || showThreadGoalStatusRow ? (
      // Keep fill and blur on the framed layer: a filtered child can mask its
      // curved stroke when the rail clips its contents.
      <div
        data-composer-auxiliary-rail={showAuxiliaryLaneStack ? "true" : undefined}
        className={cn(
          !showAuxiliaryLaneStack && "hidden!",
          "relative order-2 flex min-w-0 flex-col divide-y divide-token-border/80 overflow-clip rounded-t-2xl border-x border-t border-token-border/80 bg-token-input-background/70 backdrop-blur-sm supports-[corner-shape:superellipse(1.5)]:[corner-shape:var(--codex-corner-shape)]",
        )}
      >
        {mountQueuePanel ? <QueuePanel model={model} actions={actions} /> : null}
        {showThreadGoalStatusRow ? (
          <ThreadGoalStatusRow goal={threadGoal} actions={actions} />
        ) : null}
      </div>
    ) : null;
  const showStatusStrip = shouldShowThreadComposerStatusStrip(model);

  return (
    <div
      data-local-conversation-composer-shell="true"
      className="group/async-questions relative flex w-full flex-col gap-2 pb-0"
      onFocusCapture={() => markContextualKeyboardActionTargetActive(selectorSurfaceId)}
      onPointerDownCapture={() => markContextualKeyboardActionTargetActive(selectorSurfaceId)}
    >
      <ThreadGoalResumeConfirmationDialog model={model} actions={actions} />
      {queuePortalHost && auxiliaryLaneStack
        ? createPortal(auxiliaryLaneStack, queuePortalHost)
        : null}
      {!showStatusStrip && contextRailLeadingContent ? (
        <ComposerContextRailSlot visible>
          <ComposerContextRail>
            {contextRailLeadingContent}
            <span aria-hidden="true" className="order-2 min-w-0 flex-1" />
          </ComposerContextRail>
        </ComposerContextRailSlot>
      ) : null}
      {replacementOwner !== "normal" ? (
        <ComposerContextRailSlot visible={showStatusStrip}>
          <ThreadComposerStatusStrip
            model={model}
            actions={actions}
            contextRailLeadingContent={contextRailLeadingContent}
          />
        </ComposerContextRailSlot>
      ) : null}
      {replacementOwner === "normal" && model.threadId ? (
        <AsyncQuestionComposer threadId={model.threadId} model={model} />
      ) : null}
      {replacementOwner === "requestStack" ? (
        <RequestCardStack
          model={model}
          actions={actions}
          intelligenceController={intelligenceController}
        />
      ) : null}
      <ThreadComposer
        editorReplaced={replacementOwner === "requestStack"}
        onReleasePromptFocus={onReleasePromptFocus}
        captureUnmountedPromptFocus={captureUnmountedPromptFocus}
        backgroundAgentRows={model.composerShell.backgroundAgentRows}
        model={model}
        actions={actions}
        contextRailLeadingContent={contextRailLeadingContent}
        intelligenceController={intelligenceController}
      />
    </div>
  );
}
