import { getIntl, useIntl } from "@/lib/i18n";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  isSettleableTurnReason,
  type InboxChat,
  type InboxConfirmationDraft,
  type InboxDispatchAction,
  type InboxEntryKind,
  type InboxExecutionSelection,
  type InboxPageBasis,
  type InboxProposal,
  type InboxPreparedConfirmation,
  type InboxScope,
  type InboxSendInput,
  type InboxSendResult,
  type InboxItem,
  type InboxTidyResult,
  type InboxTurnDecision,
} from "../../../shared/inbox";
import type { Project } from "../../../shared/types";
import { createBoundedOperationId } from "../../../shared/operation-identity";
import { createUuidV7 } from "../../../shared/uuid-v7";
import { toast } from "@/components/ui/toast";
import {
  confirmInboxDispatch,
  decideInboxTurn,
  deleteInboxMessages,
  dispatchInboxEntries,
  editInboxMessage,
  keepInboxEntries,
  prepareInboxConfirmation,
  requestInboxSuggestion,
  requestInboxTidy,
  retryInboxDispatch,
  setInboxEntryImportant,
  setInboxEntryKind,
  markInboxMessagesDone,
  returnInboxMessages,
  setInboxSnooze,
  wakeInboxEntries,
  stopInboxSuggestion,
  undoInboxDecision,
} from "@/lib/inbox-runtime";
import { CoreApiError } from "@/lib/core-api-error";
import { workspaceSessionCommands } from "@/lib/workspace-catalog-commands";
import { readableIpcError } from "@/lib/ipc-error-message";
import { RendererCommandRejectedError } from "@/lib/renderer-command";
import { inboxReceiptNeedsReview, type InboxDecision } from "./inbox-presentation";
import { projectKnownOutsideGit } from "./inbox-chat-location";
import { describeInboxSnoozeConfirmation } from "./inbox-snooze";
import { invalidateInbox } from "./use-inbox";
import { useInboxCaptureState } from "./use-inbox-capture";
import { useSendInboxMessage } from "./use-send-inbox-message";
import type { InboxConfirmableMove } from "./inbox-tidy";
import {
  acceptReviewWithUndo,
  scheduleAccept,
  ACCEPT_UNDO_WINDOW_MS,
} from "@/lib/page-accept-undo";

export { useSendInboxMessage };

export interface InboxActions {
  readonly send: (intent: InboxSendInput) => Promise<InboxSendResult>;
  readonly pendingDecisions: readonly {
    readonly key: string;
    readonly prepared: InboxPreparedConfirmation;
  }[];
  readonly retryDecision: (key: string) => Promise<boolean>;
  readonly forgetDecision: (key: string) => Promise<boolean>;
  readonly edit: (
    pageId: string,
    originalBody: string,
    body: string,
    basis: InboxPageBasis,
  ) => Promise<boolean>;
  /** `chat` is the chat an edited action sends to, when the editor knows it. */
  readonly confirm: (
    proposal: InboxProposal,
    edited?: InboxDispatchAction,
    chat?: InboxChat | null,
    droppedSkillNames?: readonly string[],
  ) => Promise<boolean>;
  readonly dispatch: (
    pageIds: readonly string[],
    action: InboxDispatchAction,
    basis: readonly InboxPageBasis[],
    chat?: InboxChat | null,
  ) => Promise<boolean>;
  /** Holds messages as work: their Pages move to Todo. */
  readonly keep: (pageIds: readonly string[]) => Promise<boolean>;
  /** Holds messages as notes: their Pages move under the Inbox's Notes page, off the Board. */
  readonly saveToNotes: (
    pageIds: readonly string[],
    basis: readonly InboxPageBasis[],
  ) => Promise<boolean>;
  /**
   * Sets messages aside until `snoozedUntil`. `reschedule` changes
   * when messages already set aside come back, which is not a new decision to undo.
   */
  readonly snooze: (
    pageIds: readonly string[],
    snoozedUntil: string,
    reschedule?: boolean,
  ) => Promise<boolean>;
  readonly wake: (pageIds: readonly string[]) => Promise<boolean>;
  readonly delete: (pageIds: readonly string[]) => Promise<boolean>;
  readonly setState: (pageIds: readonly string[], action: "done" | "open") => Promise<boolean>;
  readonly setKind: (pageId: string, kind: InboxEntryKind | null) => Promise<boolean>;
  readonly setImportant: (pageId: string, important: boolean) => Promise<boolean>;
  readonly requestSuggestion: (
    pageIds: readonly string[],
    basis: readonly InboxPageBasis[],
    refine?: { readonly proposal: InboxProposal; readonly correction: string },
  ) => Promise<boolean>;
  readonly stopSuggestion: (pageId: string) => Promise<boolean>;
  readonly retryDispatch: (proposalId: string) => Promise<boolean>;
  /**
   * Asks Nodex to go through this Inbox, or the given rows, following the reader's instruction.
   * Resolves with the rows it advises, or null when it could not be asked.
   */
  readonly requestTidy: (
    instruction: string | null,
    pageIds: readonly string[] | null,
  ) => Promise<InboxTidyResult | null>;
  /**
   * Takes a Turn's move at the episode the row shows. `adviceId` names the advice it confirms.
   * An accept waits out its Undo window first.
   */
  readonly decideTurn: (
    item: InboxItem,
    decision: InboxTurnDecision,
    adviceId?: string | null,
  ) => Promise<boolean>;
  /**
   * Settles the Active chat of each reply or failed Turn at the episode its row shows, so the
   * rows leave until their chats ask again. One Undo reopens the chats.
   */
  readonly settleTurns: (items: readonly InboxItem[]) => Promise<boolean>;
  /**
   * Carries out every move as the reader reviewed it, then confirms them together with one Undo
   * for what can be taken back. `actionOf` supplies a suggestion as its row edited it.
   */
  readonly confirmMoves: (
    moves: readonly InboxConfirmableMove[],
    editOf?: (proposal: InboxProposal) => InboxRowConfirmation | null,
  ) => Promise<{ readonly failed: readonly InboxConfirmableMove[] }>;
}

/** A suggestion as its row has it: what the reader changed before confirming it with others. */
export interface InboxRowConfirmation {
  readonly action: InboxDispatchAction | null;
  readonly droppedSkillNames: readonly string[];
}

/** What one decision left to undo, read by a batch that confirms it with the others. */
interface DecisionReceipt {
  readonly undoToken: string | null;
}

const clearedLabel = (outcome: "kept" | "done", count: number): string => {
  if (outcome === "kept")
    return count > 1
      ? getIntl().formatMessage(
          {
            id: "inbox.useInboxActions.addedValueMessagesToTodo",
            defaultMessage: "Added {value1} messages to Todo",
          },
          { value1: count },
        )
      : getIntl().formatMessage({
          id: "inbox.useInboxActions.addedToTodo",
          defaultMessage: "Added to Todo",
        });
  return count > 1
    ? getIntl().formatMessage(
        {
          id: "inbox.useInboxActions.markedValueMessagesDone",
          defaultMessage: "Marked {value1} messages done",
        },
        { value1: count },
      )
    : getIntl().formatMessage({
        id: "inbox.useInboxActions.markedDone",
        defaultMessage: "Marked done",
      });
};

export interface InboxActionListeners {
  /** Hears each decision once Core has accepted it. */
  readonly onDecided?: (pageIds: readonly string[], decision: InboxDecision) => void;
  /** Opens where a saved note landed: its section, or the Notes Page of its own Inbox. */
  readonly onOpenNotes?: (destinationPageId: string) => void;
  /** Opens a chat a decision sent something to. */
  readonly onOpenChat?: (sessionId: string) => void;
}

/** Decisions keep their prepared identity across transport failure and renderer restart. */
export function useInboxActions(
  projects: readonly Project[],
  scope: InboxScope,
  windowSessionId: string,
  storeEpoch: string | null,
  visibleItems: readonly InboxItem[],
  { onDecided = () => {}, onOpenNotes, onOpenChat }: InboxActionListeners = {},
): InboxActions {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const send = useSendInboxMessage();
  const local = useInboxCaptureState(windowSessionId, scope);
  const deciding = useRef(
    new Map<
      string,
      { readonly draft: InboxConfirmationDraft; readonly promise: Promise<DecisionReceipt> }
    >(),
  );
  const [activeDecisions, setActiveDecisions] = useState<readonly string[]>([]);
  const decisions = local.state.value.decisions;
  const write = local.write;
  useLayoutEffect(() => {
    const observed = new Set(
      visibleItems.flatMap((item) =>
        item.proposal && item.proposal.state !== "open" ? [item.proposal.proposalId] : [],
      ),
    );
    if (
      !Object.values(decisions).some(
        (decision) => decision.storeEpoch === storeEpoch && observed.has(decision.proposalId),
      )
    )
      return;
    void write((state) => ({
      ...state,
      decisions: Object.fromEntries(
        Object.entries(state.decisions).filter(
          ([, decision]) =>
            decision.storeEpoch !== storeEpoch || !observed.has(decision.proposalId),
        ),
      ),
    })).catch(() => undefined);
  }, [decisions, visibleItems, storeEpoch, write]);
  const run = async (fallback: string, task: () => Promise<unknown>): Promise<boolean> => {
    return runWithCleanup(
      async () => {
        await task();
        return true;
      },
      {
        onError: (error) => {
          toast.danger(readableIpcError(error, fallback));
          return false;
        },
        cleanup: () => {
          void invalidateInbox(queryClient);
        },
      },
    );
  };

  const announceCleared = (
    outcome: "kept" | "done",
    pageIds: readonly string[],
    undoToken: string | null,
  ) =>
    toast.success(
      clearedLabel(outcome, pageIds.length),
      undoToken
        ? {
            action: {
              label: intl.formatMessage({
                id: "inbox.useInboxActions.undo",
                defaultMessage: "Undo",
              }),
              onClick: () => {
                void run(
                  intl.formatMessage({
                    id: "inbox.useInboxActions.theMessageCouldNotBe",
                    defaultMessage: "The message could not be restored",
                  }),
                  () => undoInboxDecision({ operationId: createUuidV7(), undoToken }),
                );
              },
            },
          }
        : undefined,
    );

  const wake = (pageIds: readonly string[]) =>
    run(
      intl.formatMessage({
        id: "inbox.useInboxActions.theMessageCouldNotBe2",
        defaultMessage: "The message could not be returned",
      }),
      () => wakeInboxEntries({ pageIds }),
    );

  const announceSnooze = (pageIds: readonly string[], snoozedUntil: string, undo: boolean) =>
    toast.success(
      describeInboxSnoozeConfirmation(snoozedUntil, pageIds.length, new Date()),
      undo
        ? {
            action: {
              label: intl.formatMessage({
                id: "inbox.useInboxActions.undo",
                defaultMessage: "Undo",
              }),
              onClick: () => void wake(pageIds),
            },
          }
        : undefined,
    );

  /** Settles each Turn's Active chat, confirming the advice named beside it, with one Undo. */
  const settle = async (
    entries: readonly { readonly item: InboxItem; readonly adviceId: string | null }[],
  ) => {
    const turns = entries.flatMap(({ item, adviceId }) => {
      const turn = item.turn?.turn;
      const chat = item.turn?.active_chat;
      return turn && chat && isSettleableTurnReason(turn.reason)
        ? [{ pageId: item.pageId, episode: turn.episode, sessionId: chat.session_id, adviceId }]
        : [];
    });
    if (turns.length === 0) return false;
    const settled = new Set<string>();
    const done = await run(
      intl.formatMessage(
        {
          id: "inbox.useInboxActions.settleFailed",
          defaultMessage:
            "{count, plural, one {Couldn’t settle the chat} other {Couldn’t settle the chats}}",
        },
        { count: turns.length },
      ),
      async () => {
        const results = await Promise.allSettled(
          turns.map(async ({ pageId, episode, sessionId, adviceId }) => {
            await decideInboxTurn({
              operationId: createBoundedOperationId("inbox.turn-decision"),
              pageId,
              episode,
              adviceId,
              decision: { type: "settle" },
            });
            settled.add(sessionId);
          }),
        );
        const failure = results.find((result) => result.status === "rejected");
        if (failure) throw failure.reason;
      },
    );
    if (settled.size === 0) return done;
    const sessionIds = [...settled];
    toast.success(
      intl.formatMessage(
        {
          id: "inbox.useInboxActions.settled",
          defaultMessage: "{count, plural, one {Settled} other {Settled # chats}}",
        },
        { count: sessionIds.length },
      ),
      {
        action: {
          label: intl.formatMessage({ id: "inbox.useInboxActions.undo", defaultMessage: "Undo" }),
          onClick: () =>
            void run(
              intl.formatMessage({
                id: "inbox.useInboxActions.reopenFailed",
                defaultMessage: "Couldn’t reopen the chat",
              }),
              () => workspaceSessionCommands.setSettled({ sessionIds, settled: false }),
            ),
        },
      },
    );
    return done;
  };

  const submitPrepared = (prepared: InboxPreparedConfirmation) => {
    if (prepared.kind === "proposal") {
      const { kind: _kind, ...input } = prepared;
      return confirmInboxDispatch(input);
    }
    const { kind: _kind, ...input } = prepared;
    return dispatchInboxEntries(input);
  };

  const projectName = (projectId: string | null) =>
    projects.find((project) => project.id === projectId)?.name ?? null;
  const decisionOf = (
    action: InboxDispatchAction,
    sessionId: string,
    chat: InboxChat | null,
    selection: InboxExecutionSelection | null | undefined,
    firstPageId?: string,
  ): InboxDecision => {
    switch (action.type) {
      case "plan":
        return { kind: "plan", count: action.steps.length };
      case "snooze":
        return { kind: "snooze", snoozedUntil: action.snoozedUntil };
      case "keep":
        return { kind: "keep" };
      case "mark_done":
        return { kind: "done" };
      case "save_to_notes":
        return { kind: "save_to_notes" };
      case "move_to_project":
        return { kind: "move", projectName: projectName(action.projectId) };
      case "new_chat": {
        // Where the chat works is what its confirmation fixed, unless its Project has no Git
        // repository to make a worktree from.
        const project = projects.find((candidate) => candidate.id === action.projectId);
        return {
          kind: "chat",
          type: "new_chat",
          sessionId,
          chatTitle: null,
          projectName: project?.name ?? null,
          worktree:
            project && selection && !projectKnownOutsideGit(queryClient, project)
              ? selection.worktree
              : null,
        };
      }
      case "fork_chat":
        return {
          kind: "chat",
          type: action.type,
          sessionId,
          chatTitle: visibleItems.find((item) => item.pageId === firstPageId)?.title ?? null,
          projectName: chat?.projectName ?? null,
          worktree: action.newWorktree ?? null,
        };
      case "send_to_chat": {
        // A message handed back to the chat that sent it names that chat by its own source.
        const source = visibleItems.find((item) => item.pageId === firstPageId)?.source;
        return {
          kind: "chat",
          type: "send_to_chat",
          sessionId: action.sessionId,
          chatTitle:
            chat?.sessionId === action.sessionId
              ? chat.displayTitle
              : source?.kind === "agent" && source.sessionId === action.sessionId
                ? source.label
                : null,
          projectName: null,
        };
      }
      case "execute_decision": {
        const source = visibleItems.find(
          (item) => item.automationDecision?.dispatchId === action.decisionId,
        )?.source;
        return {
          kind: "run",
          taskName: source?.kind === "automation" ? source.label : "automation",
        };
      }
    }
  };

  const performDecision = async (
    draft: InboxConfirmationDraft,
    key: string,
    chat: InboxChat | null,
    announce: boolean,
  ): Promise<DecisionReceipt> => {
    return runWithCleanup(
      async () => {
        const prepared = local.read().decisions[key] ?? (await prepareInboxConfirmation(draft));
        await local.write((state) => ({
          ...state,
          decisions: { ...state.decisions, [key]: prepared },
        }));
        const result = await submitPrepared(prepared);
        await local.write((state) => ({
          ...state,
          decisions: Object.fromEntries(
            Object.entries(state.decisions).filter(([id]) => id !== key),
          ),
        }));
        const action = draft.action;
        if (action) {
          onDecided(
            draft.basis.map((basis) => basis.pageId),
            decisionOf(
              action,
              prepared.sessionId,
              chat,
              prepared.executionSelection,
              draft.basis[0]?.pageId,
            ),
          );
        }
        // A batch confirms its decisions together, with one Undo for all of them.
        if (!announce) return { undoToken: result.value.undoToken ?? null };
        if (
          result.value.undoToken &&
          (action?.type === "move_to_project" || action?.type === "save_to_notes")
        ) {
          const undoToken = result.value.undoToken;
          const operationId = createBoundedOperationId("inbox.undo");
          const notesDestination =
            action.type === "save_to_notes"
              ? (action.parentPageId ?? result.value.notesPageId)
              : null;
          toast.success(
            action.type === "move_to_project"
              ? intl.formatMessage(
                  { id: "inbox.useInboxActions.movedToValue", defaultMessage: "Moved to {value1}" },
                  {
                    value1:
                      projects.find((project) => project.id === action.projectId)?.name ??
                      intl.formatMessage({
                        id: "inbox.useInboxActions.projectFallback",
                        defaultMessage: "Project",
                      }),
                  },
                )
              : intl.formatMessage({
                  id: "inbox.useInboxActions.savedToNotes",
                  defaultMessage: "Saved to Notes",
                }),
            {
              // A saved note can be visited where it landed, at the top of its section or
              // Notes. Core saves into the messages' own Inbox, which may not be this one.
              ...(notesDestination && onOpenNotes
                ? {
                    secondaryAction: {
                      label: intl.formatMessage({
                        id: "inbox.useInboxActions.openNotes",
                        defaultMessage: "Open",
                      }),
                      onClick: () => onOpenNotes(notesDestination),
                    },
                  }
                : {}),
              action: {
                label: intl.formatMessage({
                  id: "inbox.useInboxActions.undo",
                  defaultMessage: "Undo",
                }),
                onClick: () => {
                  void run(
                    intl.formatMessage({
                      id: "inbox.useInboxActions.theMoveCouldNotBe",
                      defaultMessage: "The move could not be undone",
                    }),
                    () => undoInboxDecision({ operationId, undoToken }),
                  );
                },
              },
            },
          );
        } else if (action?.type === "keep")
          announceCleared(
            "kept",
            draft.basis.map((basis) => basis.pageId),
            result.value.undoToken,
          );
        else if (action?.type === "mark_done")
          announceCleared(
            "done",
            draft.basis.map((basis) => basis.pageId),
            result.value.undoToken,
          );
        else if (action?.type === "snooze")
          announceSnooze(
            draft.basis.map((basis) => basis.pageId),
            action.snoozedUntil,
            true,
          );
        return { undoToken: result.value.undoToken ?? null };
      },
      {
        onError: async (error) => {
          if (inboxReceiptNeedsReview(error))
            throw new Error(
              intl.formatMessage({
                id: "inbox.useInboxActions.thisHandoffCouldNotBe",
                defaultMessage:
                  "This handoff could not be verified. Check the destination before deciding again.",
              }),
              { cause: error },
            );
          if (error instanceof RendererCommandRejectedError || error instanceof CoreApiError) {
            await local
              .write((state) => ({
                ...state,
                decisions: Object.fromEntries(
                  Object.entries(state.decisions).filter(([id]) => id !== key),
                ),
              }))
              .catch(() => undefined);
          }
          throw error;
        },
      },
    );
  };

  const decide = (
    draft: InboxConfirmationDraft,
    key = JSON.stringify(draft),
    chat: InboxChat | null = null,
    announce = true,
  ): Promise<DecisionReceipt> => {
    if (local.state.status !== "ready")
      return Promise.reject(
        new Error(
          intl.formatMessage({
            id: "inbox.useInboxActions.savedDecisionsAreNotAvailable",
            defaultMessage: "Saved decisions are not available yet. Retry after loading.",
          }),
        ),
      );
    if (!storeEpoch || draft.storeEpoch !== storeEpoch)
      return Promise.reject(
        new Error(
          intl.formatMessage({
            id: "inbox.useInboxActions.thisHandoffIsFromBefore",
            defaultMessage:
              "This handoff is from before a Profile restore. Review the current message before trying again.",
          }),
        ),
      );
    const pending = deciding.current.get(key);
    if (pending) return pending.promise;
    const requestedPages = new Set(draft.basis.map((basis) => basis.pageId));
    if (
      [...deciding.current.values()].some(({ draft: active }) =>
        active.basis.some((basis) => requestedPages.has(basis.pageId)),
      ) ||
      Object.entries(local.read().decisions).some(
        ([savedKey, saved]) =>
          savedKey !== key && saved.basis.some((basis) => requestedPages.has(basis.pageId)),
      )
    )
      return Promise.reject(
        new Error(
          intl.formatMessage({
            id: "inbox.useInboxActions.aPreviousHandoffIsStill",
            defaultMessage:
              "A previous handoff is still unconfirmed. Check it before starting another.",
          }),
        ),
      );
    setActiveDecisions((current) => [...current, key]);
    const submission = performDecision(draft, key, chat, announce).finally(() => {
      deciding.current.delete(key);
      setActiveDecisions((current) => current.filter((active) => active !== key));
    });
    deciding.current.set(key, { draft, promise: submission });
    return submission;
  };

  return {
    pendingDecisions: Object.entries(decisions).flatMap(([key, prepared]) =>
      activeDecisions.includes(key) ? [] : [{ key, prepared }],
    ),
    retryDecision: (key) =>
      run(
        intl.formatMessage({
          id: "inbox.useInboxActions.theHandoffCouldNotBe",
          defaultMessage: "The handoff could not be confirmed",
        }),
        async () => {
          const prepared = local.read().decisions[key];
          if (prepared) await decide(prepared, key);
        },
      ),
    forgetDecision: (key) =>
      run(
        intl.formatMessage({
          id: "inbox.useInboxActions.theSavedHandoffCouldNot",
          defaultMessage: "The saved handoff could not be cleared",
        }),
        () =>
          local.write((state) => ({
            ...state,
            decisions: Object.fromEntries(
              Object.entries(state.decisions).filter(([savedKey]) => savedKey !== key),
            ),
          })),
      ),
    send,
    edit: (pageId, originalBody, body, basis) =>
      run(
        intl.formatMessage({
          id: "inbox.useInboxActions.theMessageCouldNotBe3",
          defaultMessage: "The message could not be edited",
        }),
        () => editInboxMessage({ pageId, basis, originalBody, body }),
      ),
    confirm: (proposal, edited, chat, droppedSkillNames) =>
      run(
        intl.formatMessage({
          id: "inbox.useInboxActions.theSuggestionCouldNotBe",
          defaultMessage: "The suggestion could not be confirmed",
        }),
        () => {
          const draft: InboxConfirmationDraft = {
            kind: "proposal",
            storeEpoch: storeEpoch ?? "",
            proposalId: proposal.proposalId,
            expectedRevision: proposal.revision,
            basis: proposal.basis,
            action: edited ?? proposal.action,
            ...(droppedSkillNames ? { droppedSkillNames } : {}),
          };
          return decide(draft, undefined, chat ?? proposal.chat);
        },
      ),
    dispatch: (pageIds, action, basis, chat) =>
      run(
        intl.formatMessage({
          id: "inbox.useInboxActions.theMessageCouldNotBe4",
          defaultMessage: "The message could not be dispatched",
        }),
        () =>
          decide(
            { kind: "direct", storeEpoch: storeEpoch ?? "", pageIds, action, basis },
            undefined,
            chat ?? null,
          ),
      ),
    saveToNotes: (pageIds, basis) =>
      run(
        intl.formatMessage({
          id: "inbox.useInboxActions.theMessageCouldNotBe5",
          defaultMessage: "The message could not be saved to Notes",
        }),
        () =>
          decide({
            kind: "direct",
            storeEpoch: storeEpoch ?? "",
            pageIds,
            action: { type: "save_to_notes", parentPageId: null },
            basis,
          }),
      ),
    keep: (pageIds) =>
      run(
        intl.formatMessage({
          id: "inbox.useInboxActions.theMessageCouldNotBe6",
          defaultMessage: "The message could not be added to Todo",
        }),
        async () => {
          const {
            value: { undoToken },
          } = await keepInboxEntries({ pageIds });
          onDecided(pageIds, { kind: "keep" });
          announceCleared("kept", pageIds, undoToken);
        },
      ),
    snooze: (pageIds, snoozedUntil, reschedule = false) =>
      run(
        intl.formatMessage({
          id: "inbox.useInboxActions.theMessageCouldNotBe7",
          defaultMessage: "Couldn’t snooze the message",
        }),
        async () => {
          await setInboxSnooze({ pageIds, until: snoozedUntil });
          if (!reschedule) onDecided(pageIds, { kind: "snooze", snoozedUntil });
          announceSnooze(pageIds, snoozedUntil, !reschedule);
        },
      ),
    wake,
    delete: (pageIds) =>
      run(
        intl.formatMessage({
          id: "inbox.useInboxActions.theMessageCouldNotBe8",
          defaultMessage: "The message could not be deleted",
        }),
        async () => {
          await deleteInboxMessages({ pageIds });
          const deleted = new Set(pageIds);
          await local.write((state) => ({
            ...state,
            captures: state.captures.filter((capture) => !deleted.has(capture.intent.pageId)),
            decisions: Object.fromEntries(
              Object.entries(state.decisions).filter(
                ([, decision]) => !decision.basis.some((basis) => deleted.has(basis.pageId)),
              ),
            ),
          }));
          toast.success(
            pageIds.length > 1
              ? intl.formatMessage(
                  {
                    id: "inbox.useInboxActions.deletedValueMessages",
                    defaultMessage: "Deleted {value1} messages",
                  },
                  { value1: pageIds.length },
                )
              : intl.formatMessage({
                  id: "inbox.useInboxActions.deleted",
                  defaultMessage: "Deleted",
                }),
          );
        },
      ),
    setState: (pageIds, state) =>
      run(
        intl.formatMessage({
          id: "inbox.useInboxActions.theMessageCouldNotBe9",
          defaultMessage: "The message could not be updated",
        }),
        async () => {
          if (state === "open") {
            await returnInboxMessages({ pageIds });
            return;
          }
          const {
            value: { undoToken },
          } = await markInboxMessagesDone({ pageIds });
          onDecided(pageIds, { kind: "done" });
          announceCleared("done", pageIds, undoToken);
        },
      ),
    setKind: (pageId, kind) =>
      run(
        intl.formatMessage({
          id: "inbox.useInboxActions.theMessageCouldNotBe9",
          defaultMessage: "The message could not be updated",
        }),
        () => setInboxEntryKind({ pageId, kind }),
      ),
    setImportant: (pageId, important) =>
      run(
        intl.formatMessage({
          id: "inbox.useInboxActions.theMessageCouldNotBe9",
          defaultMessage: "The message could not be updated",
        }),
        () => setInboxEntryImportant({ pageId, important }),
      ),
    requestSuggestion: (pageIds, basis, refine) =>
      run(
        intl.formatMessage({
          id: "inbox.useInboxActions.aNewSuggestionCouldNot",
          defaultMessage: "A new suggestion could not be requested",
        }),
        () =>
          requestInboxSuggestion({
            requestId: createUuidV7(),
            mode: refine ? "refine" : pageIds.length > 1 ? "grouped" : "auto",
            pageIds,
            basis,
            ...(refine
              ? {
                  proposalId: refine.proposal.proposalId,
                  expectedRevision: refine.proposal.revision,
                  correction: refine.correction,
                }
              : {}),
          }),
      ),
    stopSuggestion: (pageId) =>
      run(
        intl.formatMessage({
          id: "inbox.useInboxActions.theSuggestionCouldNotBe2",
          defaultMessage: "The suggestion could not be stopped",
        }),
        () => stopInboxSuggestion({ pageId }),
      ),
    retryDispatch: (proposalId) =>
      run(
        intl.formatMessage({
          id: "inbox.useInboxActions.theDispatchCouldNotBe",
          defaultMessage: "The dispatch could not be retried",
        }),
        () => retryInboxDispatch({ proposalId }),
      ),
    requestTidy: async (instruction, pageIds) => {
      let tidied: InboxTidyResult | null = null;
      await run(
        intl.formatMessage({
          id: "inbox.useInboxActions.couldNotTidy",
          defaultMessage: "Nodex couldn’t go through the Inbox",
        }),
        async () => {
          tidied = await requestInboxTidy({
            requestId: createUuidV7(),
            scope,
            instruction,
            pageIds,
          });
        },
      );
      return tidied;
    },
    settleTurns: (items) => settle(items.map((item) => ({ item, adviceId: null }))),
    decideTurn: (item, decision, adviceId = null) => {
      const turn = item.turn?.turn;
      if (!turn) return Promise.resolve(false);
      if (decision.type === "settle") return settle([{ item, adviceId }]);
      // An accept finishes the work, so it waits out its Undo window before Core hears of it.
      if (decision.type === "accept") {
        acceptReviewWithUndo(turn, {
          queryClient,
          adviceId,
          ...(turn.reason === "reply" ? { confirmation: clearedLabel("done", 1) } : {}),
        });
        return Promise.resolve(true);
      }
      return run(
        intl.formatMessage({
          id: "inbox.useInboxActions.couldNotComplete",
          defaultMessage: "Couldn’t complete this action",
        }),
        async () => {
          const result = await decideInboxTurn({
            operationId: createBoundedOperationId("inbox.turn-decision"),
            pageId: item.pageId,
            episode: turn.episode,
            adviceId,
            decision,
          });
          if (decision.type === "snooze") {
            onDecided([item.pageId], { kind: "snooze", snoozedUntil: decision.until });
            announceSnooze([item.pageId], decision.until, true);
            return;
          }
          const sessionId = result.sessionId;
          if (decision.type === "reply" && sessionId)
            toast.success(
              intl.formatMessage(
                { id: "inbox.useInboxActions.repliedTo", defaultMessage: "Replied to “{chat}”" },
                { chat: item.turn?.active_chat?.display_title ?? item.title },
              ),
              onOpenChat
                ? {
                    action: {
                      label: intl.formatMessage({
                        id: "inbox.useInboxActions.openChat",
                        defaultMessage: "Open chat",
                      }),
                      onClick: () => onOpenChat(sessionId),
                    },
                  }
                : undefined,
            );
        },
      );
    },
    confirmMoves: async (moves, editOf = () => null) => {
      const undoTokens: string[] = [];
      const snoozed: string[] = [];
      const settledChats: string[] = [];
      const accepts: { readonly undo: () => boolean }[] = [];
      const failures: string[] = [];
      const failed: InboxConfirmableMove[] = [];
      let handled = 0;
      let irreversible = 0;
      const fallback = intl.formatMessage({
        id: "inbox.useInboxActions.couldNotComplete",
        defaultMessage: "Couldn’t complete this action",
      });
      const carryOut = async (move: InboxConfirmableMove) => {
        if (move.kind === "proposal") {
          const { proposal } = move;
          const edit = editOf(proposal);
          const action = edit?.action ?? proposal.action;
          const receipt = await decide(
            {
              kind: "proposal",
              storeEpoch: storeEpoch ?? "",
              proposalId: proposal.proposalId,
              expectedRevision: proposal.revision,
              basis: proposal.basis,
              action,
              ...(edit?.droppedSkillNames.length
                ? { droppedSkillNames: edit.droppedSkillNames }
                : {}),
            },
            undefined,
            proposal.chat,
            false,
          );
          if (receipt.undoToken) undoTokens.push(receipt.undoToken);
          else if (action.type === "snooze") snoozed.push(...proposal.pageIds);
          else irreversible += 1;
          return;
        }
        const { decision, episode, item, advice } = move;
        if (decision.type === "accept") {
          accepts.push(
            scheduleAccept(
              { page_id: item.pageId, episode },
              {
                queryClient,
                adviceId: advice.advice_id,
                onSent: (result) => {
                  if (!result.ok) toast.danger(readableIpcError(result.error, fallback));
                },
              },
            ),
          );
          return;
        }
        await decideInboxTurn({
          operationId: createBoundedOperationId("inbox.turn-decision"),
          pageId: item.pageId,
          episode,
          adviceId: advice.advice_id,
          decision,
        });
        const chat = item.turn?.active_chat?.session_id;
        if (decision.type === "snooze") {
          snoozed.push(item.pageId);
          onDecided([item.pageId], { kind: "snooze", snoozedUntil: decision.until });
        } else if (decision.type === "settle" && chat) settledChats.push(chat);
        else irreversible += 1;
      };
      // A few at a time: each is fenced on its own, and none waits on another.
      const queue = [...moves];
      const worker = async () => {
        for (let move = queue.shift(); move; move = queue.shift()) {
          try {
            await carryOut(move);
            handled += 1;
          } catch (error) {
            failed.push(move);
            failures.push(readableIpcError(error, fallback));
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, moves.length) }, worker));
      void invalidateInbox(queryClient);
      if (failures.length > 0)
        toast.danger(
          intl.formatMessage(
            {
              id: "inbox.useInboxActions.someMovesFailed",
              defaultMessage: "Couldn’t handle {failed} of {total} — {reason}",
            },
            { failed: failures.length, total: moves.length, reason: failures[0] },
          ),
        );
      if (handled === 0) return { failed };
      const undoable =
        undoTokens.length + snoozed.length + settledChats.length + accepts.length > 0;
      toast.success(
        intl.formatMessage(
          { id: "inbox.useInboxActions.handledMoves", defaultMessage: "Handled {count}" },
          { count: handled },
        ),
        undoable
          ? {
              // Pending accepts can be taken back only until they are sent.
              ...(accepts.length > 0 ? { duration: ACCEPT_UNDO_WINDOW_MS } : {}),
              action: {
                label: intl.formatMessage({
                  id: "inbox.useInboxActions.undo",
                  defaultMessage: "Undo",
                }),
                onClick: () => {
                  for (const accept of accepts) accept.undo();
                  void run(
                    intl.formatMessage({
                      id: "inbox.useInboxActions.couldNotUndoAll",
                      defaultMessage: "Some of it could not be undone",
                    }),
                    async () => {
                      await Promise.all([
                        ...undoTokens.map((undoToken) =>
                          undoInboxDecision({
                            operationId: createBoundedOperationId("inbox.undo"),
                            undoToken,
                          }),
                        ),
                        ...(snoozed.length > 0 ? [wakeInboxEntries({ pageIds: snoozed })] : []),
                        ...(settledChats.length > 0
                          ? [
                              workspaceSessionCommands.setSettled({
                                sessionIds: settledChats,
                                settled: false,
                              }),
                            ]
                          : []),
                      ]);
                      // Chats already started and replies already sent stay where they went.
                      if (irreversible > 0)
                        toast.success(
                          intl.formatMessage(
                            {
                              id: "inbox.useInboxActions.undidSome",
                              defaultMessage: "Undone, except {count} already sent or started",
                            },
                            { count: irreversible },
                          ),
                        );
                    },
                  );
                },
              },
            }
          : undefined,
      );
      return { failed };
    },
  };
}
