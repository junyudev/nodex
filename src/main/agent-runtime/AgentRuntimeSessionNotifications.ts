import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import { DEFAULT_CODEX_HOST_ID } from "../../shared/codex-host";
import { quietAutomationTurnReason } from "../../shared/codex-thread-notification";
import type {
  CodexNotificationConversationFacts,
  CodexTurnCompletedNotificationEvent,
  CodexNotificationTurnStatus,
  CodexThreadNotificationEvent,
} from "../../shared/codex-thread-notification";
import { parseCodexHeartbeatAssistantMessage } from "../../shared/codex-turn-notification";
import { automationNotificationDecision } from "../../shared/automation-notification-policy";
import type { AutomationTurnPolicy } from "../../host/automation-application/AutomationTurnPolicy";
import type { AgentRuntimeSessionActivity } from "../../shared/agent-runtime-api";
import type { AgentRuntimeActivityTransition } from "./AgentRuntimeSessionActivity";

export interface AgentRuntimeNotificationSession {
  readonly title: string | null;
  readonly archived: boolean;
  /**
   * The Session a temporary side chat was opened from, per Core's binding. A source that is gone,
   * archived or unbound has no root, so the side chat has nowhere to open.
   */
  readonly sideChatSource: {
    readonly sessionId: string;
    readonly rootThreadId: string | null;
  } | null;
}

export interface AgentRuntimeSessionNotificationOptions {
  readonly transitions: Stream.Stream<AgentRuntimeActivityTransition>;
  /** The person has this chat in front of them, in a focused window or on a phone. */
  readonly isSeen: (chat: { readonly rootThreadId: string; readonly sessionId: string }) => boolean;
  readonly readSession: (
    sessionId: string,
  ) => Effect.Effect<AgentRuntimeNotificationSession | null, unknown>;
  /**
   * The chat came back to its person: it rises to the top of their open chats, reopens when it
   * was Done, and turns unread unless they already have it in view. A side chat's reply they see
   * in neither chat also turns its source chat unread, so that chat's row leads back to it.
   */
  readonly recordAttention: (
    sessionId: string,
    seen: boolean,
    askedAt: number | null,
    sourceSeen: boolean,
  ) => Effect.Effect<void, unknown>;
  readonly readAutomationNotificationPolicy?: (
    messageId: string,
    sessionId: string,
    startedAt: string | null,
  ) => Effect.Effect<AutomationTurnPolicy | null, unknown>;
  /** Desktop notifications and phone pushes each apply their own settings and presence. */
  readonly publish: (event: CodexThreadNotificationEvent) => void;
}

const terminalStatus = (status: string | null): CodexNotificationTurnStatus | null => {
  if (status === "completed" || status === "failed" || status === "interrupted") return status;
  return status === "cancelled" ? "interrupted" : null;
};

/** One waiting episode shares its request identity across foreground Runs. */
export const runtimeQuestionRequestId = (rootThreadId: string) =>
  `agent-runtime:${rootThreadId}:session`;

const waitingFamily = (activity: AgentRuntimeSessionActivity | null) => {
  if (activity?.status !== "waiting") return null;
  return activity.activeFlags?.includes("waitingOnApproval") ? "approval" : "question";
};

/**
 * Turns Session activity transitions into attention and desktop notifications. A foreground
 * Run ending (including automatic wake Runs) or a new attention request raises the shared
 * notification owner with native conversation copy. Completions that ask for attention and
 * new requests bring the Session back to its person, unread when they do not have it in view.
 * User attention replaces completion while the Session waits, including questions revealed at
 * turn end. A side chat's attention surfaces through its source Session; its completion keeps the
 * side chat's own conversation and copy but opens its tab inside the source Session, turns the
 * source unread when neither chat is in view, and does not notify when that source cannot be
 * opened.
 */
export const run = Effect.fn("AgentRuntimeSessionNotifications.run")(function* (
  options: AgentRuntimeSessionNotificationOptions,
) {
  // A settled Run is durable history; native execution authority may already be gone.
  const readOutcome = (transition: AgentRuntimeActivityTransition, runId: string) =>
    transition.connection
      .request("run.outcome", {
        threadId: transition.rootThreadId,
        runId,
      })
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
  const finalReply = (
    transition: AgentRuntimeActivityTransition,
    outcome: AgentRuntimeOperations["run.outcome"]["output"],
  ) =>
    Effect.gen(function* () {
      if (!outcome?.finalAssistantItemId) return null;
      const item = yield* transition.connection.request("thread.item", {
        threadId: transition.rootThreadId,
        itemId: outcome.finalAssistantItemId,
      });
      return item?.type === "assistant_message" ? item.text : null;
    }).pipe(Effect.catchCause(() => Effect.succeed(null)));
  const observe = (transition: AgentRuntimeActivityTransition) =>
    Effect.gen(function* () {
      const { before, after, rootThreadId, sessionId } = transition;
      const observedAt = transition.observedAt ?? (yield* Clock.currentTimeMillis);
      const endedRun = transition.endedRun;
      const outcome =
        endedRun && endedRun.status === null
          ? yield* readOutcome(transition, endedRun.runId)
          : undefined;
      const status = terminalStatus(endedRun?.status ?? outcome?.status ?? null);
      const beforeFamily = waitingFamily(before);
      const afterFamily = waitingFamily(after);
      const requestAt = Date.parse(after?.latestRequestAt ?? "");
      const previousRequestAt = Date.parse(before?.latestRequestAt ?? "");
      const attentionStarted =
        afterFamily !== null &&
        after !== null &&
        (beforeFamily !== afterFamily ||
          requestAt > previousRequestAt ||
          after.pendingRequestCount > (before?.pendingRequestCount ?? 0) ||
          (afterFamily === "approval" && after.approvalPrompt !== before?.approvalPrompt));
      if (beforeFamily !== null && beforeFamily !== afterFamily)
        options.publish({
          type: "request-resolved",
          hostId: DEFAULT_CODEX_HOST_ID,
          conversationId: rootThreadId,
          requestId: runtimeQuestionRequestId(rootThreadId),
          ...(beforeFamily === "approval" ? { family: "approval" } : {}),
        });
      const turnCompleted = status && endedRun && after?.status !== "waiting";
      if (!turnCompleted && !attentionStarted && status !== "failed") return;
      const session = yield* options.readSession(sessionId);
      if (!session) return;
      const sideChatSource = session.sideChatSource;
      // A side chat's questions and approvals come back through its source Session.
      if (sideChatSource && !turnCompleted) return;
      // A side chat opens as a tab of its source Session, never as a Scene of its own.
      const parentNavigationPath = sideChatSource?.rootThreadId
        ? `session:${encodeURIComponent(sideChatSource.sessionId)}/thread:${encodeURIComponent(sideChatSource.rootThreadId)}`
        : null;
      const conversation: CodexNotificationConversationFacts = {
        conversationId: rootThreadId,
        title: session.title,
        threadSource: null,
        parentThreadId: null,
        source: null,
        sideConversationParentNavigationPath: parentNavigationPath,
        runtimeSessionId: sessionId,
      };
      const settledOutcome =
        endedRun && (turnCompleted || status === "failed")
          ? outcome === undefined
            ? yield* readOutcome(transition, endedRun.runId)
            : outcome
          : null;
      let completion: CodexTurnCompletedNotificationEvent | null = null;
      const policy =
        settledOutcome?.userMessageId && options.readAutomationNotificationPolicy
          ? yield* options
              .readAutomationNotificationPolicy(
                settledOutcome.userMessageId,
                sessionId,
                settledOutcome.startedAt,
              )
              .pipe(Effect.catchCause(() => Effect.succeed(null)))
          : null;
      const asks = attentionStarted || (status === "failed" && !policy);
      if (turnCompleted) {
        // Delegated work that will wake the root, or a queued follow-up, continues this turn.
        const hasPendingContinuation =
          after?.status === "background" ||
          (after?.status === "running" && status !== "interrupted");
        const reply = yield* finalReply(transition, settledOutcome);
        const heartbeatAssistantMessage = parseCodexHeartbeatAssistantMessage(reply);
        completion = {
          type: "turn-completed",
          hostId: DEFAULT_CODEX_HOST_ID,
          conversation,
          turnId: endedRun.runId,
          status,
          lastAgentMessage: hasPendingContinuation ? null : reply,
          heartbeatAssistantMessage,
          automationNotificationDecision: automationNotificationDecision(
            policy?.policy,
            status,
            policy?.heartbeat
              ? heartbeatAssistantMessage?.decision === "NOTIFY"
              : policy?.report != null,
          ),
          hasPendingContinuation,
        };
      }
      if ((asks || (completion && !quietAutomationTurnReason(completion))) && !session.archived) {
        const failureAt = Date.parse(settledOutcome?.completedAt ?? "");
        const askedAt = Math.max(
          attentionStarted && Number.isFinite(requestAt) ? requestAt : -Infinity,
          status === "failed" && Number.isFinite(failureAt) ? failureAt : -Infinity,
        );
        yield* options.recordAttention(
          sessionId,
          options.isSeen({ rootThreadId, sessionId }),
          asks ? (Number.isFinite(askedAt) ? askedAt : observedAt) : null,
          sideChatSource?.rootThreadId
            ? options.isSeen({
                rootThreadId: sideChatSource.rootThreadId,
                sessionId: sideChatSource.sessionId,
              })
            : false,
        );
      }
      if (sideChatSource && !parentNavigationPath) return;
      if (completion) options.publish(completion);
      if (attentionStarted && after)
        options.publish({
          hostId: DEFAULT_CODEX_HOST_ID,
          conversation,
          requestId: runtimeQuestionRequestId(rootThreadId),
          turnId: after.activeRunId ?? "",
          ...(afterFamily === "approval"
            ? { type: "approval-requested", prompt: after.approvalPrompt ?? null }
            : { type: "user-input-requested", questionCount: after.pendingRequestCount }),
        });
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Agent Session notification could not be delivered").pipe(
          Effect.annotateLogs({ sessionId: transition.sessionId, cause }),
        ),
      ),
    );

  return yield* options.transitions.pipe(Stream.runForEach(observe));
});
