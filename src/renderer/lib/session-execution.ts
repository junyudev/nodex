import { defineMessages, getIntl, type IntlShape } from "@/lib/i18n";
import { isCodexAgentBackendBinding, type AgentBackendBinding } from "../../shared/agent-backend";
import type { AgentRuntimeSessionActivity } from "../../shared/agent-runtime-api";
import type { ThreadExecutionLocationView } from "../../shared/codex-thread-handoff";
import type { CodexThreadSummary } from "../../shared/types";

/** The Session facts that decide which execution owner a surface addresses. */
export interface SessionExecutionSource {
  readonly id: string;
  readonly projectId: string | null;
  readonly displayTitle: string;
  readonly archived: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly thread: {
    readonly threadId: string;
    readonly executionHostId: string;
    readonly backendBinding: AgentBackendBinding;
    readonly parentThreadId?: string | null;
    readonly cwd?: string | null;
    readonly managedWorktreePath?: string | null;
  } | null;
  readonly executionRef?: { readonly runtimeId: string; readonly threadId: string } | null;
}

export interface SessionExecutionLocation {
  readonly cwd: string | null;
  readonly managedWorktreePath: string | null;
}

/**
 * One classification for every Session surface. A Runtime-bound Session executes through its
 * immutable root Thread; a native Session keeps its imported or remote Thread; an unstarted
 * Session has no conversation yet. Live status and Runtime location are read separately.
 */
export type SessionExecution =
  | { readonly kind: "unstarted"; readonly sessionId: string }
  | {
      readonly kind: "runtime";
      readonly sessionId: string;
      readonly runtimeId: string;
      readonly rootThreadId: string;
    }
  | {
      readonly kind: "native";
      readonly sessionId: string;
      readonly rootThreadId: string;
      readonly hostId: string;
      readonly backendBinding: AgentBackendBinding;
      readonly parentThreadId: string | null;
      readonly location: SessionExecutionLocation;
    };

export function resolveSessionExecution(session: SessionExecutionSource): SessionExecution {
  if (session.executionRef)
    return {
      kind: "runtime",
      sessionId: session.id,
      runtimeId: session.executionRef.runtimeId,
      rootThreadId: session.executionRef.threadId,
    };
  if (session.thread)
    return {
      kind: "native",
      sessionId: session.id,
      rootThreadId: session.thread.threadId,
      hostId: session.thread.executionHostId,
      backendBinding: session.thread.backendBinding,
      parentThreadId: session.thread.parentThreadId ?? null,
      location: {
        cwd: normalizePath(session.thread.cwd),
        managedWorktreePath: normalizePath(session.thread.managedWorktreePath),
      },
    };
  return { kind: "unstarted", sessionId: session.id };
}

/** The root Thread every conversation-scoped surface addresses, or null before launch. */
export function sessionExecutionThreadId(session: SessionExecutionSource | null): string | null {
  if (!session) return null;
  const execution = resolveSessionExecution(session);
  return execution.kind === "unstarted" ? null : execution.rootThreadId;
}

export type SessionForkAvailability =
  | {
      readonly available: true;
      readonly source: { readonly sessionId: string; readonly threadId: string };
    }
  | { readonly available: false; readonly reason: string };

/** Forks stay with the Session's execution owner; imported local history is passive. */
export function resolveSessionForkAvailability(
  execution: SessionExecution,
): SessionForkAvailability {
  if (
    execution.kind === "runtime" ||
    (execution.kind === "native" &&
      execution.hostId !== "local" &&
      isCodexAgentBackendBinding(execution.backendBinding))
  )
    return {
      available: true,
      source: { sessionId: execution.sessionId, threadId: execution.rootThreadId },
    };
  return {
    available: false,
    reason:
      execution.kind === "unstarted"
        ? getIntl().formatMessage({
            id: "lib.sessionExecution.sendBeforeFork",
            defaultMessage: "Send a message before forking this chat.",
          })
        : getIntl().formatMessage({
            id: "lib.sessionExecution.missingExecutionOwner",
            defaultMessage:
              "This imported conversation has no execution owner. Open a new chat to continue.",
          }),
  };
}

/** Runtime-bound Sessions read live status and location from their execution owner. */
export function runtimeSessionTarget(
  session: Pick<SessionExecutionSource, "id" | "executionRef"> | null | undefined,
): { readonly sessionId: string; readonly rootThreadId: string } | null {
  return session?.executionRef
    ? { sessionId: session.id, rootThreadId: session.executionRef.threadId }
    : null;
}

/** Summary, Review, find and chat commands require a conversation, not a particular owner. */
export function hasSessionConversation(session: SessionExecutionSource | null): boolean {
  return sessionExecutionThreadId(session) !== null;
}

export function runtimeExecutionLocation(
  location: ThreadExecutionLocationView,
): SessionExecutionLocation {
  return {
    cwd: normalizePath(location.cwd),
    managedWorktreePath: normalizePath(location.managedWorktreePath),
  };
}

/** Native location is Core metadata; Runtime location is read from its execution owner. */
export function resolveSessionExecutionLocation(
  execution: SessionExecution,
  runtimeLocation: ThreadExecutionLocationView | null | undefined,
): SessionExecutionLocation | null {
  if (execution.kind === "native") return execution.location;
  if (execution.kind === "runtime" && runtimeLocation)
    return runtimeExecutionLocation(runtimeLocation);
  return null;
}

export type SessionMarkdownExport =
  | {
      readonly kind: "runtime";
      readonly target: { readonly sessionId: string; readonly threadId: string };
    }
  | {
      readonly kind: "native";
      readonly conversationId: string;
      readonly executionHostId: string;
      readonly parentConversationId: string | null;
    };

/** Runtime chats export through paged Runtime reads; native export remains Codex-only. */
export function resolveSessionMarkdownExport(
  execution: SessionExecution,
): SessionMarkdownExport | null {
  if (execution.kind === "runtime")
    return {
      kind: "runtime",
      target: { sessionId: execution.sessionId, threadId: execution.rootThreadId },
    };
  if (execution.kind === "native" && isCodexAgentBackendBinding(execution.backendBinding))
    return {
      kind: "native",
      conversationId: execution.rootThreadId,
      executionHostId: execution.hostId,
      parentConversationId: execution.parentThreadId,
    };
  return null;
}

export type SessionProjectMove =
  | { readonly kind: "runtime"; readonly sessionId: string }
  | { readonly kind: "codex-thread"; readonly threadId: string };

/**
 * Runtime Sessions and unstarted chats move their product placement, keeping any root; native
 * Codex Threads move through the sidebar Thread owner. Other native history stays in place. Only
 * the chat's owner or a Space Owner moves a chat every Member shares; Core decides which.
 */
export function resolveSessionProjectMove(
  session: SessionExecutionSource & { readonly canManage: boolean },
): SessionProjectMove | null {
  if (!session.canManage) return null;
  const execution = resolveSessionExecution(session);
  if (execution.kind === "runtime" || execution.kind === "unstarted")
    return { kind: "runtime", sessionId: execution.sessionId };
  if (execution.kind === "native" && isCodexAgentBackendBinding(execution.backendBinding))
    return { kind: "codex-thread", threadId: execution.rootThreadId };
  return null;
}

export type SessionPageSendTarget =
  /** The Session already has a conversation; sending adds a message to it. */
  | { readonly kind: "thread"; readonly thread: CodexThreadSummary }
  /** The unstarted Session in this Page's Project launches with the Page linked. */
  | { readonly kind: "launch" }
  | { readonly kind: "none" };

/**
 * A bound Runtime Session is always an existing-conversation target: launching it again would
 * be rejected after side effects. Native Threads keep their Core projection.
 */
export function resolveSessionPageSendTarget(
  session: SessionExecutionSource,
  launchProjectId: string | null,
  nativeThread: CodexThreadSummary | null,
): SessionPageSendTarget {
  const execution = resolveSessionExecution(session);
  if (execution.kind === "runtime")
    return { kind: "thread", thread: runtimeSessionThreadSummary(session, execution.rootThreadId) };
  if (execution.kind === "native")
    return nativeThread ? { kind: "thread", thread: nativeThread } : { kind: "none" };
  return session.projectId === launchProjectId ? { kind: "launch" } : { kind: "none" };
}

/** A metadata-only thread descriptor for editor targets; it carries no execution status. */
export function runtimeSessionThreadSummary(
  session: SessionExecutionSource,
  rootThreadId: string,
): CodexThreadSummary {
  return {
    threadId: rootThreadId,
    projectId: session.projectId,
    executionHostId: "local",
    source: null,
    threadName: session.displayTitle,
    threadPreview: "",
    cwd: null,
    statusType: "notLoaded",
    statusActiveFlags: [],
    archived: session.archived,
    createdAt: Date.parse(session.createdAt) || 0,
    updatedAt: Date.parse(session.updatedAt) || 0,
    linkedAt: session.createdAt,
  };
}

export type SessionLiveIndicator = "running" | "waiting" | "approval" | "background";

/** Runtime activity is the only live-status source for Runtime Sessions; idle is absent. */
export function runtimeSessionLiveIndicator(
  activity:
    | (Pick<AgentRuntimeSessionActivity, "status"> &
        Partial<Pick<AgentRuntimeSessionActivity, "activeFlags">>)
    | null
    | undefined,
): SessionLiveIndicator | null {
  if (activity?.status === "queued") return null;
  return activity?.activeFlags?.includes("waitingOnApproval")
    ? "approval"
    : (activity?.status ?? null);
}

/**
 * The chats whose side chats are at work. A side chat has no row of its own, so the chat it
 * belongs to shows that work, quieter than its own and without changing its status: the side
 * chat's questions already wait on that chat, and a queued one shows as idle there too.
 */
export function sideChatWorkingSources(
  activities: ReadonlyMap<
    string,
    { readonly status: string; readonly sideChatSourceSessionId?: string | undefined }
  >,
): ReadonlySet<string> {
  const sources = new Set<string>();
  for (const activity of activities.values())
    if (
      activity.sideChatSourceSessionId &&
      (activity.status === "running" || activity.status === "background")
    )
      sources.add(activity.sideChatSourceSessionId);
  return sources;
}

/**
 * A chat's live glyph where only live states fit, such as a Page's chat glyph or a chat picker: a
 * side chat at work reads as the chat's own quieter, background work.
 */
export function chatLiveIndicator(
  own: SessionLiveIndicator | null,
  sideChatWorking: boolean,
): SessionLiveIndicator | null {
  return own ?? (sideChatWorking ? "background" : null);
}

/**
 * What the agent said it would do in the Run it is working on. A readback belongs to one Run, so
 * an earlier Run's never stands for the current one.
 */
export function activeRunReadback(
  activity: Pick<AgentRuntimeSessionActivity, "activeRunId" | "readback"> | null | undefined,
): string | null {
  const readback = activity?.readback;
  return readback && readback.runId === activity.activeRunId ? readback.text : null;
}

export const SESSION_LIVE_INDICATOR_MESSAGES = defineMessages({
  running: { id: "lib.sessionExecution.running", defaultMessage: "Running" },
  waiting: { id: "lib.sessionExecution.waiting", defaultMessage: "Waiting for you" },
  approval: { id: "lib.sessionExecution.approval", defaultMessage: "Needs approval" },
  background: {
    id: "lib.sessionExecution.background",
    defaultMessage: "Working in background",
  },
});

const SIDE_CHAT_WORKING_MESSAGE = defineMessages({
  label: { id: "lib.sessionExecution.sideChatWorking", defaultMessage: "Side chat working" },
});

/** Names a chat's glyph while only one of its side chats is at work. */
export function sideChatWorkingLabel(intl: IntlShape = getIntl()): string {
  return intl.formatMessage(SIDE_CHAT_WORKING_MESSAGE.label);
}

export function sessionLiveIndicatorLabel(
  indicator: SessionLiveIndicator,
  intl: IntlShape = getIntl(),
): string {
  return intl.formatMessage(SESSION_LIVE_INDICATOR_MESSAGES[indicator]);
}

export const SESSION_LIVE_INDICATOR_LABELS: Readonly<Record<SessionLiveIndicator, string>> = {
  get running() {
    return sessionLiveIndicatorLabel("running");
  },
  get waiting() {
    return sessionLiveIndicatorLabel("waiting");
  },
  get approval() {
    return sessionLiveIndicatorLabel("approval");
  },
  get background() {
    return sessionLiveIndicatorLabel("background");
  },
};

function normalizePath(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}
