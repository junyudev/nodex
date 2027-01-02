import type {
  AgentCommand,
  AgentRootActivity,
  AgentEvent,
  AgentHistoryPage,
  AgentRuntimeOperations,
  AgentSnapshot,
  AgentTranscriptResume,
  AgentTurnItem,
  AgentDispatchModeLimit,
  RuntimeMode,
} from "@nodex/agent-runtime/contracts";

import type { ItemPatch } from "@nodex/agent-runtime/item-patch";
import type { PastedTextInfo } from "@nodex/agent-runtime/pasted-text";
import type { AgentRuntimeAttachmentVariant } from "./agent-runtime-attachments";
import type { AgentUsage } from "./agent-usage";
import type { AudioInput } from "./schemas/audio-input";
export type { RuntimeMode } from "@nodex/agent-runtime/contracts";

type CreateThread = Extract<AgentCommand, { readonly type: "thread.create" }>;
type DispatchMessage = Extract<AgentCommand, { readonly type: "message.dispatch" }>;
type Respond = Extract<AgentCommand, { readonly type: "runtime-request.respond" }>;

export interface AgentRuntimeMessage {
  readonly skillInvocations?: readonly import("./inbox").InboxSkillInvocation[];
  readonly messageId: string;
  readonly text: string;
  readonly attachments?: DispatchMessage["attachments"];
  readonly images?: readonly import("./types").CodexPromptImageInput[];
  readonly context?: DispatchMessage["context"];
  readonly modelSelection?: DispatchMessage["modelSelection"];
  readonly interactionMode?: CreateThread["interactionMode"];
  /** Structured editor input is authoritative; absent input permits standalone Nodex Markdown lines. */
  readonly agentConfigs?: readonly import("./types").CodexPromptAgentConfigInput[];
  /**
   * Files chosen on this computer. Hosted chats upload them to their Space.
   * A local Agent may read a copy as a native attachment.
   */
  readonly uploads?: readonly AgentRuntimeMessageUpload[];
}

export interface AgentRuntimeMessageUpload {
  readonly name: string;
  readonly path: string;
  /** The chosen model hears this file. A dictation is the recording behind the message's words. */
  readonly audio?: AudioInput;
  /** Text the person pasted, which their Agent reads from this file. */
  readonly pastedText?: PastedTextInfo;
}

/** The Host rechecks this exact Automation attempt after preparation, immediately before dispatch. */
export interface AgentRuntimeAutomationExecution {
  /** Automation identity retained as scheduled-task provenance at message admission. */
  readonly automationId: string;
  readonly runId: string;
  readonly leaseId: string;
  readonly dispatchId: string;
}

export interface AgentRuntimeLaunch {
  readonly automationExecution?: AgentRuntimeAutomationExecution;
  /** Immutable application-tool request identity; receipt replay precedes mutable preparation. */
  readonly messageFingerprint?: string;
  readonly modeLimit?: AgentDispatchModeLimit;
  /** Host-authorized resources, materialized by the execution owner before its first message. */
  readonly resources?: AgentRuntimeOperations["attachments.import"]["input"]["attachments"];
  readonly launchId: string;
  readonly acceptedAt: number;
  /** The unstarted product Session is promoted without changing its identity. */
  readonly sessionId: string;
  readonly projectId: string | null;
  readonly title: string;
  /** Pages handed to the chat as its work: a Page in Triage or Todo moves to In progress. */
  readonly initialPageIds?: readonly string[];
  /**
   * The Page the chat works. It joins the Page's Workspace unless `joinsWorkspace` is false, which
   * keeps the link and runs the chat in the Project's checkout.
   */
  readonly workPage?: {
    readonly pageId: string;
    readonly onlyIfAgentWork?: boolean;
    readonly joinsWorkspace?: boolean;
  };
  readonly presentationTicket?: import("./schemas/agent-runtime-api").CodexTurnPresentationTicket;
  readonly sourceRoot?: string;
  readonly modelSelection: CreateThread["modelSelection"];
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode: CreateThread["interactionMode"];
  /** The system prompt the chat keeps from its first message on. Absent is the standard one. */
  readonly systemPrompt?: import("./system-prompts").ChatSystemPrompt;
  readonly runInTarget?: "localProject" | "newWorktree";
  readonly runInEnvironmentPath?: string | null;
  readonly worktreeStartingState?: import("./codex-pending-worktree").CodexPendingWorktreeStartingState;
  readonly branch?: string | null;
  readonly worktreePath?: string | null;
  readonly message: AgentRuntimeMessage;
  /** The Agent conversation whose message starts this chat; Main sets it, never a window. */
  readonly sender?: { readonly threadId: string; readonly runId?: string | null };
  /** Scheduled launches retain automatic provenance independently of Agent tool authority. */
  readonly messageOrigin?: "automation" | "host";
}

/**
 * Launch fields that Main sets while it admits a message. A window or a remote client cannot author
 * them: the boundary schema omits them, so a payload that carries one is rejected.
 */
export type AgentRuntimeHostLaunchField =
  | "automationExecution"
  | "messageFingerprint"
  | "messageOrigin"
  | "modeLimit"
  | "resources"
  | "sender";

/**
 * A launch as a window asks for it. It names a system prompt, and Main adds the words, so a send
 * that waits or crosses to a Space's host holds what the person chose when they sent it.
 */
export type AgentRuntimeLaunchRequest = Omit<
  AgentRuntimeLaunch,
  AgentRuntimeHostLaunchField | "systemPrompt"
> & { readonly systemPromptId?: string };

const AGENT_EXECUTION_THREAD_PREFIX = "nodex:thread:";

/** Agent execution names a chat's root Thread itself; native Codex Threads are UUIDs. */
export const agentExecutionThreadId = (digest: string): string =>
  `${AGENT_EXECUTION_THREAD_PREFIX}${digest}`;

export const isAgentExecutionThreadId = (threadId: string): boolean =>
  threadId.startsWith(AGENT_EXECUTION_THREAD_PREFIX);

/** Only a native app-server conversation is a UUID; no Agent execution Thread, root or child, is. */
export const isNativeCodexThreadId = (threadId: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(threadId);

export interface AgentRuntimeSessionTarget {
  readonly sessionId: string;
  /** A descendant remains within the Session's explicitly bound root execution. */
  readonly threadId?: string;
  /** Opaque work correlation a window sends only while development runtime metrics are on. */
  readonly workId?: string;
}

/** Retains one exact Run's control metadata without reading its transcript. */
export type AgentRuntimeControlInput = AgentRuntimeSessionTarget & {
  readonly requestId?: string;
  readonly runId?: string;
  readonly requireActive?: boolean;
};

export interface AgentRuntimeLaunchResult {
  readonly sessionId: string;
  readonly projectId: string | null;
  readonly threadId: string;
}

/** A fork, and where its working copy moved when it took its own worktree. */
export interface AgentRuntimeForkResult extends AgentRuntimeLaunchResult {
  readonly sourceSessionId: string;
  readonly relocation: import("./execution-workspace-path").WorkspaceRelocation | null;
}

export interface AgentRuntimeConversation {
  readonly waitingAdmissions?: AgentRuntimeOperations["thread.read-details"]["output"]["waitingAdmissions"];
  readonly sessionId: string;
  readonly projectId: string | null;
  readonly threadId: string;
  readonly snapshot: AgentSnapshot;
}

/** The longest waiting reads say how long someone has waited; more of them add nothing. */
export const AGENT_RUNTIME_READER_WAITING_LIMIT = 64;

export const AGENT_RUNTIME_CONTROL_EVENT_TYPES = [
  "run.created",
  "run.updated",
  "run.execution-retired",
  "run-attempt.created",
  "run-attempt.updated",
  "provider-turn.updated",
  "node.updated",
  "runtime-request.updated",
  "subagent.updated",
  "provider-thread.updated",
  "provider-session.attached",
  "provider-session.updated",
  "provider-session.detached",
  "thread.created",
  "thread.archived",
  "thread.unarchived",
  "thread.deleted",
  "thread.settled",
  "thread.unsettled",
  "thread.metadata-updated",
  "thread.interaction-mode-updated",
  "thread.runtime-mode-updated",
  "thread.model-selection-updated",
  "thread.provider-switched",
] as const satisfies readonly AgentEvent["event"]["type"][];

export type AgentRuntimeNativeChildWorkTarget = AgentRuntimeSessionTarget & {
  readonly threadId: string;
};
export type AgentRuntimeNativeChildWork =
  AgentRuntimeOperations["native-child-work.read"]["output"];
/** A workflow run's own thread. */
export type AgentRuntimeWorkflowRunTarget = AgentRuntimeSessionTarget & {
  readonly threadId: string;
};
export type AgentRuntimeWorkflowRun = NonNullable<
  AgentRuntimeOperations["workflow-run.read"]["output"]
>;

/** Metadata and verified lineage for navigation; this never hydrates transcript items. */
export interface AgentRuntimeInspection extends AgentRuntimeLaunchResult {
  readonly runtimeId: string;
  readonly rootThreadId: string;
  readonly thread: NonNullable<AgentRuntimeOperations["thread.read"]["output"]>;
}

export type AgentRuntimePrewarmInput = AgentRuntimeSessionTarget & {
  readonly modelSelection?: AgentRuntimeMessage["modelSelection"];
  readonly interactionMode?: AgentRuntimeMessage["interactionMode"];
};

export type AgentRuntimeMessageInput = AgentRuntimeSessionTarget & {
  readonly automationExecution?: AgentRuntimeAutomationExecution;
  readonly message: AgentRuntimeMessage;
  readonly intent?: DispatchMessage["deliveryIntent"];
  readonly steerTarget?: DispatchMessage["steerTarget"];
  readonly steerSubmittedAtMs?: number;
  readonly presentationTicket?: import("./schemas/agent-runtime-api").CodexTurnPresentationTicket;
  /**
   * When the person sent it. A message that carries this stands in the chat as theirs, so a refusal
   * keeps it for them; without it, a refused message is only the caller's failure.
   */
  readonly submittedAt?: number;
};

export type AgentRuntimeSendMessageResult = AgentRuntimeOperations["thread.send"]["output"] & {
  readonly sessionId: string;
  readonly threadId: string;
  readonly sideChatTitle?: string;
};
export type AgentRuntimeGoalInput = AgentRuntimeSessionTarget & {
  readonly action: "pause" | "clear";
};

/**
 * Stops the reply in progress, or whatever one message started: the reply it opened, or its place
 * in the queue. A message that steered a reply already running leaves that reply alone.
 */
export type AgentRuntimeStopInput = AgentRuntimeSessionTarget &
  (
    | { readonly runId: string; readonly openingMessageId?: never }
    | { readonly openingMessageId: string; readonly runId?: never }
  );
/**
 * A message the person sent that its chat has not taken yet. Main keeps it on this computer and
 * delivers it until the chat takes it, the chat refuses it or the person takes it back.
 */
export interface AgentRuntimeOutgoingMessage {
  readonly kind: "launch" | "message" | "queue";
  readonly messageId: string;
  readonly launchId: string | null;
  readonly sessionId: string;
  /** Null for a message that starts its chat. */
  readonly threadId: string | null;
  readonly projectId: string | null;
  /** The reply it joins, named by its Run or by the message that opens it; null for its own reply. */
  readonly steer: {
    readonly runId: string | null;
    readonly openingMessageId: string | null;
  } | null;
  readonly acceptedAt: number;
  readonly text: string;
  readonly images: readonly import("./types").CodexPromptImageInput[];
  readonly files: readonly { readonly label: string; readonly path: string }[];
  readonly pastedTexts: readonly import("./types").CodexPastedTextAttachment[];
  /** Why the chat refused it; null while it is still being delivered. */
  readonly refusal: string | null;
}
/** How a kept message left its delivery, for every window that shows it. */
export type AgentRuntimeOutgoingSettlement = { readonly messageId: string } & (
  | { readonly outcome: "delivered"; readonly threadId: string | null }
  | { readonly outcome: "refused"; readonly reason: string }
  | { readonly outcome: "withdrawn" }
);
export type AgentRuntimeWithdrawInput = AgentRuntimeSessionTarget & { readonly messageId: string };
/** The reply waiting out a usage limit that should try again now instead of at the reset. */
export type AgentRuntimeContinueNowInput = AgentRuntimeSessionTarget & { readonly runId: string };
/** The fork Session whose newest finished Run merges back into the chat it came from. */
export type AgentRuntimeMergeBackInput = AgentRuntimeSessionTarget & { readonly requestId: string };
export type AgentRuntimeResponseInput = AgentRuntimeSessionTarget &
  Pick<
    Respond,
    | "requestId"
    | "decision"
    | "optionId"
    | "feedback"
    | "answers"
    | "attachmentsByQuestionId"
    | "respondedBy"
    | "requirePending"
    | "responseFingerprint"
  > & {
    readonly runId: string | null;
    /** One accepted answer batch; retries reuse it and later answers allocate a new identity. */
    readonly submissionId?: string;
    readonly modeLimit?: AgentDispatchModeLimit;
  };
export type AgentRuntimeModeInput = AgentRuntimeSessionTarget & {
  readonly requestId: string;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: CreateThread["interactionMode"];
};
/** A conversation's choice for its subagents; null returns it to the Settings choice. */
export type AgentRuntimeSubagentDelegationInput = AgentRuntimeSessionTarget & {
  readonly requestId: string;
  readonly subagentsMayDelegate: boolean | null;
};
export type AgentRuntimeCompactInput = AgentRuntimeSessionTarget & {
  readonly requestId: string;
  readonly failedRunId?: string;
};
/** Ends the chat's context; its next message starts every Agent's conversation fresh. */
export type AgentRuntimeClearContextInput = AgentRuntimeSessionTarget & {
  readonly requestId: string;
};
export type AgentRuntimeQueueReadInput = AgentRuntimeSessionTarget & { readonly cursor?: string };
export type AgentRuntimeQueuePage = AgentRuntimeOperations["thread.queue"]["output"];
export type AgentRuntimeRunInput = AgentRuntimeSessionTarget & { readonly runId: string };
export type AgentRuntimeQueuedPreview = AgentRuntimeOperations["thread.queued-preview"]["output"];
/** The latest reply of a chat's Agent, as the plain text its row shows under the title. */
export interface AgentRuntimeReplyPreview {
  readonly sessionId: string;
  readonly text: string;
}
export type AgentRuntimeRunMessage = AgentRuntimeOperations["thread.run-message"]["output"];
export type AgentRuntimePromptIndex = AgentRuntimeOperations["thread.prompt-index"]["output"];
export type AgentRuntimeRewriteMessageInput = AgentRuntimeMessageInput & {
  readonly requestId: string;
  readonly runId: string;
};
export type AgentRuntimeTaskStopInput = AgentRuntimeSessionTarget & {
  readonly requestId: string;
  readonly runId: string;
  readonly taskId: string;
};
export type AgentRuntimeBackgroundStopInput = AgentRuntimeSessionTarget & {
  readonly requestId: string;
  readonly taskIds: readonly string[];
  /**
   * The Run whose work every task is, as each task reports it; a shared chat's host stops it
   * only for those that Run's stop belongs to. Null when the tasks do not say.
   */
  readonly runId?: string | null;
};
export type AgentRuntimeBackgroundOutputInput = AgentRuntimeSessionTarget & {
  readonly taskId: string;
};
export interface AgentRuntimeBackgroundOutput {
  readonly text: string;
  readonly truncated: boolean;
  readonly totalBytes: number;
}
export type AgentRuntimeTaskCancelInput = AgentRuntimeSessionTarget & {
  readonly requestId: string;
  readonly taskId: string;
  /** The Run that started the task, as its subagent record says; null when it does not. */
  readonly runId?: string | null;
};
/** Changes product placement; the Session keeps its execution root and working directory. */
export interface AgentRuntimeSessionMoveInput {
  readonly placement?: import("./types").ProjectSessionPlacement;
  readonly operationId: string;
  readonly sessionId: string;
  readonly projectId: string | null;
}
export interface AgentRuntimeWorkspaceMissingRetryInput {
  readonly threadId: string;
}

/** Retry a failed workspace preparation, or start the Run in the source checkout instead. */
export type AgentRuntimePreparationRetryInput = AgentRuntimeSessionTarget & {
  readonly requestId: string;
  readonly runId: string;
  readonly workLocally: boolean;
};
export type AgentRuntimeQueueInput = AgentRuntimeSessionTarget & { readonly requestId: string } & (
    | { readonly action: "resume"; readonly runId?: string }
    | { readonly action: "cancel"; readonly runId: string }
    | {
        readonly action: "reorder";
        readonly orderedRunIds: readonly string[];
        readonly beforeRunId?: string | null;
      }
    | {
        readonly action: "edit";
        readonly runId: string;
        readonly message: AgentRuntimeMessage;
        readonly presentationTicket?: import("./schemas/agent-runtime-api").CodexTurnPresentationTicket;
      }
    | { readonly action: "steer"; readonly runId: string; readonly targetRunId: string }
  );
/** Captures the source now; execution waits for the first side-chat message. */
export interface AgentRuntimeSideChatCreateInput {
  readonly source: AgentRuntimeSessionTarget;
  readonly sessionId: string;
  readonly requestId: string;
  readonly acceptedAt: number;
}
export interface AgentRuntimeSideChatDeleteInput {
  readonly sessionId: string;
  readonly requestId: string;
  /** Saves the files the person sent in it to the Library before they go with it. */
  readonly keepFiles?: boolean | undefined;
}
/** What permanently deleting one chat takes along, read before the person confirms. */
export interface AgentRuntimeDeletionImpact {
  readonly sessionId: string;
  /**
   * Chats forked from it that still show its history, each before the ones forked from that one.
   * While any is left, the chat cannot be deleted.
   */
  readonly forks: readonly {
    readonly sessionId: string;
    readonly threadId: string;
    readonly title: string;
  }[];
  /** Files the person sent in it. */
  readonly files: readonly { readonly name: string; readonly sizeBytes: number }[];
  /** Names of Agents that keep, or may keep, a history of their own that Nodex cannot delete. */
  readonly historyKeptBy: readonly string[];
}
export interface AgentRuntimeSideChatPromoteInput {
  readonly sessionId: string;
  readonly requestId: string;
}
export interface AgentRuntimeForkInput {
  readonly modeLimit?: AgentDispatchModeLimit;
  readonly source: AgentRuntimeSessionTarget;
  readonly sessionId: string;
  readonly requestId: string;
  readonly acceptedAt: number;
  readonly environment: "same-directory" | "worktree";
  readonly sourceRunId?: string;
  readonly runInEnvironmentPath?: string | null;
}
export type AgentRuntimeHistoryInput = AgentRuntimeSessionTarget &
  Omit<AgentRuntimeOperations["thread.history"]["input"], "threadId">;
export type AgentRuntimeOverviewInput = AgentRuntimeSessionTarget &
  Omit<AgentRuntimeOperations["tasks.overview"]["input"], "threadId">;
/** One Turn's usage, or the whole chat's without a `runId`. */
export type AgentRuntimeUsageInput = AgentRuntimeSessionTarget & { readonly runId?: string };
export type AgentRuntimeItemInput = AgentRuntimeSessionTarget & {
  readonly itemId: string;
  readonly sourceThreadId?: string;
  /** Explicit export/detail read; ordinary transcript windows remain bounded previews. */
  readonly full?: true;
};
export type AgentRuntimeAttachmentInput = AgentRuntimeSessionTarget &
  Omit<AgentRuntimeOperations["thread.attachment"]["input"], "threadId"> & {
    readonly variant?: AgentRuntimeAttachmentVariant;
  };
export type AgentRuntimeObserveInput = AgentRuntimeSessionTarget & {
  readonly subscriptionId: string;
  readonly afterSequence?: number;
  readonly subagentTree?: boolean;
  /** Metadata observers filter before engine replay/body decoding. */
  readonly eventTypes?: readonly (typeof AGENT_RUNTIME_CONTROL_EVENT_TYPES)[number][];
  /** A transcript reader receives live items as patches against the copies it holds. */
  readonly delivery?: "transcript";
};
export type AgentRuntimeSessionEvent =
  | {
      readonly type: "resume";
      readonly subscriptionId?: string;
      readonly sessionId: string;
      readonly threadId: string;
      readonly resume: AgentTranscriptResume;
    }
  | {
      readonly type: "event";
      readonly subscriptionId?: string;
      readonly sessionId: string;
      readonly threadId: string;
      readonly event: AgentEvent;
    }
  | {
      readonly type: "item-patch";
      readonly subscriptionId?: string;
      readonly sessionId: string;
      readonly threadId: string;
      readonly sequence: number;
      readonly patch: ItemPatch;
    }
  | {
      readonly type: "reset-required";
      readonly subscriptionId?: string;
      readonly sessionId: string;
      readonly threadId: string;
      readonly reason: "delivery-gap" | "runtime-restarted" | "stream-failed" | "host-refresh";
    };

/**
 * Live execution facts for one Runtime-bound Session. Idle Sessions are absent.
 * `waiting` means an information question awaits the user; `background` means no
 * foreground Run is active but delegated or native background work is live, or a
 * delegated result will wake the Session automatically. `queued` awaits Runtime admission.
 */
export interface AgentRuntimeSessionActivity {
  readonly sessionId: string;
  /**
   * A side chat's own facts, named by the chat it belongs to. Its questions already wait on that
   * chat; its work shows there without changing that chat's status.
   */
  readonly sideChatSourceSessionId?: string;
  readonly threadId: string;
  readonly status: AgentRootActivity["status"];
  readonly activeRunId: string | null;
  readonly pendingRequestCount: number;
  readonly latestRequestAt?: AgentRootActivity["latestRequestAt"];
  readonly activeFlags?: AgentRootActivity["activeFlags"];
  readonly approvalPrompt?: string | null;
  readonly questionPrompt?: AgentRootActivity["questionPrompt"];
  /** Start of the uninterrupted stretch of live work; stable across activity states. */
  readonly startedAt?: AgentRootActivity["startedAt"];
  readonly queuePosition?: AgentRootActivity["queuePosition"];
  readonly agentSelection?: AgentRootActivity["agentSelection"];
  readonly backgroundTasks: AgentRootActivity["backgroundTasks"];
  /** The active Run's opening statement once the agent has made one; see `AgentRunReadback`. */
  readonly readback?: AgentRootActivity["readback"];
  /** The active Run waits for its account's usage limit to reset and then continues. */
  readonly usageLimitWait?: AgentRootActivity["usageLimitWait"];
  readonly providerInstanceId: string;
  readonly model: string;
  readonly updatedAt: string;
}

/** Bounded snapshot of non-idle Sessions; `complete: false` means more exist than were returned. */
export interface AgentRuntimeSessionActivitySnapshot {
  readonly sequence: number;
  readonly items: readonly AgentRuntimeSessionActivity[];
  readonly complete: boolean;
}

export type AgentRuntimeSessionActivityChange =
  | {
      readonly type: "upsert";
      readonly sequence: number;
      readonly activity: AgentRuntimeSessionActivity;
    }
  | { readonly type: "remove"; readonly sequence: number; readonly sessionId: string }
  /** Consumers discard local state and read a fresh snapshot. */
  | { readonly type: "reset"; readonly sequence: number };

/**
 * Runtime subscription usage as Main last read it from the Agents' own checks; every
 * window shows this one snapshot.
 */
export interface SubscriptionUsageSnapshot {
  /** `loading`: nothing read yet. `ready`: the latest read answered. `unavailable`: it failed. */
  readonly status: "loading" | "ready" | "unavailable";
  /** The subscription Agents as last read, kept through a failed read; null before the first read. */
  readonly providers: AgentRuntimeOperations["providers.read"]["output"] | null;
  /** Why the latest read failed. */
  readonly reason: string | null;
}

/** Supervised execution process availability, independent of any one Session. */
export type AgentRuntimeConnectionState =
  /** Not running and nothing requires it; the next operation starts it. */
  | { readonly status: "idle" }
  | { readonly status: "starting" }
  /**
   * Busy: what someone waits for is moving, only slowly, as on a computer running many builds.
   * Nothing needs the person; surfaces that are waiting say why.
   */
  | { readonly status: "ready"; readonly generation: string; readonly busy?: true }
  /** Requests are waiting and the process has made no progress on them for over a minute. */
  | { readonly status: "unresponsive"; readonly generation: string }
  | { readonly status: "restarting"; readonly attempt: number }
  | { readonly status: "failed"; readonly message: string };

export interface AgentRuntimeIpcApi {
  "agent-runtime:restart": { args: [input: { readonly generation: string }]; result: void };
  "agent-runtime:models:running-credit": {
    args: [];
    result: import("@nodex/agent-runtime/contracts").AgentRuntimeOperations["models.running-credit"]["output"];
  };
  "agent-runtime:activity:read": {
    args: [];
    result: AgentRuntimeSessionActivitySnapshot;
  };
  "agent-runtime:connection:read": {
    args: [];
    result: AgentRuntimeConnectionState;
  };
  /**
   * This window's direct reader for chats of its personal Space, started on demand. One grant
   * serves the window's document for one Runtime generation; ask again after the connection
   * changes. Windows of other Spaces are refused.
   */
  "agent-runtime:reader:grant": {
    args: [];
    result: import("@nodex/agent-runtime/reader-protocol").ReaderGrant;
  };
  /**
   * The reads this window's document still waits for over its reader, longest waiting first and
   * at most `AGENT_RUNTIME_READER_WAITING_LIMIT`; each call replaces the one before. The
   * connection state follows from them as it does from the Host's own requests.
   */
  "agent-runtime:reader:waiting": {
    args: [input: { readonly reads: readonly string[] }];
    result: void;
  };
  "agent-runtime:session:launch": {
    args: [input: AgentRuntimeLaunchRequest];
    result: AgentRuntimeLaunchResult;
  };
  "agent-runtime:session:read": {
    args: [target: AgentRuntimeSessionTarget];
    result: AgentRuntimeConversation;
  };
  "agent-runtime:session:control": {
    args: [target: AgentRuntimeControlInput];
    result: AgentRuntimeConversation;
  };
  "agent-runtime:session:inspect": {
    args: [target: AgentRuntimeSessionTarget];
    result: AgentRuntimeInspection;
  };
  "agent-runtime:thread:now": {
    args: [input: AgentRuntimeOperations["thread.now"]["input"]];
    result: AgentRuntimeOperations["thread.now"]["output"];
  };
  "agent-runtime:thread:identity": {
    args: [input: { readonly threadId: string }];
    result: import("./conversation-identity").ConversationIdentity | null;
  };
  "agent-runtime:session:overview": {
    args: [input: AgentRuntimeOverviewInput];
    result: AgentRuntimeOperations["tasks.overview"]["output"];
  };
  "agent-runtime:session:usage": {
    args: [input: AgentRuntimeUsageInput];
    result: AgentUsage;
  };
  "agent-runtime:session:delegation": {
    args: [input: AgentRuntimeSessionTarget];
    result: { readonly subagentsMayDelegate: boolean | null };
  };
  "agent-runtime:session:message": {
    args: [input: AgentRuntimeMessageInput];
    result: { readonly sequence: number; readonly sideChatTitle?: string };
  };
  "agent-runtime:session:queue-message": {
    args: [input: AgentRuntimeMessageInput];
    result: { readonly sequence: number; readonly sideChatTitle?: string };
  };
  /** Messages kept on this computer for their chats, oldest first. */
  "agent-runtime:outgoing:read": {
    args: [];
    result: readonly AgentRuntimeOutgoingMessage[];
  };
  /**
   * Takes a message back. `withdrawn` means its chat never received it; otherwise the chat had it
   * already, and what it started there is stopped.
   */
  "agent-runtime:outgoing:withdraw": {
    args: [input: AgentRuntimeWithdrawInput];
    result: { readonly withdrawn: boolean };
  };
  /** Forgets a refused message once the person has resent, edited or dismissed it. */
  "agent-runtime:outgoing:discard": {
    args: [input: { readonly messageId: string }];
    result: { readonly discarded: boolean };
  };
  "agent-runtime:session:queue": {
    args: [input: AgentRuntimeQueueInput];
    result: { readonly sequence: number; readonly sideChatTitle?: string };
  };
  "agent-runtime:session:create-side-chat": {
    args: [input: AgentRuntimeSideChatCreateInput];
    result: AgentRuntimeLaunchResult;
  };
  "agent-runtime:session:delete-side-chat": {
    args: [input: AgentRuntimeSideChatDeleteInput];
    result: { readonly deleted: boolean };
  };
  /** One entry for each chat asked about, in the same order. */
  "agent-runtime:sessions:deletion-impact": {
    args: [input: { readonly sessionIds: readonly string[] }];
    result: readonly AgentRuntimeDeletionImpact[];
  };
  "agent-runtime:session:promote-side-chat": {
    args: [input: AgentRuntimeSideChatPromoteInput];
    result: { readonly promoted: boolean };
  };
  "agent-runtime:session:fork": {
    args: [input: AgentRuntimeForkInput];
    result: AgentRuntimeForkResult;
  };
  "agent-runtime:session:merge-back": {
    args: [input: AgentRuntimeMergeBackInput];
    result: AgentRuntimeLaunchResult;
  };
  "agent-runtime:session:goal": {
    args: [input: AgentRuntimeGoalInput];
    result: { readonly changed: boolean };
  };
  "agent-runtime:session:stop": {
    args: [input: AgentRuntimeStopInput];
    result: { readonly stopped: boolean };
  };
  "agent-runtime:session:continue-now": {
    args: [input: AgentRuntimeContinueNowInput];
    result: { readonly continued: boolean };
  };
  "agent-runtime:session:respond": {
    args: [input: AgentRuntimeResponseInput];
    result: { readonly sequence: number };
  };
  "agent-runtime:session:set-modes": {
    args: [input: AgentRuntimeModeInput];
    result: { readonly changed: boolean };
  };
  "agent-runtime:session:set-subagent-delegation": {
    args: [input: AgentRuntimeSubagentDelegationInput];
    result: { readonly changed: boolean };
  };
  "agent-runtime:session:compact": {
    args: [input: AgentRuntimeCompactInput];
    result: AgentRuntimeOperations["thread.compact"]["output"];
  };
  "agent-runtime:session:clear-context": {
    args: [input: AgentRuntimeClearContextInput];
    result: { readonly cleared: true };
  };
  "agent-runtime:session:rewrite-message": {
    args: [input: AgentRuntimeRewriteMessageInput];
    result: { readonly sequence: number; readonly sideChatTitle?: string };
  };
  "agent-runtime:session:retry-preparation": {
    args: [input: AgentRuntimePreparationRetryInput];
    result: { readonly retried: true };
  };
  "agent-runtime:session:retry-workspace-missing-run": {
    args: [input: AgentRuntimeWorkspaceMissingRetryInput];
    result: void;
  };
  "agent-runtime:session:stop-task": {
    args: [input: AgentRuntimeTaskStopInput];
    result: { readonly sequence: number };
  };
  "agent-runtime:session:stop-background": {
    args: [input: AgentRuntimeBackgroundStopInput];
    result: { readonly stopping: readonly string[] };
  };
  "agent-runtime:session:background-output": {
    args: [input: AgentRuntimeBackgroundOutputInput];
    result: AgentRuntimeBackgroundOutput | null;
  };
  "agent-runtime:session:cancel-task": {
    args: [input: AgentRuntimeTaskCancelInput];
    result: { readonly taskId: string; readonly status: string };
  };
  "agent-runtime:session:move": {
    args: [input: AgentRuntimeSessionMoveInput];
    result: { readonly sessionId: string; readonly projectId: string | null };
  };
  "agent-runtime:session:native-child-work": {
    args: [input: AgentRuntimeNativeChildWorkTarget];
    result: AgentRuntimeNativeChildWork;
  };
  "agent-runtime:session:workflow-run": {
    args: [input: AgentRuntimeWorkflowRunTarget];
    result: AgentRuntimeWorkflowRun | null;
  };
  "agent-runtime:session:history": {
    args: [input: AgentRuntimeHistoryInput];
    result: AgentHistoryPage;
  };
  "agent-runtime:session:prompt-turns": {
    args: [input: import("./prompt-turn").PromptTurnsInput];
    result: import("./prompt-turn").PromptTurnsOutput;
  };
  "agent-runtime:session:prompt-index": {
    args: [input: AgentRuntimeSessionTarget];
    result: AgentRuntimePromptIndex;
  };
  "agent-runtime:session:queue-read": {
    args: [input: AgentRuntimeQueueReadInput];
    result: AgentRuntimeQueuePage;
  };
  "agent-runtime:session:queued-preview": {
    args: [input: AgentRuntimeRunInput];
    result: AgentRuntimeQueuedPreview;
  };
  /** Each named chat's latest reply; a chat without one, or not readable here, is left out. */
  "agent-runtime:session:reply-previews": {
    args: [input: { readonly sessionIds: readonly string[] }];
    result: readonly AgentRuntimeReplyPreview[];
  };
  "agent-runtime:session:run-message": {
    args: [input: AgentRuntimeRunInput];
    result: AgentRuntimeRunMessage;
  };
  "agent-runtime:session:item": {
    args: [input: AgentRuntimeItemInput];
    result: AgentTurnItem | null;
  };
  /** What this Member may do in a chat on its Space's host, decided by the Space's Core. */
  "agent-runtime:session:member-actions": {
    args: [input: { readonly sessionId: string; readonly runIds?: readonly string[] }];
    result: import("@nodex/core-protocol").components["schemas"]["SessionMemberActions"];
  };
  "agent-runtime:session:attachment": {
    args: [input: AgentRuntimeAttachmentInput];
    result: AgentRuntimeOperations["thread.attachment"]["output"];
  };
  "agent-runtime:providers:read": {
    args: [input?: Omit<AgentRuntimeOperations["providers.read"]["input"], "readUsage">];
    result: AgentRuntimeOperations["providers.read"]["output"];
  };
  "agent-runtime:providers:composer-skills": {
    args: [
      input: Pick<AgentRuntimeOperations["providers.skills.read"]["input"], "instanceId" | "cwd">,
    ];
    result: AgentRuntimeOperations["providers.skills.read"]["output"];
  };
  "agent-runtime:windows-sandbox:read": {
    args: [input: AgentRuntimeOperations["providers.windows-sandbox.read"]["input"]];
    result: AgentRuntimeOperations["providers.windows-sandbox.read"]["output"];
  };
  "agent-runtime:windows-sandbox:setup": {
    args: [input: AgentRuntimeOperations["providers.windows-sandbox.setup"]["input"]];
    result: AgentRuntimeOperations["providers.windows-sandbox.setup"]["output"];
  };
  "agent-runtime:windows-sandbox:cancel": {
    args: [input: AgentRuntimeOperations["providers.windows-sandbox.cancel"]["input"]];
    result: AgentRuntimeOperations["providers.windows-sandbox.cancel"]["output"];
  };
  /** The catalog Nodex already knows, never starting execution; null before the first live read. */
  "agent-runtime:providers:known": {
    args: [];
    result: AgentRuntimeOperations["providers.read"]["output"] | null;
  };
  "agent-runtime:providers:update": {
    args: [input: AgentRuntimeOperations["providers.update"]["input"]];
    result: AgentRuntimeOperations["providers.update"]["output"];
  };
  "agent-runtime:subscription-usage:read": { args: []; result: SubscriptionUsageSnapshot };
  /** Reads subscription usage again now, unless it was read moments ago. */
  "agent-runtime:subscription-usage:refresh": { args: []; result: SubscriptionUsageSnapshot };
  "agent-runtime:subscription-usage:logout-claude": {
    args: [input: { readonly instanceIds: readonly string[] }];
    result: SubscriptionUsageSnapshot;
  };
  "agent-runtime:session:prewarm": { args: [input: AgentRuntimePrewarmInput]; result: void };
  "agent-runtime:session:observe": {
    args: [input: AgentRuntimeObserveInput];
    result: { readonly observed: true };
  };
  "agent-runtime:session:unobserve": {
    args: [input: { readonly subscriptionId: string }];
    result: { readonly unobserved: true };
  };
}

/** Main supplies fitted AgentPromptImage bytes in `images`, following the prompt in order. */
export type AgentRuntimeStructuredGenerationInput =
  AgentRuntimeOperations["text.generate-structured"]["input"];
