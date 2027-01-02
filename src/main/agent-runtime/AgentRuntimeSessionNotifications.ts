import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import { DEFAULT_CODEX_HOST_ID } from "../../shared/codex-host";
import { sessionNavigationPath, turnReturnsToPerson } from "../../shared/codex-thread-notification";
import { chatContinues } from "../../shared/chat-attention-lane";
import type {
  CodexNotificationConversationFacts,
  CodexTurnCompletedNotificationEvent,
  CodexNotificationTurnStatus,
  CodexThreadNotificationEvent,
} from "../../shared/codex-thread-notification";
import {
  parseCodexHeartbeatAssistantMessage,
  replyEndsWithQuestion,
} from "../../shared/codex-turn-notification";
import { automationNotificationDecision } from "../../shared/automation-notification-policy";
import type { AutomationTurnPolicy } from "../../host/automation-application/AutomationTurnPolicy";
import type { AgentRuntimeSessionActivity } from "../../shared/agent-runtime-api";
import type {
  ProjectSessionAttention,
  ProjectSessionAttentionResult,
} from "../project-application/ProjectWorkspace";
import type {
  AgentRuntimeActivityTransition,
  SessionActivity,
} from "./AgentRuntimeSessionActivity";

export interface AgentRuntimeNotificationSession {
  readonly title: string | null;
  readonly archived: boolean;
  /** Nodex holds a Wait that will wake the chat, so a Run that ends meanwhile does not end its work. */
  readonly holdsWait: boolean;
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
   * The chat's Agent stopped: it rises to the top of its person's open chats and turns unread
   * unless they already have it in view. One they snoozed or settled comes back only when it needs
   * them. A side chat's reply they see in neither chat also turns its source chat unread, so that
   * chat's row leads back to it.
   */
  readonly recordAttention: (
    sessionId: string,
    attention: ProjectSessionAttention,
  ) => Effect.Effect<ProjectSessionAttentionResult, unknown>;
  readonly readAutomationNotificationPolicy?: (
    messageId: string,
    sessionId: string,
    startedAt: string | null,
  ) => Effect.Effect<AutomationTurnPolicy | null, unknown>;
  /** Desktop notifications and phone pushes each apply their own settings and presence. */
  readonly publish: (event: CodexThreadNotificationEvent) => void;
}

/**
 * How a Session's notification names its chat. A side chat opens as a tab of its source Session,
 * never as a Scene of its own, so it has nowhere to open while that source cannot be opened.
 */
export const sessionNotificationConversation = (
  sessionId: string,
  rootThreadId: string,
  session: AgentRuntimeNotificationSession,
): { readonly conversation: CodexNotificationConversationFacts; readonly opens: boolean } => {
  const source = session.sideChatSource;
  const parentNavigationPath = source?.rootThreadId
    ? sessionNavigationPath(source.sessionId, source.rootThreadId)
    : null;
  return {
    conversation: {
      conversationId: rootThreadId,
      title: session.title,
      threadSource: null,
      parentThreadId: null,
      source: null,
      sideConversationParentNavigationPath: parentNavigationPath,
      runtimeSessionId: sessionId,
    },
    opens: !source || parentNavigationPath !== null,
  };
};

/**
 * Hands a stopped chat to its person: it rises in their chat list and turns unread unless they have
 * it in view. A side chat they see in neither chat turns its source unread. Needing them gives the
 * moment it did, which also brings back a chat they snoozed or settled; without one, such a chat
 * stays where they put it, and the result says so. A request from a side chat is only asked through
 * its source, whose own conversation has nothing new.
 */
export const returnToPerson = (
  ports: Pick<AgentRuntimeSessionNotificationOptions, "isSeen" | "recordAttention">,
  chat: {
    readonly sessionId: string;
    readonly rootThreadId: string;
    readonly session: AgentRuntimeNotificationSession;
  },
  { askedAt, fromSideChat }: Pick<ProjectSessionAttention, "askedAt" | "fromSideChat">,
) => {
  const source = chat.session.sideChatSource;
  return ports.recordAttention(chat.sessionId, {
    seen: ports.isSeen({ rootThreadId: chat.rootThreadId, sessionId: chat.sessionId }),
    askedAt,
    sourceSeen: source?.rootThreadId
      ? ports.isSeen({ rootThreadId: source.rootThreadId, sessionId: source.sessionId })
      : false,
    fromSideChat,
  });
};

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

/** What the chat itself is doing, apart from a side chat that asks through it. */
const ownStatusOf = (activity: SessionActivity | null) => activity?.ownStatus ?? activity?.status;

/**
 * Turns Session activity transitions into attention and desktop notifications. A foreground
 * Run ending (including automatic wake Runs) or a new attention request raises the shared
 * notification owner with native conversation copy. Completions that ask for attention and
 * new requests bring the Session back to its person, unread when they do not have it in view. A
 * Run that ends while the chat goes on, through background work, a Wait or a queued follow-up,
 * neither notifies nor brings it back: whatever carries the chat on tells its person when it ends.
 * A Session they snoozed or settled comes back, and notifies, only when it needs them: a request,
 * a reply that ends with a question, a failure, an Automation's report, or a Run that stopped on
 * bad news. An Agent that reads CI failed and merely says so has not asked, so Nodex brings the
 * chat back for it.
 * User attention replaces completion while the Session waits, including questions revealed at
 * turn end. A side chat's attention surfaces through its source Session, whose own Runs still end
 * as they would without it. A side chat's completion keeps its own conversation and copy but opens
 * its tab inside the source Session, turns the source unread when neither chat is in view, and does
 * not notify when that source cannot be opened.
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
      const ownStatus = ownStatusOf(after);
      const turnCompleted = status && endedRun && ownStatus !== "waiting";
      if (!turnCompleted && !attentionStarted && status !== "failed") return;
      const session = yield* options.readSession(sessionId);
      if (!session) return;
      // A side chat's questions and approvals come back through its source Session.
      if (session.sideChatSource && !turnCompleted) return;
      const { conversation, opens } = sessionNotificationConversation(
        sessionId,
        rootThreadId,
        session,
      );
      // Background work, a Wait, or a queued follow-up carries the chat on without its person. A
      // follow-up that starts after an interruption does not hide the interruption.
      const continues =
        status !== null &&
        chatContinues(
          ownStatus === "running" && status === "interrupted" ? null : ownStatus,
          session.holdsWait,
        );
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
      // A failure the chat goes on from is not yet its person's move.
      const failed = status === "failed" && !policy && !continues;
      let reported = false;
      let asks = false;
      if (turnCompleted) {
        const reply = yield* finalReply(transition, settledOutcome);
        const heartbeatAssistantMessage = parseCodexHeartbeatAssistantMessage(reply);
        asks = status === "completed" && replyEndsWithQuestion(reply);
        reported =
          policy && !policy.heartbeat
            ? policy.report !== null
            : heartbeatAssistantMessage?.decision === "NOTIFY";
        completion = {
          type: "turn-completed",
          hostId: DEFAULT_CODEX_HOST_ID,
          conversation,
          turnId: endedRun.runId,
          status,
          lastAgentMessage: reply,
          heartbeatAssistantMessage,
          automationNotificationDecision: automationNotificationDecision(
            policy?.policy,
            status,
            reported,
          ),
          hasPendingContinuation: continues,
          setAside: false,
        };
      }
      const ended = failed || (completion !== null && turnReturnsToPerson(completion));
      if ((attentionStarted || ended) && !session.archived) {
        const needed =
          failed ||
          (ended &&
            (reported ||
              asks ||
              (status === "completed" && settledOutcome?.lastNoticeFailed === true)));
        const endedAt = Date.parse(settledOutcome?.completedAt ?? "");
        const askedAt = Math.max(
          attentionStarted && Number.isFinite(requestAt) ? requestAt : -Infinity,
          needed && Number.isFinite(endedAt) ? endedAt : -Infinity,
        );
        const { staysSetAside } = yield* returnToPerson(
          options,
          { sessionId, rootThreadId, session },
          {
            askedAt:
              attentionStarted || needed ? (Number.isFinite(askedAt) ? askedAt : observedAt) : null,
            fromSideChat: !ended && ownStatus !== "waiting",
          },
        );
        if (completion) completion = { ...completion, setAside: staysSetAside };
      }
      if (!opens) return;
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
