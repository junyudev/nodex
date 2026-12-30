import { getIntl, type IntlShape } from "@/lib/i18n";
import {
  isLocalConversationWriterConflict,
  type LocalConversationAttachmentState,
} from "./conversation-attachment-state";
import type { CodexConversationResumeState } from "@/lib/types";
import type { ComposerNotice, ComposerSendGate } from "./thread-stage-types";

/** How long a chat may reconnect or catch up quietly before its composer says so. */
export const CHAT_RECONNECTING_NOTICE_DELAY_MS = 3_000;

/**
 * What a started chat's connection keeps it from sending. Reconnecting is quiet at first, since
 * it usually finishes before a message is written; a failure says what happened and offers Retry.
 */
export function chatConnectionSendGate(
  input: {
    readonly resumeState: CodexConversationResumeState | null;
    readonly attachmentState: LocalConversationAttachmentState;
    /** The reconnect has outlasted {@link CHAT_RECONNECTING_NOTICE_DELAY_MS}. */
    readonly reconnectingLong: boolean;
    /** The transcript is empty and already says the chat could not be restored. */
    readonly failureShownInTranscript: boolean;
    /** Agent execution is behind on a busy computer; the reconnect is slow, not failing. */
    readonly executionBusy?: boolean;
    readonly retry: () => Promise<void>;
  },
  intl: IntlShape = getIntl(),
): ComposerSendGate | null {
  const { attachmentState } = input;
  const retry = {
    label: intl.formatMessage({
      id: "conversation.composerSendGate.retry",
      defaultMessage: "Retry",
    }),
    pendingLabel: intl.formatMessage({
      id: "conversation.composerSendGate.retrying",
      defaultMessage: "Retrying…",
    }),
    run: input.retry,
  };
  if (isLocalConversationWriterConflict(attachmentState)) {
    return {
      unsentReason: intl.formatMessage({
        id: "conversation.composerSendGate.chatOpenElsewhere",
        defaultMessage: "This chat is open in another app",
      }),
      notice: {
        key: "chat:open-elsewhere",
        tone: "warning",
        title: intl.formatMessage({
          id: "conversation.composerSendGate.chatOpenElsewhere",
          defaultMessage: "This chat is open in another app",
        }),
        detail: intl.formatMessage({
          id: "conversation.composerSendGate.closeElsewhere",
          defaultMessage: "Close it there to continue here",
        }),
        actions: [retry],
      },
    };
  }
  if (attachmentState.status === "failed") {
    return {
      unsentReason: intl.formatMessage({
        id: "conversation.composerSendGate.nodexCouldNotConnect",
        defaultMessage: "Nodex couldn’t connect to this chat",
      }),
      notice: input.failureShownInTranscript
        ? null
        : {
            key: "chat:connection-failed",
            tone: "danger",
            title: intl.formatMessage({
              id: "conversation.composerSendGate.couldNotConnect",
              defaultMessage: "Couldn’t connect to this chat",
            }),
            detail: attachmentState.message,
            actions: [retry],
          },
    };
  }
  if (
    attachmentState.status === "attaching" ||
    (input.resumeState !== null && input.resumeState !== "resumed")
  ) {
    return {
      waits: true,
      unsentReason: intl.formatMessage({
        id: "conversation.composerSendGate.stillReconnecting",
        defaultMessage: "Still reconnecting to this chat",
      }),
      notice: !input.reconnectingLong
        ? null
        : input.executionBusy
          ? {
              key: "chat:reconnecting-busy",
              tone: "progress",
              title: intl.formatMessage({
                id: "conversation.composerSendGate.reconnecting",
                defaultMessage: "Reconnecting to this chat…",
              }),
              detail: intl.formatMessage({
                id: "conversation.composerSendGate.executionBusy",
                defaultMessage: "Your computer is busy. This chat opens when Nodex catches up.",
              }),
            }
          : {
              key: "chat:reconnecting",
              tone: "warning",
              title: intl.formatMessage({
                id: "conversation.composerSendGate.reconnecting",
                defaultMessage: "Reconnecting to this chat…",
              }),
            },
    };
  }
  return null;
}

/**
 * Says that a chat shows what this window has stored of it, once that has lasted for long. It
 * holds nothing: a message sent meanwhile is kept on this computer and delivered like any other.
 */
export function chatCatchingUpNotice(
  input: { readonly executionBusy: boolean },
  intl: IntlShape = getIntl(),
): ComposerNotice {
  return {
    key: "chat:catching-up",
    tone: "progress",
    title: intl.formatMessage({
      id: "conversation.composerSendGate.catchingUp",
      defaultMessage: "Checking for new messages…",
    }),
    detail: input.executionBusy
      ? intl.formatMessage({
          id: "conversation.composerSendGate.catchingUpBusy",
          defaultMessage: "Your computer is busy. They appear when Nodex catches up.",
        })
      : null,
  };
}

/**
 * A started chat holds sending for one reason, the most specific first: its worktree, then a
 * connection that failed or that another app holds, then its own Agent, then a reconnect. An Agent
 * that is still installing outlasts a reconnect, so its notice says what the chat is waiting for
 * and how far along it is.
 */
export function startedChatSendGate(gates: {
  readonly worktree: ComposerSendGate | null;
  readonly connection: ComposerSendGate | null;
  readonly agent: ComposerSendGate | null;
}): ComposerSendGate | null {
  const { worktree, connection, agent } = gates;
  return worktree ?? (connection?.waits && agent ? agent : connection) ?? agent;
}
