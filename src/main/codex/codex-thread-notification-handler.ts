import type {
  DesktopNotificationActionInvocation,
  DesktopNotificationActionPayload,
  DesktopNotificationHideSelector,
  DesktopNotificationPayload,
  ThreadNotificationSettings,
} from "../../shared/types";
import { isWaitMomentLabel } from "../../shared/chat-wait";
import { normalizeDesktopNotificationText } from "../../shared/codex-turn-notification";
import { getMainIntl } from "../i18n/main-intl";
import { nativeSideChatTabId, runtimeSideChatTabId } from "../../shared/side-chat-tab";
import {
  buildCodexApprovalNotificationId,
  buildCodexAsyncQuestionNotificationId,
  buildCodexQuestionNotificationId,
  buildCodexRequestNotificationOccurrenceId,
  buildCodexTurnNotificationId,
  buildCodexTurnNotificationOccurrenceId,
  decideCodexRequestNotification,
  CODEX_THREAD_NOTIFICATION_MESSAGES as messages,
  decideCodexTurnNotification,
  resolveCodexTurnNotificationReply,
  sessionNavigationPath,
  type CodexNotificationConversationFacts,
  type CodexThreadNotificationEvent,
} from "../../shared/codex-thread-notification";

export interface CodexThreadNotificationHandlerOptions {
  getSettings: () => ThreadNotificationSettings;
  isAppForegrounded: () => boolean;
  /** The conversation is in front of the person, in a focused window or on a phone. */
  isConversationSeen: (hostId: string, conversation: CodexNotificationConversationFacts) => boolean;
  showNotification: (
    notification: DesktopNotificationPayload,
    resolveAction: (
      action: DesktopNotificationActionPayload,
    ) => DesktopNotificationActionInvocation,
  ) => void;
  dismissNotification: (selector: DesktopNotificationHideSelector) => void;
  logger?: Pick<Console, "debug" | "warn">;
}

function resolveNavigation(
  event: Exclude<
    CodexThreadNotificationEvent,
    { type: "request-resolved" | "async-question-resolved" }
  >,
): {
  navigationPath: string;
  activateTabId: string | null;
} {
  const parentPath = event.conversation.sideConversationParentNavigationPath?.trim() ?? "";
  const sessionId = event.conversation.runtimeSessionId?.trim() ?? "";
  if (parentPath.length > 0) {
    return {
      navigationPath: parentPath,
      activateTabId: sessionId
        ? runtimeSideChatTabId(sessionId)
        : nativeSideChatTabId(event.conversation.conversationId),
    };
  }
  if (sessionId && event.conversation.conversationId === `session:${sessionId}`)
    return { navigationPath: `session:${encodeURIComponent(sessionId)}`, activateTabId: null };
  const { conversationId } = event.conversation;
  return {
    navigationPath: sessionId
      ? sessionNavigationPath(sessionId, conversationId)
      : `thread:${encodeURIComponent(conversationId)}`,
    activateTabId: null,
  };
}

function showNotification(
  options: CodexThreadNotificationHandlerOptions,
  event: Exclude<
    CodexThreadNotificationEvent,
    { type: "request-resolved" | "async-question-resolved" }
  >,
  copy: Pick<
    DesktopNotificationPayload,
    "id" | "occurrenceId" | "kind" | "title" | "body" | "actions" | "replyPlaceholder"
  >,
): void {
  const conversationId = event.conversation.conversationId;
  const navigation = resolveNavigation(event);
  const notification: DesktopNotificationPayload = {
    ...copy,
    ...(event.type === "async-question-requested"
      ? { asyncQuestion: { turnId: event.turnId, questionId: event.questionId } }
      : {}),
    hostId: event.hostId,
    conversationId,
    navigationPath: navigation.navigationPath,
    activateTabId: navigation.activateTabId,
    ...(event.type === "user-input-requested" || event.type === "approval-requested"
      ? { requestId: event.requestId }
      : {}),
  };

  options.showNotification(notification, (action) => ({
    ...action,
    ...(event.type === "async-question-requested"
      ? { asyncQuestion: { turnId: event.turnId, questionId: event.questionId } }
      : {}),
    hostId: event.hostId,
    conversationId,
    navigationPath: navigation.navigationPath,
    activateTabId: navigation.activateTabId,
    requestId:
      event.type === "user-input-requested" || event.type === "approval-requested"
        ? event.requestId
        : null,
  }));
}

/** Pure notification policy; listener and action admission belong to the host runtime Scope. */
export const makeCodexThreadNotificationHandler =
  (
    options: CodexThreadNotificationHandlerOptions,
  ): ((
    event: CodexThreadNotificationEvent,
    facts?: { managed?: boolean; coveredByMini?: boolean },
  ) => void) =>
  (event, facts = {}) => {
    if (event.type === "async-question-resolved") {
      options.dismissNotification({
        notificationId: buildCodexAsyncQuestionNotificationId(
          event.hostId,
          event.conversationId,
          event.turnId,
          event.questionId,
        ),
      });
      return;
    }
    if (event.type === "request-resolved") {
      options.dismissNotification({
        occurrenceId: buildCodexRequestNotificationOccurrenceId(
          event.family ?? "question",
          event.hostId,
          event.conversationId,
          event.requestId,
        ),
      });
      return;
    }

    const settings = options.getSettings();
    if (event.type === "session-snooze") {
      if (
        settings.turnMode === "off" ||
        (settings.turnMode === "background" && options.isAppForegrounded()) ||
        options.isConversationSeen(event.hostId, event.conversation)
      )
        return;
      const id = JSON.stringify([
        "session-snooze",
        event.conversation.runtimeSessionId,
        event.snoozedUntil,
      ]);
      showNotification(options, event, {
        id,
        occurrenceId: id,
        kind: "chat-snooze",
        title:
          event.conversation.title?.trim() ||
          getMainIntl().formatMessage({
            id: "main.notification.chatSnooze.title",
            defaultMessage: "Chat",
          }),
        body: getMainIntl().formatMessage({
          id: "main.notification.chatSnooze.body",
          defaultMessage: "You asked to come back to this chat.",
        }),
      });
      return;
    }
    if (facts.coveredByMini) return;
    const intl = getMainIntl();
    const title = normalizeDesktopNotificationText(event.conversation.title);

    // Nothing in the chat shows that its wake never arrived, so having it in view holds nothing back.
    if (event.type === "wake-failed") {
      if (
        settings.turnMode === "off" ||
        (settings.turnMode === "background" && options.isAppForegrounded())
      )
        return;
      const id = JSON.stringify(["wake-failed", event.hostId, event.waitId]);
      showNotification(options, event, {
        id,
        occurrenceId: id,
        kind: "chat-wake",
        title:
          title ??
          intl.formatMessage({ id: "main.notification.chatWake.title", defaultMessage: "Chat" }),
        body: intl.formatMessage(
          {
            id: "main.notification.chatWake.body",
            defaultMessage:
              "Nodex couldn't wake this chat after waiting for {condition, select, checks {CI on {subject}} review {a review on {subject}} merge {{subject} to merge} time {the time it chose} other {{subject}}}.",
          },
          {
            // A time Wait labelled in words reads as what it waited for.
            condition:
              event.condition === "time" && !isWaitMomentLabel(event.label)
                ? "other"
                : event.condition,
            subject: event.label,
          },
        ),
      });
      return;
    }

    if (event.type === "turn-completed") {
      const decision = decideCodexTurnNotification(event, {
        managed: facts.managed ?? false,
        turnMode: settings.turnMode,
        isAppForegrounded: options.isAppForegrounded(),
        isConversationSeen: options.isConversationSeen(event.hostId, event.conversation),
      });
      if (decision.type === "suppress") {
        options.logger?.debug("[desktop-notifications] suppressed", {
          type: event.type,
          conversationId: event.conversation.conversationId,
          reason: decision.reason,
        });
        return;
      }
      showNotification(options, event, {
        id: buildCodexTurnNotificationId(event.turnId),
        occurrenceId: buildCodexTurnNotificationOccurrenceId(
          event.hostId,
          event.conversation.conversationId,
          event.turnId,
        ),
        kind: "turn-complete",
        title: title ?? intl.formatMessage(messages.turnTitle),
        body: resolveCodexTurnNotificationReply(event) ?? intl.formatMessage(messages.turnBody),
        replyPlaceholder: getMainIntl().formatMessage({
          id: "main.notification.turnComplete.replyPlaceholder",
          defaultMessage: "Reply to Nodex",
        }),
      });
      return;
    }

    const decision = decideCodexRequestNotification(event.conversation, {
      enabled: settings.questionsEnabled,
      isConversationSeen: options.isConversationSeen(event.hostId, event.conversation),
    });
    if (decision.type === "suppress") {
      options.logger?.debug("[desktop-notifications] suppressed", {
        type: event.type,
        conversationId: event.conversation.conversationId,
        reason: decision.reason,
      });
      return;
    }

    if (event.type === "async-question-requested") {
      const id = buildCodexAsyncQuestionNotificationId(
        event.hostId,
        event.conversation.conversationId,
        event.turnId,
        event.questionId,
      );
      showNotification(options, event, {
        id,
        occurrenceId: id,
        kind: "question",
        title: title ?? intl.formatMessage(messages.questionTitle),
        body: getMainIntl().formatMessage({
          id: "main.notification.question.asyncBody",
          defaultMessage: "Nodex has a question",
        }),
      });
      return;
    }

    if (event.type === "approval-requested") {
      showNotification(options, event, {
        id: buildCodexApprovalNotificationId(event.hostId, event.requestId),
        occurrenceId: buildCodexRequestNotificationOccurrenceId(
          "approval",
          event.hostId,
          event.conversation.conversationId,
          event.requestId,
        ),
        kind: "question",
        title: title
          ? intl.formatMessage(messages.namedApprovalTitle, { title })
          : intl.formatMessage(messages.approvalTitle),
        body: event.prompt?.trim() || intl.formatMessage(messages.approvalBody),
      });
      return;
    }

    showNotification(options, event, {
      id: buildCodexQuestionNotificationId(event.hostId, event.requestId),
      occurrenceId: buildCodexRequestNotificationOccurrenceId(
        "question",
        event.hostId,
        event.conversation.conversationId,
        event.requestId,
      ),
      kind: "question",
      title: title ?? intl.formatMessage(messages.questionTitle),
      body:
        event.questionCount > 0
          ? intl.formatMessage(messages.questionCount, { count: event.questionCount })
          : intl.formatMessage(messages.questionBody),
    });
  };
