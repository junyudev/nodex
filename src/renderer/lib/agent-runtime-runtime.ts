import { AGENT_RUNTIME_READER_WAITING_LIMIT } from "../../shared/agent-runtime-api";
import type {
  AgentRuntimeConversation,
  AgentRuntimeControlInput,
  AgentRuntimeInspection,
  AgentRuntimeOverviewInput,
  AgentRuntimeUsageInput,
  AgentRuntimeLaunchRequest,
  AgentRuntimeLaunchResult,
  AgentRuntimeSessionTarget,
  AgentRuntimeMessageInput,
  AgentRuntimePrewarmInput,
  AgentRuntimeGoalInput,
  AgentRuntimeStopInput,
  AgentRuntimeContinueNowInput,
  AgentRuntimeResponseInput,
  AgentRuntimeModeInput,
  AgentRuntimeSubagentDelegationInput,
  AgentRuntimeClearContextInput,
  AgentRuntimeCompactInput,
  AgentRuntimeRewriteMessageInput,
  AgentRuntimeTaskStopInput,
  AgentRuntimeBackgroundStopInput,
  AgentRuntimeBackgroundOutputInput,
  AgentRuntimeBackgroundOutput,
  AgentRuntimeTaskCancelInput,
  AgentRuntimePreparationRetryInput,
  AgentRuntimeWorkspaceMissingRetryInput,
  AgentRuntimeQueueInput,
  AgentRuntimeMergeBackInput,
  AgentRuntimeForkInput,
  AgentRuntimeForkResult,
  AgentRuntimeSideChatCreateInput,
  AgentRuntimeDeletionImpact,
  AgentRuntimeSideChatDeleteInput,
  AgentRuntimeSideChatPromoteInput,
  AgentRuntimeHistoryInput,
  AgentRuntimeNativeChildWork,
  AgentRuntimeWorkflowRun,
  AgentRuntimeWorkflowRunTarget,
  AgentRuntimeNativeChildWorkTarget,
  AgentRuntimeQueueReadInput,
  AgentRuntimeQueuePage,
  AgentRuntimeRunInput,
  AgentRuntimePromptIndex,
  AgentRuntimeRunMessage,
  AgentRuntimeQueuedPreview,
  AgentRuntimeItemInput,
  AgentRuntimeAttachmentInput,
  AgentRuntimeSessionEvent,
  AgentRuntimeObserveInput,
  AgentRuntimeSessionActivitySnapshot,
  AgentRuntimeSessionMoveInput,
  AgentRuntimeConnectionState,
  SubscriptionUsageSnapshot,
  AgentRuntimeIpcApi,
} from "../../shared/agent-runtime-api";
import type { AgentUsage } from "../../shared/agent-usage";
import { isRemoteSpace } from "./renderer-space";
import { observeHostSession } from "./host-session-observation";
import type {
  AgentHistoryPage,
  AgentRuntimeOperations,
  AgentTurnItem,
} from "@nodex/agent-runtime/contracts";
import type { ConversationIdentity } from "../../shared/conversation-identity";
import { createUuidV7 } from "../../shared/uuid-v7";
import {
  defineRendererCommand,
  invokePlainCommand,
  invokeRendererControl,
  invokeRendererQuery,
} from "./renderer-command";
import { resolveRendererTransport } from "./renderer-transport";
import {
  createAgentRuntimeReader,
  type AgentRuntimeReader,
  type AgentRuntimeReadOptions,
} from "./agent-runtime-reader";
import {
  createAgentRuntimeDirectReads,
  type AgentRuntimeDirectReadOptions,
} from "./agent-runtime-direct-reads";

const launch = defineRendererCommand({
  key: "agent_runtime.session.launch",
  channel: "agent-runtime:session:launch",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "pending_operation" },
  trace: { scopeKind: "session" },
});
const message = defineRendererCommand({
  key: "agent_runtime.session.message",
  channel: "agent-runtime:session:message",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "pending_operation" },
  trace: { scopeKind: "session" },
});
const queueMessage = defineRendererCommand({
  key: "agent_runtime.session.queue_message",
  channel: "agent-runtime:session:queue-message",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "pending_operation" },
  trace: { scopeKind: "session" },
});
const queue = defineRendererCommand({
  key: "agent_runtime.session.queue",
  channel: "agent-runtime:session:queue",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const fork = defineRendererCommand({
  key: "agent_runtime.session.fork",
  channel: "agent-runtime:session:fork",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const mergeBack = defineRendererCommand({
  key: "agent_runtime.session.merge_back",
  channel: "agent-runtime:session:merge-back",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const createSideChat = defineRendererCommand({
  key: "agent_runtime.session.create_side_chat",
  channel: "agent-runtime:session:create-side-chat",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const deleteSideChat = defineRendererCommand({
  key: "agent_runtime.session.delete_side_chat",
  channel: "agent-runtime:session:delete-side-chat",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const promoteSideChat = defineRendererCommand({
  key: "agent_runtime.session.promote_side_chat",
  channel: "agent-runtime:session:promote-side-chat",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const goal = defineRendererCommand({
  key: "agent_runtime.session.goal",
  channel: "agent-runtime:session:goal",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const stop = defineRendererCommand({
  key: "agent_runtime.session.stop",
  channel: "agent-runtime:session:stop",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const continueNow = defineRendererCommand({
  key: "agent_runtime.session.continue_now",
  channel: "agent-runtime:session:continue-now",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const respond = defineRendererCommand({
  key: "agent_runtime.session.respond",
  channel: "agent-runtime:session:respond",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const setModes = defineRendererCommand({
  key: "agent_runtime.session.modes",
  channel: "agent-runtime:session:set-modes",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const setSubagentDelegation = defineRendererCommand({
  key: "agent_runtime.session.subagent_delegation",
  channel: "agent-runtime:session:set-subagent-delegation",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const compact = defineRendererCommand({
  key: "agent_runtime.session.compact",
  channel: "agent-runtime:session:compact",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const clearContext = defineRendererCommand({
  key: "agent_runtime.session.clear_context",
  channel: "agent-runtime:session:clear-context",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const rewriteMessage = defineRendererCommand({
  key: "agent_runtime.session.rewrite_message",
  channel: "agent-runtime:session:rewrite-message",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const stopTask = defineRendererCommand({
  key: "agent_runtime.session.stop_task",
  channel: "agent-runtime:session:stop-task",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const stopBackground = defineRendererCommand({
  key: "agent_runtime.session.stop_background",
  channel: "agent-runtime:session:stop-background",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const cancelTask = defineRendererCommand({
  key: "agent_runtime.session.cancel_task",
  channel: "agent-runtime:session:cancel-task",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});

const retryPreparation = defineRendererCommand({
  key: "agent_runtime.session.retry_preparation",
  channel: "agent-runtime:session:retry-preparation",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});

const retryWorkspaceMissingRun = defineRendererCommand({
  key: "agent_runtime.session.retry_workspace_missing_run",
  channel: "agent-runtime:session:retry-workspace-missing-run",
  authority: "external",
  owner: "AgentRuntimeConversationOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});

const moveSession = defineRendererCommand({
  key: "agent_runtime.session.move",
  channel: "agent-runtime:session:move",
  authority: "main",
  owner: "WorkbenchSidebarController",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});

const updateProvider = defineRendererCommand({
  key: "agent_runtime.providers.update",
  channel: "agent-runtime:providers:update",
  authority: "external",
  owner: "AgentUpdate",
  protocol: { kind: "returned_value" },
});

const logoutClaude = defineRendererCommand({
  key: "agent_runtime.subscription_usage.logout_claude",
  channel: "agent-runtime:subscription-usage:logout-claude",
  authority: "external",
  owner: "AgentRuntimeSubscriptionUsage",
  protocol: { kind: "returned_value" },
});

const messageChangeListeners = new Set<(sessionId: string) => void>();

/**
 * Tells this window's followers once a chat accepted a message, a queue change or its launch,
 * without letting a follower change the command's own result. Other windows learn of the work
 * that follows through Session activity.
 */
function changingMessages<T>(sessionId: string, command: Promise<T>): Promise<T> {
  return command.then((result) => {
    for (const listener of messageChangeListeners) queueMicrotask(() => listener(sessionId));
    return result;
  });
}

/** Chats whose messages this window just changed: a send, a queue change or a launch. */
export function subscribeAgentRuntimeMessageChanges(
  listener: (sessionId: string) => void,
): () => void {
  messageChangeListeners.add(listener);
  return () => {
    messageChangeListeners.delete(listener);
  };
}

export interface AgentRuntimeRendererTransport {
  readonly restart: (input: { readonly generation: string }) => Promise<void>;
  readonly launch: (input: AgentRuntimeLaunchRequest) => Promise<AgentRuntimeLaunchResult>;
  readonly prewarm: (input: AgentRuntimePrewarmInput) => Promise<void>;
  readonly read: (
    target: AgentRuntimeSessionTarget,
    options?: AgentRuntimeReadOptions,
  ) => Promise<AgentRuntimeConversation>;
  readonly control: (
    target: AgentRuntimeControlInput,
    options?: AgentRuntimeReadOptions,
  ) => Promise<AgentRuntimeConversation>;
  readonly inspect: (target: AgentRuntimeSessionTarget) => Promise<AgentRuntimeInspection>;
  /** Names any execution Thread, root or delegated, with its Session and current Agent. */
  readonly identify: (threadId: string) => Promise<ConversationIdentity | null>;
  readonly overview: (
    input: AgentRuntimeOverviewInput,
  ) => Promise<AgentRuntimeOperations["tasks.overview"]["output"]>;
  readonly usage: (input: AgentRuntimeUsageInput) => Promise<AgentUsage>;
  readonly deletionImpact: (input: {
    readonly sessionIds: readonly string[];
  }) => Promise<readonly AgentRuntimeDeletionImpact[]>;
  readonly message: (
    input: AgentRuntimeMessageInput,
  ) => Promise<AgentRuntimeIpcApi["agent-runtime:session:message"]["result"]>;
  readonly queueMessage: (
    input: AgentRuntimeMessageInput,
  ) => Promise<AgentRuntimeIpcApi["agent-runtime:session:queue-message"]["result"]>;
  readonly queue: (
    input: AgentRuntimeQueueInput,
  ) => Promise<AgentRuntimeIpcApi["agent-runtime:session:queue"]["result"]>;
  readonly fork: (input: AgentRuntimeForkInput) => Promise<AgentRuntimeForkResult>;
  readonly mergeBack: (input: AgentRuntimeMergeBackInput) => Promise<AgentRuntimeLaunchResult>;
  readonly createSideChat: (
    input: AgentRuntimeSideChatCreateInput,
  ) => Promise<AgentRuntimeLaunchResult>;
  readonly deleteSideChat: (
    input: AgentRuntimeSideChatDeleteInput,
  ) => Promise<{ readonly deleted: boolean }>;
  readonly promoteSideChat: (
    input: AgentRuntimeSideChatPromoteInput,
  ) => Promise<{ readonly promoted: boolean }>;
  readonly goal: (input: AgentRuntimeGoalInput) => Promise<{ readonly changed: boolean }>;
  readonly stop: (input: AgentRuntimeStopInput) => Promise<{ readonly stopped: boolean }>;
  /** Tries a reply waiting out a usage limit now instead of at the reset. */
  readonly continueNow: (
    input: AgentRuntimeContinueNowInput,
  ) => Promise<{ readonly continued: boolean }>;
  readonly respond: (input: AgentRuntimeResponseInput) => Promise<{ readonly sequence: number }>;
  readonly setModes: (input: AgentRuntimeModeInput) => Promise<{ readonly changed: boolean }>;
  /** The conversation's choice for its subagents; null follows Settings. */
  readonly delegation: (
    target: AgentRuntimeSessionTarget,
  ) => Promise<AgentRuntimeIpcApi["agent-runtime:session:delegation"]["result"]>;
  readonly setSubagentDelegation: (
    input: AgentRuntimeSubagentDelegationInput,
  ) => Promise<{ readonly changed: boolean }>;
  readonly compact: (
    input: AgentRuntimeCompactInput,
  ) => Promise<AgentRuntimeOperations["thread.compact"]["output"]>;
  readonly clearContext: (
    input: AgentRuntimeClearContextInput,
  ) => Promise<{ readonly cleared: true }>;
  readonly rewriteMessage: (
    input: AgentRuntimeRewriteMessageInput,
  ) => Promise<{ readonly sequence: number; readonly sideChatTitle?: string }>;
  readonly stopTask: (input: AgentRuntimeTaskStopInput) => Promise<{ readonly sequence: number }>;
  readonly stopBackground: (
    input: AgentRuntimeBackgroundStopInput,
  ) => Promise<{ readonly stopping: readonly string[] }>;
  readonly backgroundOutput: (
    input: AgentRuntimeBackgroundOutputInput,
  ) => Promise<AgentRuntimeBackgroundOutput | null>;
  readonly cancelTask: (
    input: AgentRuntimeTaskCancelInput,
  ) => Promise<{ readonly taskId: string; readonly status: string }>;
  readonly retryPreparation: (
    input: AgentRuntimePreparationRetryInput,
  ) => Promise<{ readonly retried: true }>;
  readonly retryWorkspaceMissingRun: (
    input: AgentRuntimeWorkspaceMissingRetryInput,
  ) => Promise<void>;
  readonly moveSession: (
    input: AgentRuntimeSessionMoveInput,
  ) => Promise<{ readonly sessionId: string; readonly projectId: string | null }>;
  readonly composerSkills: (
    input: AgentRuntimeIpcApi["agent-runtime:providers:composer-skills"]["args"][0],
  ) => Promise<AgentRuntimeIpcApi["agent-runtime:providers:composer-skills"]["result"]>;
  readonly catalog: (
    input?: AgentRuntimeOperations["providers.read"]["input"],
  ) => Promise<AgentRuntimeOperations["providers.read"]["output"]>;
  /** What Nodex already knows about providers; never starts execution. */
  readonly knownCatalog: () => Promise<AgentRuntimeOperations["providers.read"]["output"] | null>;
  readonly readWindowsSandbox: (
    input: AgentRuntimeOperations["providers.windows-sandbox.read"]["input"],
  ) => Promise<AgentRuntimeOperations["providers.windows-sandbox.read"]["output"]>;
  readonly setupWindowsSandbox: (
    input: AgentRuntimeOperations["providers.windows-sandbox.setup"]["input"],
  ) => Promise<AgentRuntimeOperations["providers.windows-sandbox.setup"]["output"]>;
  readonly cancelWindowsSandbox: (
    input: AgentRuntimeOperations["providers.windows-sandbox.cancel"]["input"],
  ) => Promise<AgentRuntimeOperations["providers.windows-sandbox.cancel"]["output"]>;
  /** Updates the installation this Agent runs on; answers the version it reports afterwards. */
  readonly updateProvider: (
    input: AgentRuntimeOperations["providers.update"]["input"],
  ) => Promise<AgentRuntimeOperations["providers.update"]["output"]>;
  /** Main's one subscription usage snapshot, shared by every window. */
  readonly subscriptionUsage: () => Promise<SubscriptionUsageSnapshot>;
  /** Reads subscription usage again now, unless it was read moments ago. */
  readonly refreshSubscriptionUsage: () => Promise<SubscriptionUsageSnapshot>;
  /** Signs the named Claude Agents out of Claude Code. */
  readonly logoutClaude: (instanceIds: readonly string[]) => Promise<SubscriptionUsageSnapshot>;
  readonly workflowRun: (
    input: AgentRuntimeWorkflowRunTarget,
  ) => Promise<AgentRuntimeWorkflowRun | null>;
  readonly nativeChildWork: (
    input: AgentRuntimeNativeChildWorkTarget,
  ) => Promise<AgentRuntimeNativeChildWork>;
  readonly history: (input: AgentRuntimeHistoryInput) => Promise<AgentHistoryPage>;
  readonly promptTurns: (
    input: import("../../shared/prompt-turn").PromptTurnsInput,
  ) => Promise<import("../../shared/prompt-turn").PromptTurnsOutput>;
  readonly promptIndex: (input: AgentRuntimeSessionTarget) => Promise<AgentRuntimePromptIndex>;
  readonly readQueuePage: (
    input: AgentRuntimeQueueReadInput,
    options?: AgentRuntimeReadOptions,
  ) => Promise<AgentRuntimeQueuePage>;
  readonly readQueuedPreview: (
    input: AgentRuntimeRunInput,
    options?: AgentRuntimeReadOptions,
  ) => Promise<AgentRuntimeQueuedPreview>;
  readonly readRunMessage: (input: AgentRuntimeRunInput) => Promise<AgentRuntimeRunMessage>;
  readonly item: (input: AgentRuntimeItemInput) => Promise<AgentTurnItem | null>;
  readonly attachment: (
    input: AgentRuntimeAttachmentInput,
  ) => Promise<AgentRuntimeOperations["thread.attachment"]["output"]>;
  readonly activity: () => Promise<AgentRuntimeSessionActivitySnapshot>;
  readonly connection: () => Promise<AgentRuntimeConnectionState>;
  readonly subscribe: (
    input: AgentRuntimeSessionTarget &
      Pick<AgentRuntimeObserveInput, "afterSequence" | "eventTypes" | "subagentTree" | "delivery">,
    listener: (event: AgentRuntimeSessionEvent) => void,
    options?: AgentRuntimeReadOptions,
  ) => Promise<() => void>;
}

let bindingOf: AgentRuntimeDirectReadOptions["bindingOf"] = () => null;

/**
 * Lets this window's chat lists name each chat's root and Project for reads that do not pass through the
 * Host, which otherwise supplies it. Unknown chats read through the Host.
 */
export function resolveAgentRuntimeBindings(
  resolver: AgentRuntimeDirectReadOptions["bindingOf"],
): () => void {
  bindingOf = resolver;
  return () => {
    if (bindingOf === resolver) bindingOf = () => null;
  };
}

let windowReader: AgentRuntimeReader | null | undefined;

/** This personal-Space window's reader, connected on first use; null when it has none. */
function agentRuntimeReader(): AgentRuntimeReader | null {
  if (windowReader !== undefined) return windowReader;
  if (isRemoteSpace() || typeof WebSocket === "undefined") return (windowReader = null);
  const transport = resolveRendererTransport();
  const reader = createAgentRuntimeReader({
    grant: () => invokeRendererQuery("agent-runtime:reader:grant"),
    waiting: (reads) =>
      void invokeRendererControl("agent-runtime:reader:waiting", {
        reads: reads.slice(0, AGENT_RUNTIME_READER_WAITING_LIMIT),
      }).catch(() => {}),
  });
  // A Runtime process that ends takes its connection with it; the next read follows the new one.
  transport.subscribeAgentRuntimeConnectionChanges?.((state) =>
    reader.follow("generation" in state ? (state.generation ?? null) : null),
  );
  return (windowReader = reader);
}

const directReads = createAgentRuntimeDirectReads({
  reader: agentRuntimeReader,
  bindingOf: (sessionId) => bindingOf(sessionId),
});

/** Typed Session operations; renderer consumers never dispatch engine commands directly. */
export const agentRuntimeRuntime: AgentRuntimeRendererTransport = {
  restart: (input) => invokeRendererControl("agent-runtime:restart", input),
  launch: (input) => changingMessages(input.sessionId, invokePlainCommand(launch, input)),
  prewarm: (input) => invokeRendererControl("agent-runtime:session:prewarm", input),
  read: async (input, options) =>
    (await directReads.read(input, options?.background === true)) ??
    invokeRendererQuery("agent-runtime:session:read", input),
  control: async (input, options) =>
    (await directReads.control(input, options?.background === true)) ??
    invokeRendererQuery("agent-runtime:session:control", input),
  inspect: (input) => invokeRendererQuery("agent-runtime:session:inspect", input),
  identify: (threadId) => invokeRendererQuery("agent-runtime:thread:identity", { threadId }),
  overview: (input) => invokeRendererQuery("agent-runtime:session:overview", input),
  usage: (input) => invokeRendererQuery("agent-runtime:session:usage", input),
  deletionImpact: (input) => invokeRendererQuery("agent-runtime:sessions:deletion-impact", input),
  message: (input) => changingMessages(input.sessionId, invokePlainCommand(message, input)),
  queueMessage: (input) =>
    changingMessages(input.sessionId, invokePlainCommand(queueMessage, input)),
  queue: (input) => changingMessages(input.sessionId, invokePlainCommand(queue, input)),
  fork: (input) => invokePlainCommand(fork, input),
  mergeBack: (input) => invokePlainCommand(mergeBack, input),
  createSideChat: (input) => invokePlainCommand(createSideChat, input),
  deleteSideChat: (input) => invokePlainCommand(deleteSideChat, input),
  promoteSideChat: (input) => invokePlainCommand(promoteSideChat, input),
  goal: (input) => invokePlainCommand(goal, input),
  stop: (input) => invokePlainCommand(stop, input),
  continueNow: (input) => invokePlainCommand(continueNow, input),
  respond: (input) => invokePlainCommand(respond, input),
  setModes: (input) => invokePlainCommand(setModes, input),
  delegation: (input) => invokeRendererQuery("agent-runtime:session:delegation", input),
  setSubagentDelegation: (input) => invokePlainCommand(setSubagentDelegation, input),
  compact: (input) => invokePlainCommand(compact, input),
  clearContext: (input) => invokePlainCommand(clearContext, input),
  rewriteMessage: (input) => invokePlainCommand(rewriteMessage, input),
  stopTask: (input) => invokePlainCommand(stopTask, input),
  stopBackground: (input) => invokePlainCommand(stopBackground, input),
  backgroundOutput: (input) =>
    invokeRendererQuery("agent-runtime:session:background-output", input),
  cancelTask: (input) => invokePlainCommand(cancelTask, input),
  retryPreparation: (input) => invokePlainCommand(retryPreparation, input),
  retryWorkspaceMissingRun: (input) => invokePlainCommand(retryWorkspaceMissingRun, input),
  moveSession: (input) => invokePlainCommand(moveSession, input),
  composerSkills: (input) => invokeRendererQuery("agent-runtime:providers:composer-skills", input),
  catalog: (input) => invokeRendererQuery("agent-runtime:providers:read", input),
  readWindowsSandbox: (input) => invokeRendererQuery("agent-runtime:windows-sandbox:read", input),
  setupWindowsSandbox: (input) =>
    invokeRendererControl("agent-runtime:windows-sandbox:setup", input),
  cancelWindowsSandbox: (input) =>
    invokeRendererControl("agent-runtime:windows-sandbox:cancel", input),
  knownCatalog: () => invokeRendererQuery("agent-runtime:providers:known"),
  updateProvider: (input) => invokePlainCommand(updateProvider, input),
  subscriptionUsage: () => invokeRendererQuery("agent-runtime:subscription-usage:read"),
  refreshSubscriptionUsage: () => invokeRendererQuery("agent-runtime:subscription-usage:refresh"),
  logoutClaude: (instanceIds) => invokePlainCommand(logoutClaude, { instanceIds }),
  workflowRun: (input) => invokeRendererQuery("agent-runtime:session:workflow-run", input),
  nativeChildWork: (input) => invokeRendererQuery("agent-runtime:session:native-child-work", input),
  history: async (input) =>
    (await directReads.history(input)) ??
    invokeRendererQuery("agent-runtime:session:history", input),
  promptTurns: (input) => invokeRendererQuery("agent-runtime:session:prompt-turns", input),
  promptIndex: async (input) =>
    (await directReads.promptIndex(input)) ??
    invokeRendererQuery("agent-runtime:session:prompt-index", input),
  readQueuePage: async (input, options) =>
    (await directReads.readQueuePage(input, options)) ??
    invokeRendererQuery("agent-runtime:session:queue-read", input),
  readQueuedPreview: async (input, options) => {
    const direct = await directReads.readQueuedPreview(input, options);
    return direct !== undefined
      ? direct
      : invokeRendererQuery("agent-runtime:session:queued-preview", input);
  },
  readRunMessage: async (input) => {
    const direct = await directReads.readRunMessage(input);
    return direct !== undefined
      ? direct
      : invokeRendererQuery("agent-runtime:session:run-message", input);
  },
  item: async (input) => {
    const direct = await directReads.item(input);
    return direct !== undefined ? direct : invokeRendererQuery("agent-runtime:session:item", input);
  },
  attachment: (input) => invokeRendererQuery("agent-runtime:session:attachment", input),
  activity: () => invokeRendererQuery("agent-runtime:activity:read"),
  connection: () => invokeRendererQuery("agent-runtime:connection:read"),
  subscribe: async (input, listener, options) => {
    if (isRemoteSpace()) {
      const target = input.threadId ? input : await agentRuntimeRuntime.inspect(input);
      return observeHostSession(
        { sessionId: input.sessionId, threadId: target.threadId! },
        listener,
      );
    }
    const direct = await directReads.subscribe(input, listener, options);
    if (direct) return direct;
    const observe = resolveRendererTransport().subscribeAgentRuntimeSessionEvents;
    if (!observe) throw new Error("Agent Runtime event delivery is unavailable");
    const subscriptionId = createUuidV7();
    const release = observe((event) => {
      if (
        event.subscriptionId === subscriptionId &&
        event.sessionId === input.sessionId &&
        (!input.threadId || event.threadId === input.threadId)
      )
        listener(event);
    });
    try {
      await invokeRendererControl("agent-runtime:session:observe", { ...input, subscriptionId });
    } catch (cause) {
      release();
      throw cause;
    }
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      release();
      void invokeRendererControl("agent-runtime:session:unobserve", { subscriptionId }).catch(
        () => {},
      );
    };
  },
};
