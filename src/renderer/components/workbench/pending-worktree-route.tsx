import { composerDraftIntents } from "@/lib/composer-draft-intents";
import { DEFAULT_CODEX_HOST_ID } from "../../../shared/codex-host";
import { FormattedMessage, getIntl, useIntl } from "@/lib/i18n";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import {
  type ComponentPropsWithoutRef,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  ActivitySpinnerIcon,
  CloseIcon,
  PendingWorktreeLocalIcon,
  RetryIcon,
} from "@/components/shared/icons";
import { NodexButton } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import {
  EnsureLocalConversationThreadScrollController,
  LocalConversationThreadScrollLayout,
} from "@/features/local-conversation/view/local-conversation-thread-scroll-controller";
import {
  CopyMessageActionButton,
  ThreadMessageActionRow,
} from "@/features/local-conversation/view/shared/thread-message-actions";
import { MessageText } from "@/components/message/message-document";
import { THREAD_VISUAL_TOKENS } from "@/features/local-conversation/view/blocks/local-conversation-visual-tokens";
import {
  pendingWorktreeRouteTransport,
  type PendingWorktreeRouteTransport,
} from "@/lib/pending-worktree-runtime";
import { cn } from "@/lib/utils";
import { useWorkbenchWindowOwner } from "@/lib/use-workbench-window-state";
import {
  sessionFirstSubmissionOwner,
  type SessionFirstSubmission,
} from "@/features/conversation-launch/session-first-submission-owner";
import { useSessionFirstSubmission } from "@/features/conversation-launch/use-session-first-submission";
import type {
  CodexPendingWorktreeEntry,
  CodexPendingWorktreeThreadResolution,
} from "../../../shared/codex-pending-worktree";

import { PendingWorktreeProgress } from "./pending-worktree-progress";
import { resolvePendingWorktreeRouteActions } from "./pending-worktree-route-model";
import { resolveCreatedThreadTarget } from "../../lib/codex-created-thread-runtime";
import type {
  CodexCreatedThreadResolveInput,
  CodexCreatedThreadResolution,
} from "../../../shared/codex-child-thread-summary";

export type { PendingWorktreeRouteTransport } from "@/lib/pending-worktree-runtime";

type PendingWorktreeRouteAction = "auto-fix" | "cancel" | "continue" | "retry" | "work-locally";

interface PendingWorktreeRouteSnapshot {
  status: "loading" | "ready" | "missing" | "error";
  entry: CodexPendingWorktreeEntry | null;
  resolution: CodexPendingWorktreeThreadResolution | null;
  errorMessage: string | null;
}

const INITIAL_SNAPSHOT: PendingWorktreeRouteSnapshot = {
  status: "loading",
  entry: null,
  resolution: null,
  errorMessage: null,
};

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : getIntl().formatMessage({
        id: "workbench.pendingWorktreeRoute.loadFailedDetail",
        defaultMessage: "Worktree setup could not be loaded.",
      });
}

function findPendingWorktreeEntry(
  entries: readonly CodexPendingWorktreeEntry[],
  clientThreadId: string,
  pendingWorktreeId?: string,
): CodexPendingWorktreeEntry | null {
  return (
    entries.find(
      (entry) =>
        entry.launchMode !== "create-stable-worktree" &&
        entry.clientThreadId === clientThreadId &&
        (pendingWorktreeId === undefined || entry.id === pendingWorktreeId),
    ) ?? null
  );
}

function verifiedPendingResolution(
  resolution: CodexPendingWorktreeThreadResolution | null,
  target: CodexCreatedThreadResolution | null | undefined,
): CodexPendingWorktreeThreadResolution | null {
  if (target === undefined) return resolution;
  if (!resolution || !target) return null;
  if (resolution.state === "succeeded")
    return target.ready && target.threadId === resolution.threadId ? resolution : null;
  return target.pendingWorktreeId === resolution.pendingWorktreeId ? resolution : null;
}

export interface PendingWorktreeRouteViewProps {
  entry: CodexPendingWorktreeEntry;
  firstSubmission?: SessionFirstSubmission | null;
  resolution: CodexPendingWorktreeThreadResolution | null;
  busyAction?: PendingWorktreeRouteAction | null;
  actionError?: string | null;
  onCancel: () => void;
  onContinue: () => void;
  onAutoFix: () => void;
  onEditEnvironment: () => void;
  onRetry: () => void;
  onWorkLocally: () => void;
}

function PendingWorktreeActionButton({
  children,
  disabled = false,
  loading = false,
  tone = "ghost",
  className,
  ...props
}: ComponentPropsWithoutRef<"button"> & {
  loading?: boolean;
  tone?: "ghost" | "primary" | "secondary";
}) {
  return (
    <button
      type="button"
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      className={cn(
        "no-drag flex h-6 cursor-interaction items-center gap-1 rounded-full border border-transparent px-2 py-0.5 text-sm leading-[18px] whitespace-nowrap select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-token-focus-border disabled:cursor-not-allowed disabled:opacity-40",
        tone === "secondary" &&
          "bg-token-foreground/5 text-token-foreground enabled:hover:bg-token-foreground/10",
        tone === "ghost" && "text-token-text-tertiary enabled:hover:bg-token-list-hover-background",
        tone === "primary" &&
          "bg-token-foreground text-token-dropdown-background enabled:hover:bg-token-foreground/80",
        className,
      )}
      {...props}
    >
      {loading ? <ActivitySpinnerIcon aria-hidden="true" className="icon-xs" /> : null}
      {children}
    </button>
  );
}

export function PendingWorktreeRouteView({
  entry,
  firstSubmission = null,
  resolution,
  busyAction = null,
  actionError = null,
  onCancel,
  onContinue,
  onAutoFix,
  onEditEnvironment,
  onRetry,
  onWorkLocally,
}: PendingWorktreeRouteViewProps) {
  const availableActions = resolvePendingWorktreeRouteActions(entry, resolution);
  const actionButtons =
    availableActions.canCancel ||
    availableActions.canAutoFix ||
    availableActions.canContinue ||
    availableActions.canEditEnvironment ||
    availableActions.canRetry ||
    availableActions.canWorkLocally ? (
      <>
        {availableActions.canWorkLocally ? (
          <PendingWorktreeActionButton
            tone="ghost"
            loading={busyAction === "work-locally" || busyAction === "cancel"}
            onClick={onWorkLocally}
          >
            <PendingWorktreeLocalIcon />
            <FormattedMessage
              id="workbench.pendingWorktreeRoute.workLocally"
              defaultMessage={"Work locally"}
            />
          </PendingWorktreeActionButton>
        ) : null}
        {availableActions.canCancel ? (
          <PendingWorktreeActionButton
            tone="ghost"
            loading={busyAction === "work-locally" || busyAction === "cancel"}
            onClick={onCancel}
          >
            <CloseIcon />
            <FormattedMessage
              id="workbench.pendingWorktreeRoute.cancel"
              defaultMessage={"Cancel"}
            />
          </PendingWorktreeActionButton>
        ) : null}
        {availableActions.canEditEnvironment ? (
          <PendingWorktreeActionButton tone="secondary" onClick={onEditEnvironment}>
            <FormattedMessage
              id="workbench.pendingWorktreeRoute.editEnvironment"
              defaultMessage={"Edit environment"}
            />
          </PendingWorktreeActionButton>
        ) : null}
        {availableActions.canAutoFix ? (
          <PendingWorktreeActionButton
            tone="secondary"
            loading={busyAction === "auto-fix"}
            onClick={onAutoFix}
          >
            <FormattedMessage
              id="workbench.pendingWorktreeRoute.autoFix"
              defaultMessage={"Auto-fix"}
            />
          </PendingWorktreeActionButton>
        ) : null}
        {availableActions.canRetry ? (
          <PendingWorktreeActionButton tone="ghost" onClick={onRetry}>
            <RetryIcon />
            <FormattedMessage id="workbench.pendingWorktreeRoute.retry" defaultMessage={"Retry"} />
          </PendingWorktreeActionButton>
        ) : null}
        {availableActions.canContinue ? (
          <PendingWorktreeActionButton tone="primary" onClick={onContinue}>
            <FormattedMessage
              id="workbench.pendingWorktreeRoute.continueAnyway"
              defaultMessage={"Continue anyway"}
            />
          </PendingWorktreeActionButton>
        ) : null}
      </>
    ) : null;

  return (
    <div
      data-testid="pending-worktree-route-shell"
      data-pending-worktree-phase={entry.phase}
      className="h-full min-h-0 bg-token-main-surface-primary"
    >
      <EnsureLocalConversationThreadScrollController>
        <LocalConversationThreadScrollLayout>
          <div className="flex flex-col gap-4">
            <div className="group flex flex-col items-end gap-2">
              <div
                data-client-user-message-id={
                  firstSubmission?.clientUserMessageId ??
                  (entry.launchMode === "start-conversation"
                    ? entry.firstSubmission.clientUserMessageId
                    : undefined)
                }
                data-user-message-bubble="true"
                className={THREAD_VISUAL_TOKENS.userBubble}
              >
                <MessageText text={entry.prompt} />
              </div>
              <ThreadMessageActionRow align="end" className="opacity-100">
                <CopyMessageActionButton text={entry.prompt} />
              </ThreadMessageActionRow>
            </div>
            <PendingWorktreeProgress
              entry={entry}
              resolution={resolution}
              actions={actionButtons}
              actionError={actionError}
            />
          </div>
        </LocalConversationThreadScrollLayout>
      </EnsureLocalConversationThreadScrollController>
    </div>
  );
}

function PendingWorktreeFirstSubmissionSurface({
  submission,
}: {
  readonly submission: SessionFirstSubmission;
}) {
  return (
    <div className="h-full min-h-0 bg-token-main-surface-primary">
      <EnsureLocalConversationThreadScrollController>
        <LocalConversationThreadScrollLayout>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col items-end gap-2">
              <div
                data-client-user-message-id={submission.clientUserMessageId}
                data-user-message-bubble="true"
                className={THREAD_VISUAL_TOKENS.userBubble}
              >
                <MessageText text={submission.prompt} />
              </div>
            </div>
            <div className="flex items-center gap-2 text-sm text-tertiary" role="status">
              <ActivitySpinnerIcon className="icon-sm" />
              <FormattedMessage
                id="workbench.pendingWorktreeRoute.preparing"
                defaultMessage={"Preparing worktree…"}
              />
            </div>
          </div>
        </LocalConversationThreadScrollLayout>
      </EnsureLocalConversationThreadScrollController>
    </div>
  );
}

function PendingWorktreeRouteStatusSurface({
  error,
  onClose,
  onRetry,
}: {
  error: string | null;
  onClose: () => void;
  onRetry?: () => void;
}) {
  const intl = useIntl();
  const loading = error === null && onRetry === undefined;
  const missing = error === null && onRetry !== undefined;
  return (
    <div
      data-testid="pending-worktree-route-shell"
      className="flex h-full min-h-0 items-center justify-center bg-token-main-surface-primary px-6"
    >
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        {loading ? <ActivitySpinnerIcon className="icon-sm text-tertiary" /> : null}
        <div className="text-sm font-medium text-token-foreground">
          {loading
            ? intl.formatMessage({
                id: "workbench.pendingWorktreeRoute.loading",
                defaultMessage: "Loading worktree setup…",
              })
            : missing
              ? intl.formatMessage({
                  id: "workbench.pendingWorktreeRoute.unavailable",
                  defaultMessage: "Worktree setup is no longer available",
                })
              : intl.formatMessage({
                  id: "workbench.pendingWorktreeRoute.loadFailed",
                  defaultMessage: "Worktree setup could not be loaded",
                })}
        </div>
        {error ? (
          <div role="alert" className="text-sm text-danger">
            {error}
          </div>
        ) : null}
        {!loading ? (
          <div className="flex gap-2">
            <NodexButton variant="secondary" size="sm" onClick={onClose}>
              <FormattedMessage id="workbench.pendingWorktreeRoute.back" defaultMessage={"Back"} />
            </NodexButton>
            {error && onRetry ? (
              <NodexButton variant="primary" size="sm" onClick={onRetry}>
                <FormattedMessage
                  id="workbench.pendingWorktreeRoute.retry"
                  defaultMessage={"Retry"}
                />
              </NodexButton>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

interface PendingWorktreeNavigationContext {
  readonly isSourceCurrent: () => boolean;
}

export interface PendingWorktreeRouteProps {
  clientThreadId: string;
  expectedHostId?: string;
  readTarget?: (
    input: CodexCreatedThreadResolveInput,
  ) => Promise<CodexCreatedThreadResolution | null>;

  externalHeader?: boolean;
  transport?: PendingWorktreeRouteTransport;
  onClose: () => void;
  onOpenThread: (
    threadId: string,
    context: PendingWorktreeNavigationContext,
  ) => Promise<boolean | void>;
  onOpenPendingWorktree?: (clientThreadId: string) => void;
  onCancelToSource?: (
    entry: CodexPendingWorktreeEntry,
    context: PendingWorktreeNavigationContext,
  ) => void | Promise<void>;
  onEditEnvironment?: (entry: CodexPendingWorktreeEntry) => void;
}

export function PendingWorktreeRoute({
  clientThreadId,
  expectedHostId,
  readTarget = resolveCreatedThreadTarget,

  transport = pendingWorktreeRouteTransport,
  onClose,
  onOpenThread,
  onOpenPendingWorktree,
  onCancelToSource,
  onEditEnvironment,
}: PendingWorktreeRouteProps) {
  const { holdPlace } = useWorkbenchWindowOwner();
  const [snapshot, setSnapshot] = useState<PendingWorktreeRouteSnapshot>(INITIAL_SNAPSHOT);
  const [busyAction, setBusyAction] = useState<PendingWorktreeRouteAction | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [workLocallyHidden, setWorkLocallyHidden] = useState(false);
  const firstSubmission = useSessionFirstSubmission({
    projectId: null,
    sessionId: null,
    threadId: null,
    clientThreadId,
  });
  const loadSequenceRef = useRef(0);
  const openingThreadIdRef = useRef<string | null>(null);

  const load = useCallback(
    (entriesOverride?: readonly CodexPendingWorktreeEntry[]) => {
      const sequence = loadSequenceRef.current + 1;
      loadSequenceRef.current = sequence;
      const request = async () =>
        Promise.all([
          entriesOverride ?? transport.list(),
          transport.resolveThread(clientThreadId),
          expectedHostId === undefined
            ? Promise.resolve(undefined)
            : readTarget({ clientThreadId, expectedHostId }),
        ]);
      return request()
        .then(([entries, resolution, target]) => {
          if (loadSequenceRef.current !== sequence) return;
          const admitted =
            target === undefined ||
            (target?.hostId === expectedHostId && target?.clientThreadId === clientThreadId);
          const entry =
            admitted && (target === undefined || target?.pendingWorktreeId !== undefined)
              ? findPendingWorktreeEntry(entries, clientThreadId, target?.pendingWorktreeId)
              : null;
          const matchingResolution = admitted
            ? verifiedPendingResolution(resolution, target)
            : null;
          setSnapshot({
            status: entry || matchingResolution ? "ready" : "missing",
            entry,
            resolution: matchingResolution,
            errorMessage: null,
          });
        })
        .catch((error) => {
          if (loadSequenceRef.current !== sequence) return;
          setSnapshot({
            status: "error",
            entry: null,
            resolution: null,
            errorMessage: errorMessage(error),
          });
        });
    },
    [clientThreadId, expectedHostId, readTarget, transport],
  );

  const [loadInput, setLoadInput] = useState({
    clientThreadId,
    expectedHostId,
    readTarget,
    transport,
  });
  if (
    loadInput.clientThreadId !== clientThreadId ||
    loadInput.expectedHostId !== expectedHostId ||
    loadInput.readTarget !== readTarget ||
    loadInput.transport !== transport
  ) {
    setLoadInput({ clientThreadId, expectedHostId, readTarget, transport });
    setSnapshot(INITIAL_SNAPSHOT);
    setActionError(null);
    setBusyAction(null);
    setWorkLocallyHidden(false);
  }
  useEffect(() => {
    openingThreadIdRef.current = null;
    void load();
    return transport.subscribe((entries) => {
      void load(entries);
    });
  }, [load, transport]);

  const clearAttentionOnRouteEntry = useEffectEvent(() => {
    const entry = snapshot.entry;
    if (!entry) return;
    void transport.clearAttention(entry.hostId, entry.id).catch(() => undefined);
  });

  const pendingWorktreeId = snapshot.entry?.id ?? null;
  useEffect(() => {
    if (pendingWorktreeId === null) return;
    clearAttentionOnRouteEntry();
  }, [pendingWorktreeId]);

  useEffect(() => {
    const sessionId =
      (snapshot.entry?.launchMode === "start-conversation"
        ? snapshot.entry.projectSessionId
        : null) ?? firstSubmission?.targetSessionId;
    if (sessionId) {
      composerDraftIntents.moveFocusTransfer(
        { kind: "session", sessionId },
        { kind: "pending-worktree", clientThreadId },
      );
    }
    if (!snapshot.entry || !firstSubmission) return;
    sessionFirstSubmissionOwner.complete(firstSubmission.launchId);
  }, [clientThreadId, firstSubmission, snapshot.entry]);

  const openResolvedThread = useCallback(
    (threadId: string, isSourceCurrent = holdPlace()) => {
      if (openingThreadIdRef.current === threadId) return;
      const entry = snapshot.entry;
      composerDraftIntents.resolvePendingWorktree(
        clientThreadId,
        expectedHostId ??
          (entry?.launchMode === "start-conversation" ? entry.threadStartHostId : null) ??
          entry?.hostId ??
          DEFAULT_CODEX_HOST_ID,
        threadId,
      );

      if (!isSourceCurrent()) return;
      openingThreadIdRef.current = threadId;
      void onOpenThread(threadId, { isSourceCurrent })
        .then((opened) => {
          if (!isSourceCurrent()) return;
          if (opened === false) {
            throw new Error(
              getIntl().formatMessage({
                id: "workbench.pendingWorktreeRoute.openCreatedTaskFailed",
                defaultMessage: "The created task could not be opened.",
              }),
            );
          }
          onClose();
        })
        .catch((error) => {
          openingThreadIdRef.current = null;
          setActionError(errorMessage(error));
        });
    },
    [clientThreadId, expectedHostId, holdPlace, onClose, onOpenThread, snapshot.entry],
  );

  useEffect(() => {
    if (snapshot.resolution?.state !== "succeeded") return;
    openResolvedThread(snapshot.resolution.threadId);
  }, [openResolvedThread, snapshot.resolution]);

  const runAction = async (action: PendingWorktreeRouteAction) => {
    const entry = snapshot.entry;
    const pendingWorktreeId = entry?.id;
    const hostId = entry?.hostId;
    if (!entry || !pendingWorktreeId || !hostId || busyAction !== null) return;
    const isSourceCurrent = holdPlace();
    setActionError(null);
    if (action === "work-locally") setWorkLocallyHidden(true);
    setBusyAction(action);
    return runWithCleanup(
      async () => {
        if (action === "cancel") {
          await transport.cancel(hostId, pendingWorktreeId);
          await transport.discardForkSidePanelTransfer(pendingWorktreeId);
          const chat = { kind: "pending-worktree", clientThreadId } as const;
          const intent = composerDraftIntents.read(chat);
          if (intent) composerDraftIntents.acknowledge(chat, intent);
          await onCancelToSource?.(entry, { isSourceCurrent });
          if (isSourceCurrent()) onClose();
          return;
        }
        if (action === "work-locally") {
          const result = await transport.workLocally(hostId, pendingWorktreeId);
          openResolvedThread(result.threadId, isSourceCurrent);
          return;
        }
        if (action === "auto-fix") {
          const result = await transport.autoFix(hostId, pendingWorktreeId);
          if (!result.clientThreadId) {
            throw new Error(
              getIntl().formatMessage({
                id: "workbench.pendingWorktreeRoute.missingRepairThread",
                defaultMessage: "The worktree repair task has no client thread id.",
              }),
            );
          }
          if (isSourceCurrent()) onOpenPendingWorktree?.(result.clientThreadId);
          return;
        }
        if (action === "continue") {
          await transport.continue(hostId, pendingWorktreeId);
        } else {
          await transport.retry(hostId, pendingWorktreeId);
        }
        await load();
      },
      {
        onError: (error) => {
          if (action === "work-locally") setWorkLocallyHidden(false);
          const message = errorMessage(error);
          if (action === "auto-fix") {
            toast.danger(
              getIntl().formatMessage({
                id: "workbench.pendingWorktreeRoute.errorStartingTask",
                defaultMessage: "Error starting task",
              }),
              { description: message },
            );
          }
          setActionError(message);
        },
        cleanup: () => {
          setBusyAction(null);
        },
      },
    );
  };

  if (workLocallyHidden && actionError === null) return null;
  if (snapshot.status === "loading") {
    if (firstSubmission) {
      return <PendingWorktreeFirstSubmissionSurface submission={firstSubmission} />;
    }
    return <PendingWorktreeRouteStatusSurface error={null} onClose={onClose} />;
  }
  if (snapshot.status === "error") {
    return (
      <PendingWorktreeRouteStatusSurface
        error={snapshot.errorMessage}
        onClose={onClose}
        onRetry={() => {
          setSnapshot(INITIAL_SNAPSHOT);
          void load();
        }}
      />
    );
  }
  if (!snapshot.entry) {
    if (snapshot.resolution?.state === "succeeded") {
      const resolvedThreadId = snapshot.resolution.threadId;
      if (actionError) {
        return (
          <PendingWorktreeRouteStatusSurface
            error={actionError}
            onClose={onClose}
            onRetry={() => {
              setActionError(null);
              openingThreadIdRef.current = null;
              openResolvedThread(resolvedThreadId);
            }}
          />
        );
      }
      return <PendingWorktreeRouteStatusSurface error={null} onClose={onClose} />;
    }
    if (actionError) {
      return <PendingWorktreeRouteStatusSurface error={actionError} onClose={onClose} />;
    }
    if (snapshot.resolution?.state === "waiting" || snapshot.resolution?.state === "starting") {
      if (firstSubmission) {
        return <PendingWorktreeFirstSubmissionSurface submission={firstSubmission} />;
      }
      return <PendingWorktreeRouteStatusSurface error={null} onClose={onClose} />;
    }
    if (snapshot.resolution?.state === "failed") {
      return (
        <PendingWorktreeRouteStatusSurface
          error={
            snapshot.resolution.errorMessage ??
            getIntl().formatMessage({
              id: "workbench.pendingWorktreeRoute.startLocalTaskFailed",
              defaultMessage: "The local task could not be started.",
            })
          }
          onClose={onClose}
        />
      );
    }
    return (
      <PendingWorktreeRouteStatusSurface
        error={null}
        onClose={onClose}
        onRetry={() => {
          setSnapshot(INITIAL_SNAPSHOT);
          void load();
        }}
      />
    );
  }

  return (
    <PendingWorktreeRouteView
      entry={snapshot.entry}
      firstSubmission={firstSubmission}
      resolution={snapshot.resolution}
      busyAction={busyAction}
      actionError={actionError}
      onCancel={() => void runAction("cancel")}
      onContinue={() => void runAction("continue")}
      onAutoFix={() => void runAction("auto-fix")}
      onEditEnvironment={() => {
        if (snapshot.entry) onEditEnvironment?.(snapshot.entry);
      }}
      onRetry={() => void runAction("retry")}
      onWorkLocally={() => void runAction("work-locally")}
    />
  );
}
