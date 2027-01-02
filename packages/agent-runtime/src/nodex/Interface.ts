import type { DesktopToolAttachment } from "../../../../src/shared/desktop-tool-attachment.ts";
import type { AgentProviderInstallationManagementOperations } from "./ProviderInstallationManagementContract.ts";
import type { ItemPatch } from "./ItemPatch.ts";
import type { GitDraft } from "../textGeneration/GitDraft.ts";
import type { NODEX_FAILURE_CODES } from "@nodex/provider-core/failureCause";
import type {
  DesktopTurnObservation,
  ThreadGuidance,
} from "@nodex/provider-core/server/ExecutionHost";
import type { ModelPolicy } from "../../../../src/shared/model-policy.ts";
import type { AgentProviderManagementOperations } from "./ProviderManagementContract.ts";
import type { AgentAcpManagementOperations } from "./AcpManagementContract.ts";
import type { AgentWindowsSandboxOperations } from "./WindowsSandboxContract.ts";
import type {
  HostTurnIdentity,
  HostNativeSessionIdentity,
} from "@nodex/provider-core/server/ExecutionHost";
import type * as DateTime from "effect/DateTime";
import type * as Brand from "effect/Brand";
import type {
  ModelSelection,
  OrchestrationV2Command,
  OrchestrationV2Notification,
  OrchestrationV2NotificationSource,
  OrchestrationV2PlanStep,
  OrchestrationV2StoredEvent,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadShellSnapshot,
  OrchestrationV2ThreadStreamItem,
  OrchestrationV2MessageMods,
  OrchestrationV2ModRef,
  OrchestrationV2TurnItem,
  ProviderInstanceConfig,
  ServerProvider,
  OrchestrationV2Run,
  OrchestrationV2ThreadShell,
  OrchestrationV2DomainEvent,
  PersistChatAttachmentsResult,
  OrchestrationV2ConversationMessage,
  ChatImageAttachment,
} from "@nodex/runtime-contracts";

// The encoded subagent tag lets earlier transcript clients read these reports.
type EncodedSubagentNotificationSource = AgentWire<
  Extract<typeof OrchestrationV2NotificationSource.Encoded, { readonly work: "subagent" }>
>;

/** Plain transport types. Execution schemas and their codecs stay in the engine process. */
export type AgentWire<T> = T extends DateTime.Utc
  ? string
  : T extends string
    ? T extends Brand.Brand<infer _Key>
      ? string
      : T
    : T extends ReadonlyArray<infer Item>
      ? ReadonlyArray<AgentWire<Item>>
      : T extends object
        ? {
            readonly [Key in keyof T]: Key extends "source"
              ? T extends OrchestrationV2Notification
                ? AgentWire<T[Key]> | EncodedSubagentNotificationSource
                : AgentWire<T[Key]>
              : AgentWire<T[Key]>;
          }
        : T;
export type AgentCommand = AgentWire<OrchestrationV2Command>;
type AgentNotification = NonNullable<
  Extract<AgentCommand, { readonly type: "message.dispatch" }>["notification"]
>;
/** A notice the Host reports into a chat: a Chat Wait ending or people's updates on a followed thread. */
export type AgentHostNotification = Omit<AgentNotification, "source"> & {
  readonly source: Extract<
    AgentNotification["source"],
    { readonly kind: "wait" | "followed_thread" }
  >;
};
export type AgentDispatchModeLimit = AgentWire<
  import("../orchestration-v2/DispatchModeLimit.ts").DispatchModes
>;
export type AgentEvent = AgentWire<OrchestrationV2StoredEvent> & {
  /** Current subagent metadata scoped to the lead of a Subagents overview observer. */
  readonly overviewSubagent?: AgentSubagentOverviewItem;
};
export type AgentSnapshot = Extract<
  AgentWire<OrchestrationV2ThreadStreamItem>,
  { readonly kind: "snapshot" }
>;
/** One catch-up precedes live delivery. Item versions already include every intervening append. */
export type AgentTranscriptResume =
  | AgentSnapshot
  | { readonly kind: "items"; readonly sequence: number; readonly items: readonly AgentTurnItem[] };
export type AgentHistoryPage = AgentWire<OrchestrationV2ThreadHistoryPage>;
/** An exclusive position in the visible timeline: a page cursor, or an item the reader holds. */
export type AgentHistoryPosition =
  | string
  | {
      readonly type: "item";
      readonly sourceThreadId: string;
      readonly sourceItemId: string;
      /** The item's place in its own thread; a fork marker has none. */
      readonly ordinal?: number;
    };
export type AgentShellSnapshot = AgentWire<OrchestrationV2ThreadShellSnapshot>;
export type AgentTurnItem = AgentWire<OrchestrationV2TurnItem>;
export type {
  CheckedMessage,
  MessageCheck,
  MessageRewrite,
  MessageWords,
  RewrittenMessage,
} from "@nodex/provider-core/server/ExecutionHost";
/** What Mods did to a message. The `text` beside it is always what the Agent reads. */
export type AgentMessageMods = AgentWire<OrchestrationV2MessageMods>;
export type AgentModRef = AgentWire<OrchestrationV2ModRef>;
export type AgentTimelinePage = AgentWire<
  import("../orchestration-v2/ProjectionStore.ts").ProjectionTimelineMetadataPage
>;
export interface AgentItemContentSlice {
  readonly itemId: string;
  readonly sourceThreadId: string;
  readonly runId: string | null;
  readonly type: AgentTurnItem["type"];
  readonly status: AgentTurnItem["status"];
  readonly updatedAt: string;
  readonly contentVersion: string;
  readonly format: "text" | "json";
  readonly text: string;
  /** UTF-16 code-unit offsets; joining consecutive slices reproduces the exact canonical content. */
  readonly textOffset: number;
  readonly totalChars: number;
  readonly nextTextOffset: number | null;
}
/** A wait pins selectedRunId once, then follows only its restart continuation chain. */
export interface AgentThreadExecution {
  readonly selectedRunId: string | null;
  readonly runId: string | null;
  readonly status: OrchestrationV2Run["status"] | null;
  readonly continuationPending: boolean;
  readonly activeFlags: readonly import("@nodex/codex-app-server-protocol/v2").ThreadActiveFlag[];
  readonly revision: string;
}

/** An action a thread can be in the middle of, for the reader to phrase in its own language. */
export type AgentThreadAction =
  | "read"
  | "run"
  | "edit"
  | "call"
  | "search"
  | "delegate"
  | "compact";

/**
 * What a thread is doing at this moment of its latest Run. An action is a tool call still under
 * way, or a subagent it delegated to that is still at work while it has done nothing since;
 * between actions the thread thinks, and its latest summarized Thought may name what about. A Run
 * that has ended its Turn while delegated or background work goes on is waiting.
 */
export type AgentThreadDoing =
  | {
      readonly kind: "action";
      readonly action: AgentThreadAction;
      /** The command, path, tool, query or subagent it acts on, at most 140 characters. */
      readonly detail: string | null;
      /** When the action began, for its elapsed time. */
      readonly startedAt: string | null;
    }
  | {
      readonly kind: "thinking";
      /** The latest heading of its summarized Thought, as inline Markdown; null for prose. */
      readonly heading: string | null;
    }
  | { readonly kind: "writing" }
  | { readonly kind: "waiting" };

/**
 * Where one thread's own work stands now, for a person glancing at it from above: its latest
 * words, what it is doing this moment and the steps it works through, all from its
 * latest Run that has begun. Every text is a bounded excerpt, never a body: no command output,
 * tool arguments, diffs or thinking prose cross this boundary.
 */
export interface AgentThreadNow {
  /**
   * The Run's latest message with words in it, commentary or answer, as it streams. Markdown from
   * its start, at most 320 characters; a longer message is cut and ends in `…`.
   */
  readonly said: { readonly itemId: string; readonly text: string } | null;
  /** Null once the Run has ended. */
  readonly doing: AgentThreadDoing | null;
  /** What the latest Run came to, or where it is. */
  readonly runStatus: OrchestrationV2Run["status"];
  /**
   * The steps the Run lists in order, as it keeps them or as it left them when it ended, each on
   * one line of at most 140 characters. Null when it lists none.
   */
  readonly steps: ReadonlyArray<
    AgentWire<Pick<OrchestrationV2PlanStep, "text" | "status" | "task" | "finishedByReply">>
  > | null;
  /** Why the Run failed, in the provider's words, at most 140 characters. */
  readonly failure: string | null;
}

export interface AgentThreadProgress {
  readonly latestReply: AgentItemContentSlice | null;
  readonly latestActivity: {
    readonly itemId: string;
    readonly sourceThreadId: string;
    readonly runId: string | null;
    readonly type: AgentTurnItem["type"];
    readonly status: AgentTurnItem["status"];
    readonly updatedAt: string;
  } | null;
}
export type AgentProjectExecutionActivity = AgentWire<
  import("../orchestration-v2/ProjectionStore.ts").ProjectionProjectExecutionActivity
>;
export type AgentWorkflowRun = AgentWire<
  import("@nodex/runtime-contracts").OrchestrationV2WorkflowRun
>;
export type AgentWorkflowRunSummary = AgentWire<
  import("@nodex/runtime-contracts").OrchestrationV2WorkflowRunSummary
>;
export type AgentSubagentOverviewItem = AgentWire<
  import("../orchestration-v2/ProjectionStore.ts").ProjectionSubagentOverviewItem
>;
export interface AgentSubagentOverviewPage {
  readonly items: ReadonlyArray<AgentSubagentOverviewItem>;
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
  /** Count of subagents in this section, including later pages. */
  readonly totalCount: number;
}
export interface AgentSubagentOverview {
  readonly active: AgentSubagentOverviewPage;
  readonly terminal: AgentSubagentOverviewPage;
}

export interface AgentRuntimeConfiguration {
  /** Absolute, dedicated writable directory owned by this Profile's execution runtime. */
  readonly home: string;
  readonly composerPredictions?: boolean;
  readonly automaticWorkAtOnce?: number;
  readonly pausedThreadIds?: ReadonlyArray<string>;
  readonly cwd: string;
  readonly modelPolicy?: ModelPolicy;
  /** Whether subagents may delegate where a conversation has not chosen; defaults to true. */
  readonly subagentsMayDelegate?: boolean;
  /** Whether a reply stopped by a usage limit continues once it resets; defaults to true. */
  readonly continueAfterUsageLimits?: boolean;
  readonly providers: Readonly<Record<string, AgentWire<ProviderInstanceConfig>>>;
  readonly host?: {
    readonly tools: ReadonlyArray<AgentHostTool>;
    readonly sessionPlugins?: true;
  };
}

export interface AgentRuntimeIdentity {
  readonly runtimeId: string;
  readonly runtimeGeneration: string;
  readonly schemaVersion: number;
  readonly databasePath: string;
  readonly mcpEndpoint: string;
  readonly lastSequence: number;
}

/** Captured execution identity and lifecycle metadata, without transcript bodies. */
export type AgentThreadAuthority = AgentHostTurnIdentity & {
  /** When the Run was requested; Host operation identities derived from it survive restarts. */
  readonly admittedAtMs: number;
  readonly userMessageId: string;
  readonly runMessageRequiresAdmission?: boolean | null;
  readonly rootThreadId: string;
  /** What this chat is told beside its Agent's main prompt. */
  readonly guidance: ThreadGuidance;
  readonly status: OrchestrationV2Run["status"];
  readonly archived: boolean;
  /** Native Turn observed in history. Live tool calls are verified from their source registration. */
  readonly nativeTurnId: string | null;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly hasNativeBackgroundWork: boolean;
};

export type AgentNativeSessionAuthority = AgentHostNativeSessionIdentity & {
  /** When this physical native connection opened. */
  readonly admittedAtMs: number;
  readonly rootThreadId: string;
  readonly status: null;
  readonly archived: boolean;
  readonly nativeTurnId: null;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly hasNativeBackgroundWork: boolean;
};

export interface AgentNativeSource {
  readonly runtimeGeneration: string;
  readonly threadId: string;
  readonly providerSessionId: string;
  readonly nativeGeneration: number;
  readonly providerThreadId: string;
  readonly nativeThreadId: string;
}
export interface AgentVoiceCapture {
  readonly source: AgentNativeSource;
  readonly userAgent: string;
  readonly features: readonly { readonly name: string; readonly enabled: boolean }[];
  readonly history: readonly { readonly role: string; readonly text: string }[];
}
export interface AgentPredictionInput {
  readonly threadId: string;
  readonly latestRunId: string;
  readonly generationTrigger: "live" | "catch-up";
  readonly configuration: {
    readonly prompt: string;
    readonly prompt_version: string;
    readonly prediction_reasoning_effort: string;
    readonly unsupported_models?: readonly string[] | undefined;
    readonly sample_rate?: number | undefined;
    readonly live_sample_rate?: number | undefined;
    readonly catch_up_sample_rate?: number | undefined;
  };
}
export type AgentExecutionLocation = AgentWire<
  import("@nodex/runtime-contracts").OrchestrationV2AppThread["executionLocation"]
> & {};

export type AgentBackgroundTask =
  import("../orchestration-v2/ExecutionActivity.ts").RootActivityBackgroundTask;

/**
 * The agent's opening statement for a foreground Run: its first assistant message that
 * comments on the work rather than answering it. It is the agent's own words, unedited, so a
 * person can check how their request was understood before the agent acts on it.
 *
 * A message qualifies when its provider marks it as commentary, or when an action (command,
 * file change, tool call or delegation) follows it in the same Run. A message that ends the Run
 * is its answer, never its readback. Only the Run's root execution speaks for it; delegated and
 * provider-native children do not. Once chosen, it never changes for that Run.
 */
export interface AgentRunReadback {
  readonly runId: string;
  /** The assistant message the text came from. */
  readonly itemId: string;
  /** Markdown, at most 4,000 characters; a longer statement is cut and ends in `…`. */
  readonly text: string;
  /**
   * A person's own message started the Run, from any surface. Automations, heartbeats,
   * scheduled tasks, other agents and automatic wakes after delegated results did not.
   * Steering never changes it, and a restarted Run keeps the origin of the Run it continues.
   */
  readonly startedByPerson: boolean;
}

/** Live execution facts for one non-idle root Thread. */
export interface AgentExecutionAgentSelection {
  readonly driver:
    | AgentWire<import("@nodex/runtime-contracts").ProviderInstanceRef>["driver"]
    | null;
  readonly providerInstanceId: string | null;
  readonly model: string | null;
  readonly options: AgentWire<ModelSelection>["options"];
}

export interface AgentRootActivity {
  readonly rootThreadId: string;
  /** Attached side chats surface user attention through their source Session. */
  readonly sideChatSourceThreadId?: string;
  /**
   * `waiting`: own approvals/live input, async questions between working Runs, live secret
   * cards, or live delegated approvals need the user. Side-chat attention reaches its source.
   * `background`: live work remains without a foreground Run. `queued`: awaiting Run admission.
   * Waiting takes precedence.
   */
  readonly status: "running" | "waiting" | "background" | "queued";
  /**
   * What the root itself is doing while a side chat asks through it, so its own work and requests
   * stay apart from the side chat's; absent when no side chat asks.
   */
  readonly ownStatus?: AgentRootActivity["status"] | "idle";
  readonly hasWork: boolean;
  /**
   * A command or Monitor is running, or a reply is waiting out a usage limit, and no live Run owes
   * the next step. Nothing would show progress, so quiet time must not count toward an Agent stall.
   */
  readonly quietExpected: boolean;
  readonly activeRunId: string | null;
  readonly pendingRequestCount: number;
  readonly pendingRequestIds?: readonly string[];
  /** When the latest currently pending question or approval was opened. */
  readonly latestRequestAt?: string | null;
  readonly activeFlags?: readonly import("@nodex/codex-app-server-protocol/v2").ThreadActiveFlag[];
  readonly approvalPrompt?: string | null;
  readonly questionPrompt?: string | null;
  readonly startedAt?: string | null;
  readonly queuePosition?: number | null;
  readonly agentSelection?: AgentExecutionAgentSelection;
  readonly backgroundTasks: ReadonlyArray<AgentBackgroundTask>;
  /** The active Run's readback once it has one; absent without an active Run. */
  readonly readback?: AgentRunReadback | null;
  readonly providerInstanceId: string;
  readonly model: string;
  /** The active Run is waiting for its account's usage limit to reset; absent otherwise. */
  readonly usageLimitWait?: AgentUsageLimitWait;
  readonly updatedAt: string;
}

/** A reply paused by a subscription usage limit, continuing on its own once the limit resets. */
export interface AgentUsageLimitWait {
  /** When the reply continues: the reported reset plus a short margin. */
  readonly until: string;
  /** The account whose limit the reply waits for. */
  readonly providerInstanceId: string;
}

export interface AgentRuntimeOperations
  extends
    AgentAcpManagementOperations,
    AgentWindowsSandboxOperations,
    AgentProviderManagementOperations,
    AgentProviderInstallationManagementOperations {
  readonly "native-child-work.read": {
    readonly input: { readonly threadId: string };
    readonly output: AgentWire<
      import("@nodex/runtime-contracts").OrchestrationV2GetNativeChildWorkResult
    >;
  };
  /**
   * A workflow run as its own view presents it, by the run's own thread. Null when the
   * thread holds no workflow run.
   */
  readonly "workflow-run.read": {
    readonly input: { readonly threadId: string };
    readonly output: AgentWorkflowRun | null;
  };
  readonly "antigravity.history.list": {
    readonly input: { readonly instanceId: string; readonly home: string };
    readonly output: {
      readonly entries: readonly {
        readonly nativeSessionId: string;
        readonly cwd: string;
        readonly title: string;
        readonly updatedAt: number;
      }[];
    };
  };
  readonly "antigravity.history.verify": {
    readonly input: {
      readonly instanceId: string;
      readonly home: string;
      readonly sessionId: string;
      readonly sourceCwd: string;
    };
    readonly output: Record<string, never>;
  };
  readonly "thread.import-native": {
    readonly input: {
      readonly commandId: string;
      readonly threadId: string;
      readonly projectId: string;
      readonly title: string;
      readonly sourceHome: string;
      readonly sourceNativeThreadId: string;
      readonly modelSelection: AgentWire<ModelSelection>;
      readonly cwd: string;
      readonly interactionMode?: "default" | "plan";
      readonly runtimeMode?: import("@nodex/runtime-contracts").RuntimeMode;
      readonly sideChatCapture?: true;
    } & (
      | { readonly backendKind: "codex" | "claude" }
      | {
          readonly backendKind: "antigravity";
          readonly sourceCwd: string;
          /** The conversation's last activity, which dates a replay that carries no times. */
          readonly sourceUpdatedAt?: number;
        }
    );
    readonly output: { readonly threadId: string };
  };
  readonly "native-imports.find": {
    readonly input: {
      readonly backendKind: "codex" | "claude" | "antigravity";
      readonly sourceHome: string;
      readonly nativeThreadIds: readonly string[];
    };
    readonly output: {
      readonly imports: readonly {
        readonly sourceNativeThreadId: string;
        readonly threadId: string;
      }[];
    };
  };
  readonly "native-message.receipt": {
    readonly input: import("./NativeMessageReceipts.ts").NativeMessageLookup;
    readonly output: import("./NativeMessageReceipts.ts").NativeMessageReceipt | null;
  };
  readonly "native-message.reserve": {
    readonly input: import("./NativeMessageReceipts.ts").NativeMessageReserve;
    readonly output: import("./NativeMessageReceipts.ts").NativeMessageReceipt;
  };
  readonly "native-message.settle": {
    readonly input: import("./NativeMessageReceipts.ts").NativeMessageSettle;
    readonly output: import("./NativeMessageReceipts.ts").NativeMessageReceipt;
  };
  readonly "execution.handoff.pending": {
    readonly input: { readonly cursor?: string };
    readonly output: AgentWire<
      import("../orchestration-v2/ProjectionStore.ts").ProjectionExecutionHandoffPage
    >;
  };
  readonly "execution.handoff.hold": {
    readonly input: {
      readonly threadId: string;
      readonly operationId: string;
      readonly action: "acquire" | "recovery" | "release";
      readonly recoveryRequired?: boolean;
      readonly sourceLocation?: AgentExecutionLocation;
    };
    readonly output: null;
  };
  readonly "execution.handoff.quiesce": {
    readonly input: { readonly threadId: string; readonly operationId: string };
    readonly output: null;
  };
  readonly "execution.handoff.commit": {
    readonly input: {
      readonly threadId: string;
      readonly operationId: string;
      readonly location: AgentExecutionLocation;
      readonly sourceWorkspaceRoot?: string;
      readonly childrenOnly?: boolean;
    };
    readonly output: null;
  };
  readonly "native.voice.prepare": {
    readonly input: { readonly threadId: string; readonly claimId: string };
    readonly output: AgentVoiceCapture;
  };
  readonly "native.voice.current": { readonly input: AgentNativeSource; readonly output: boolean };
  readonly "native.voice.start": {
    readonly input: {
      readonly claimId: string;
      readonly source: AgentNativeSource;
      readonly settings: unknown;
      readonly sdp: string;
    };
    readonly output: null;
  };
  readonly "native.voice.stop": {
    readonly input: { readonly claimId: string; readonly source: AgentNativeSource };
    readonly output: null;
  };
  readonly "native.voice.append-text": {
    readonly input: {
      readonly claimId: string;
      readonly source: AgentNativeSource;
      readonly role: string;
      readonly text: string;
    };
    readonly output: null;
  };
  readonly "native.voice.append-speech": {
    readonly input: {
      readonly claimId: string;
      readonly source: AgentNativeSource;
      readonly text: string;
    };
    readonly output: null;
  };
  readonly "native.voice.inject": {
    readonly input: {
      readonly claimId: string;
      readonly source: AgentNativeSource;
      readonly items: unknown;
    };
    readonly output: null;
  };
  readonly "native.voice.release": {
    readonly input: { readonly claimId: string };
    readonly output: null;
  };
  readonly "native.prediction.configure": {
    readonly input: { readonly enabled: boolean };
    readonly output: null;
  };
  readonly "native.prediction.read": {
    readonly input: { readonly threadId: string; readonly runId: string };
    readonly output:
      | import("../../../../src/shared/composer-prediction.ts").NativeComposerPrediction
      | null;
  };
  readonly "native.prediction.request": {
    readonly input: AgentPredictionInput;
    readonly output: unknown;
  };
  readonly "native.prediction.clear": {
    readonly input: { readonly threadId?: string };
    readonly output: null;
  };
  /** Prepared images accompany the prompt, after its text and in their supplied order. */
  readonly "text.generate-structured": {
    readonly input:
      | AgentWire<import("@nodex/provider-core/server/textGeneration").StructuredGenerationInput>
      /** Short writing, by the model the person chose for it or the one that fits. */
      | ({
          readonly cwd: string;
          readonly writingModel: { readonly instanceId: string; readonly model: string } | null;
          readonly chatThreadId?: string;
        } & (
          | { readonly gitDraft: GitDraft }
          | Pick<
              import("@nodex/provider-core/server/textGeneration").StructuredGenerationInput,
              "prompt" | "outputSchema" | "maxOutputBytes" | "timeoutMs"
            >
        ));
    readonly output: unknown;
  };
  readonly "project.close": {
    readonly input: { readonly projectId: string };
    readonly output: { readonly closedBindings: number };
  };
  /**
   * Addressed Run outcomes for user messages, in request order, including steers into an existing
   * Run. An outcome is null for a message the Thread no longer holds or an archived Thread.
   */
  readonly "thread.message-turns": {
    readonly input: { readonly threadId: string; readonly messageIds: ReadonlyArray<string> };
    readonly output: ReadonlyArray<{
      readonly messageId: string;
      readonly outcome: AgentWire<
        import("../orchestration-v2/ProjectionStore.ts").ProjectionRunOutcome
      > | null;
    }>;
  };
  readonly "run.outcome": {
    readonly input: AgentWire<
      import("../orchestration-v2/ProjectionStore.ts").ProjectionRunOutcomeQuery
    >;
    readonly output: AgentWire<
      import("../orchestration-v2/ProjectionStore.ts").ProjectionRunOutcome
    > | null;
  };
  readonly "background.stop": {
    readonly input: {
      readonly threadId: string;
      readonly commandId: string;
      readonly taskIds: ReadonlyArray<string>;
      /** When set, every task must be work of this Run. */
      readonly runId?: string;
    };
    readonly output: { readonly stopping: ReadonlyArray<string> };
  };
  readonly "background.output": {
    readonly input: { readonly threadId: string; readonly taskId: string };
    readonly output: {
      readonly text: string;
      readonly truncated: boolean;
      readonly totalBytes: number;
    } | null;
  };
  readonly "tasks.cancel": {
    readonly input: {
      readonly threadId: string;
      readonly taskId: string;
      readonly commandId: string;
      readonly reason?: string;
      /** When set, the task must have been started by this Run. */
      readonly runId?: string;
    };
    readonly output: { readonly taskId: string; readonly status: string };
  };
  /**
   * Delegation in this Thread's conversation: the lead's choice for its subagents (null follows
   * the Profile), and what this Thread's own Agent reads if it may not start other Agents.
   */
  readonly "thread.delegation": {
    readonly input: { readonly threadId: string };
    readonly output: {
      readonly subagentsMayDelegate: boolean | null;
      readonly refusal: string | null;
    };
  };
  /** What a conversation, or one Turn of it, used and where its time went, subagents included. */
  readonly "thread.usage": {
    readonly input: import("../../../../src/shared/agent-usage.ts").AgentUsageRead;
    readonly output: import("../../../../src/shared/agent-usage.ts").AgentUsage;
  };
  readonly "tasks.overview": {
    readonly input: {
      readonly threadId: string;
      readonly activeCursor?: string;
      readonly terminalCursor?: string;
    };
    readonly output: AgentSubagentOverview;
  };
  readonly "tasks.overviews": {
    readonly input: {
      readonly threadIds: readonly string[];
      readonly countsOnlyThreadIds?: readonly string[];
      /**
       * Active subagents in delegation order: a stable prefix, without a continuation cursor.
       * Ended subagents stay newest first.
       */
      readonly activeOrder?: "delegated";
      readonly limits?: import("./ActivityLimits.ts").SubagentOverviewLimits;
    };
    readonly output: readonly {
      readonly threadId: string;
      readonly activeCount: number;
      readonly terminalCount: number;
      readonly overview: AgentSubagentOverview | null;
    }[];
  };
  readonly "execution.recent-runs": {
    readonly input: import("../orchestration-v2/RecentRootRuns.ts").RecentRootRunsInput;
    readonly output: import("../orchestration-v2/RecentRootRuns.ts").RecentRootRunsPage;
  };
  readonly "execution.workspace-in-use": {
    readonly input: { readonly path: string };
    readonly output: { readonly inUse: boolean };
  };
  readonly "execution.roots": {
    readonly input: { readonly cursor?: string; readonly limit?: number };
    readonly output: {
      readonly items: ReadonlyArray<{
        readonly rootThreadId: string;
        readonly projectId: string | null;
        readonly title: string;
        readonly createdAt: string;
        readonly deleted: boolean;
      }>;
      readonly nextCursor: string | null;
    };
  };
  readonly "store.coordinate.read": {
    readonly input: Record<string, never>;
    readonly output: { readonly coordinate: string | null };
  };
  readonly "store.coordinate.record": {
    readonly input: { readonly coordinate: string };
    readonly output: { readonly recorded: true };
  };
  readonly "attachments.import": {
    readonly input: AgentWire<
      import("../assets/ImportChatAttachments.ts").ImportChatAttachmentsInput
    >;
    readonly output: AgentWire<PersistChatAttachmentsResult>;
  };
  readonly "thread.send": {
    readonly input: {
      readonly messageInvocation?: RuntimeMessageInvocation;
      readonly scheduledTaskId?: string;
      readonly threadId: string;
      readonly commandId: string;
      readonly messageId: string;
      readonly text: string;
      readonly attachments: readonly AgentWire<import("@nodex/runtime-contracts").ChatAttachment>[];
      readonly skillInvocations?: Extract<
        AgentCommand,
        { readonly type: "message.dispatch" }
      >["skillInvocations"];
      readonly context?: Extract<AgentCommand, { readonly type: "message.dispatch" }>["context"];
      /** Mods' guards already checked these words. */
      readonly guarded?: Extract<AgentCommand, { readonly type: "message.dispatch" }>["guarded"];
      readonly interactionMode?: Extract<
        AgentCommand,
        { readonly type: "thread.create" }
      >["interactionMode"];
      readonly modelSelection?: AgentWire<ModelSelection>;
      readonly mode: "auto" | "queue" | "steer" | "restart";
      /** Host-authenticated origin; message admission retains it when another caller retries. */
      readonly createdBy: "user" | "agent" | "system";
      /** Set only on Host input that reports a Chat Wait ending or a followed thread's updates. */
      readonly notification?: AgentHostNotification;
      readonly senderThreadId?: string;
      readonly senderRunId?: string | null;
      /** A Host continuation inherits the requester of this Run in the target Thread. */
      readonly continuationOfRunId?: string;
      readonly modeLimit?: AgentDispatchModeLimit;
    };
    readonly output: {
      readonly sequence: number;
      readonly messageId: string;
      readonly runId: string;
      readonly status: OrchestrationV2Run["status"];
      readonly delivery: "started" | "queued" | "steered" | "restarted";
      readonly taskId?: string;
    };
  };
  readonly "thread.message-admit": {
    readonly input: AgentWire<import("./RuntimeMessageReceipts.ts").RuntimeMessageAdmission>;
    readonly output: { readonly admitted: boolean };
  };
  readonly "thread.message-replay": {
    readonly input: AgentWire<import("./RuntimeMessageReceipts.ts").RuntimeMessageReplay>;
    readonly output: AgentRuntimeOperations["thread.send"]["output"] | null;
  };
  readonly "thread.message-launch": {
    readonly input: AgentRuntimeOperations["thread.message-replay"]["input"];
    readonly output: AgentWire<import("./RuntimeMessageReceipts.ts").RuntimeMessageLaunch> | null;
  };
  readonly "thread.message-stage": {
    readonly input: AgentWire<import("./RuntimeMessageReceipts.ts").RuntimeMessageLaunchStage>;
    readonly output: AgentWire<import("./RuntimeMessageReceipts.ts").RuntimeMessageLaunch>;
  };
  readonly "thread.execution": {
    readonly input: {
      readonly threadId: string;
      readonly runId?: string | null;
      readonly messageId?: string;
    };
    readonly output: AgentThreadExecution;
  };
  readonly "thread.execution.wait": {
    readonly input: {
      readonly threadId: string;
      readonly runId: string | null;
      readonly afterRevision: string;
      readonly timeoutMs: number;
    };
    readonly output: AgentThreadExecution;
  };
  readonly "thread.prewarm": {
    readonly input: {
      readonly threadId: string;
      readonly rootThreadId: string;
      readonly modelSelection?: AgentWire<ModelSelection>;
      readonly interactionMode?: import("@nodex/runtime-contracts").ProviderInteractionMode;
    };
    readonly output: null;
  };
  readonly "thread.read": {
    readonly input: { readonly threadId: string };
    readonly output:
      | (AgentWire<OrchestrationV2ThreadShell> & { readonly providerDriver: string | null })
      | null;
  };
  readonly "providers.read": {
    /**
     * Naming instances reads only those Agents, without waiting for the others' checks. A
     * refresh that names them checks only them, from scratch, so usage they report is read
     * again rather than reused from a recent check.
     */
    readonly input: {
      readonly refresh?: boolean;
      readonly instanceIds?: ReadonlyArray<string>;
      /** Await an account usage read for each named instance during an explicit refresh. */
      readonly readUsage?: boolean;
      /**
       * `false` observes the current catalog without waiting for its initial checks. `true` makes a
       * refresh of named instances answer only once their model lists were read again too.
       */
      readonly waitForChecks?: boolean;
    };
    readonly output: ReadonlyArray<AgentWire<ServerProvider>>;
  };
  readonly "providers.skills.read": {
    readonly input: {
      readonly instanceId: string;
      readonly cwd: string | null;
      readonly composer?: boolean;
    };
    readonly output: NonNullable<AgentWire<ServerProvider>["skills"]>;
  };
  readonly "providers.logout": {
    /** Signs the named Agents out of the sign-in their own CLI keeps, then checks them again. */
    readonly input: { readonly instanceIds: ReadonlyArray<string> };
    readonly output: ReadonlyArray<AgentWire<ServerProvider>>;
  };
  readonly "providers.update": {
    /**
     * Updates the installation the Agent runs on with the tool that installed it, and answers the
     * version it reports afterwards. Every Agent on that installation is checked again, and
     * `updateState` marks them meanwhile. Fails when the version did not move.
     */
    readonly input: { readonly instanceId: string };
    readonly output: { readonly version: string };
  };
  readonly "models.assert": {
    readonly input: {
      readonly modelSelection: AgentWire<ModelSelection>;
      readonly origin: "person" | "nodex-agent" | "agent" | "automatic";
      /** The chat brings its own system prompt, which its Agent must be able to use. */
      readonly replacesSystemPrompt?: true;
      readonly caller?: { readonly threadId: string; readonly runId?: string | null };
    };
    readonly output: null;
  };
  readonly "models.running-credit": {
    readonly input: Record<string, never>;
    readonly output: readonly {
      readonly rootThreadId: string;
      readonly threadId: string;
      readonly instanceId: string;
      readonly model: string;
    }[];
  };
  /**
   * Whether someone is at a Nodex window of this Host now. Periodic Agent checks wait for them;
   * until the first report nobody is there.
   */
  readonly "host-presence.report": {
    readonly input: { readonly atWindow: boolean };
    readonly output: null;
  };
  /**
   * Start every reply waiting on these accounts' usage limits now, as when a limit resets early
   * or the person resets it. A reply that settled or moved on meanwhile is left alone.
   */
  readonly "usage-waits.continue": {
    readonly input: { readonly providerInstanceIds: ReadonlyArray<string> };
    readonly output: null;
  };
  readonly "providers.configure": {
    readonly input: {
      readonly providers: AgentRuntimeConfiguration["providers"];

      readonly automaticWorkAtOnce?: number;
      readonly modelPolicy?: ModelPolicy;
      readonly subagentsMayDelegate?: boolean;
      readonly continueAfterUsageLimits?: boolean;
    };
    readonly output: {
      readonly applied: boolean;
      readonly deferredInstanceIds: ReadonlyArray<string>;
    };
  };
  readonly "native-session.authority": {
    readonly input: {
      readonly threadId: string;
      readonly providerSessionId: string;
      readonly nativeGeneration: number;
      readonly incarnationId: string;
    };
    readonly output: AgentNativeSessionAuthority | null;
  };
  readonly "thread.authority": {
    readonly input: {
      readonly threadId: string;
      readonly runId: string;
      readonly includeRunAdmission?: true;
    };
    readonly output: AgentThreadAuthority | null;
  };
  readonly "command.dispatch": {
    readonly input: {
      readonly command: AgentCommand;
      readonly sideChatPromotion?: AgentSideChatPromotion;
      readonly modeLimit?: AgentDispatchModeLimit;
      readonly messageInvocation?: RuntimeMessageInvocation;
    };
    readonly output: { readonly sequence: number };
  };
  /** Durable admission evidence, independent of a Thread's current execution/lifecycle state. */
  readonly "command.receipt": {
    readonly input: { readonly commandId: string; readonly threadId: string };
    readonly output: {
      readonly status: "accepted" | "rejected";
      readonly sequence: number;
      readonly error: string | null;
    } | null;
  };
  readonly "thread.compact": {
    readonly input: {
      readonly messageInvocation?: RuntimeMessageInvocation;
      readonly threadId: string;
      readonly requestId: string;
      readonly failedRunId?: string;
    };
    readonly output: {
      readonly commandId: string;
      readonly messageId: string;
      readonly runId: string;
      readonly sequence: number;
    };
  };
  readonly "thread.rollback": {
    readonly input: {
      readonly threadId: string;
      readonly requestId: string;
      readonly runId: string;
    };
    readonly output: {
      readonly commandId: string;
      readonly userMessageId: string;
      readonly sequence: number;
    };
  };
  readonly "project.upsert": {
    readonly input: {
      readonly id: string;
      readonly title: string;
      readonly workspaceRoot: string;
      readonly defaultModelSelection?: { readonly instanceId: string; readonly model: string };
    };
    readonly output: { readonly id: string };
  };
  readonly "project.read": {
    readonly input: { readonly projectId: string };
    readonly output: {
      readonly id: string;
      readonly title: string;
      readonly workspaceRoot: string;
    } | null;
  };
  readonly "project.activity": {
    readonly input: { readonly projectId: string };
    readonly output: AgentProjectExecutionActivity;
  };
  readonly "project.roots": {
    readonly input: { readonly projectId: string; readonly cursor?: string };
    readonly output: { readonly threadIds: readonly string[]; readonly nextCursor: string | null };
  };
  readonly "session-control.receipt": {
    readonly input: import("./SessionControlReceipts.ts").SessionControlReceiptInput;
    readonly output: import("./SessionControlReceipts.ts").SessionControlReceipt;
  };
  readonly "thread.stop-host-input": {
    readonly input: { readonly threadId: string; readonly messageId: string };
    readonly output: null;
  };
  readonly "thread.execution-hold": {
    readonly input: { readonly threadId: string };
    readonly output: { readonly fenced: boolean } | null;
  };
  readonly "thread.pause": {
    readonly input: { readonly threadId: string; readonly revision: string };
    readonly output: { readonly status: "requested" | "stopped" };
  };
  readonly "thread.resume": {
    readonly input: { readonly threadId: string };
    readonly output: { readonly status: "requested" | "resumed" };
  };
  readonly "thread.goal": {
    readonly input: AgentWire<import("./SessionGoal.ts").SessionGoalInput>;
    readonly output: { readonly changed: boolean };
  };
  readonly "thread.stop": {
    readonly input: {
      readonly threadId: string;
      readonly commandId: string;
      readonly reason?: string;
      readonly retire?: boolean;
      readonly modeLimit?: AgentDispatchModeLimit;
    };
    readonly output: { readonly stopped: boolean };
  };
  readonly "thread.queue-control": {
    readonly input: AgentWire<import("./SessionQueue.ts").SessionQueueInput>;
    readonly output: import("./SessionQueue.ts").SessionQueueResult;
  };
  readonly "thread.queue": {
    readonly input: { readonly threadId: string; readonly cursor?: string };
    readonly output: import("../orchestration-v2/ProjectionStore.ts").ProjectionQueuedRunPage;
  };
  readonly "thread.queued-preview": {
    readonly input: { readonly threadId: string; readonly runId: string };
    readonly output: {
      readonly threadId: string;
      readonly runId: string;
      readonly messageId: string;
      readonly text: string;
      readonly mods?: AgentMessageMods;
      readonly images: ReadonlyArray<AgentWire<Omit<ChatImageAttachment, "source">>>;
      readonly pastedTexts: ReadonlyArray<
        AgentWire<import("../orchestration-v2/ProjectionStore.ts").ProjectionQueuedPastedText>
      >;
    } | null;
  };
  /** The user message that started a Run still in the conversation, queued or settled. */
  readonly "thread.run-message": {
    readonly input: { readonly threadId: string; readonly runId: string };
    readonly output: AgentWire<OrchestrationV2ConversationMessage> | null;
  };
  /**
   * The latest reply each named Thread's Agent finished with, as a bounded excerpt, in request
   * order. Chat lists show it under a chat's title; a Thread without one is left out.
   */
  readonly "threads.latest-replies": {
    readonly input: { readonly threadIds: ReadonlyArray<string> };
    readonly output: ReadonlyArray<
      AgentWire<import("../orchestration-v2/ProjectionStore.ts").ProjectionLatestReply>
    >;
  };
  /** The first own user turn admitted to the conversation, excluding inherited and queued-only history. */
  readonly "thread.opening-request": {
    readonly input: { readonly threadId: string };
    readonly output: AgentWire<OrchestrationV2ConversationMessage> | null;
  };
  readonly "shell.read": {
    readonly input: { readonly projectId?: string; readonly location?: "active" | "archive" };
    readonly output: AgentShellSnapshot;
  };
  readonly "thread.snapshot": {
    readonly input: { readonly threadId: string };
    readonly output: AgentSnapshot;
  };
  readonly "thread.questions.list": {
    readonly input: { readonly threadId: string };
    readonly output: { readonly requestIds: readonly string[] };
  };
  readonly "thread.control": {
    readonly input: {
      readonly threadId: string;
      readonly runId?: string;
      /** Retains this request's card and execution source independently of the current Run. */
      readonly requestId?: string;
    };
    readonly output: AgentSnapshot;
  };
  readonly "thread.fork-source": {
    readonly input: { readonly threadId: string; readonly runId?: string };
    readonly output: string | null;
  };
  readonly "thread.history": {
    readonly input: {
      readonly threadId: string;
      readonly cursor: AgentHistoryPosition;
      readonly throughEntryId?: string;
      readonly conversationOnly?: boolean;
    };
    readonly output: AgentHistoryPage;
  };
  /** Visible item windows, including captured fork ancestry, without a UI snapshot. */
  readonly "thread.timeline": {
    readonly input: {
      readonly threadId: string;
      readonly beforeItem?: { readonly sourceThreadId: string; readonly sourceItemId: string };
      readonly afterItem?: { readonly sourceThreadId: string; readonly sourceItemId: string };
      readonly order?: "oldest_first" | "newest_first";
      readonly view?: "messages" | "activity";
      readonly limit: number;
    };
    readonly output: AgentTimelinePage;
  };
  /** Compact newest reply and activity markers, independent of history volume. */
  readonly "thread.read-details": {
    readonly input: {
      readonly threadId: string;
      readonly runLimit: number;
      readonly beforeOrdinal?: number;
      readonly runId?: string;
      readonly scoped?: boolean;
    };
    readonly output: import("../orchestration-v2/SessionReadDetails.ts").SessionReadDetails;
  };
  /** Complete child-result evidence; the Runtime revalidates its task delivery owner. */
  readonly "thread.acknowledge-read": {
    readonly input: {
      readonly callerThreadId: string;
      readonly callerRunId: string;
      readonly threadId: string;
      readonly items: readonly import("./history-contracts.ts").ThreadReadEvidence[];
    };
    readonly output: { readonly acknowledged: number };
  };
  readonly "thread.now": {
    readonly input: { readonly threadId: string };
    readonly output: AgentThreadNow | null;
  };
  readonly "thread.progress": {
    readonly input: { readonly threadId: string; readonly runId?: string };
    readonly output: AgentThreadProgress;
  };
  /** Each of the thread's own Runs' opening prompt and latest reply, oldest first. */
  readonly "thread.prompt-index": {
    readonly input: { readonly threadId: string };
    readonly output: import("../orchestration-v2/threadPromptIndex.ts").ThreadPromptIndex;
  };
  readonly "thread.item": {
    readonly input: {
      readonly threadId: string;
      readonly itemId: string;
      readonly sourceThreadId?: string;
    };
    readonly output: AgentTurnItem | null;
  };
  readonly "thread.message-attachment": {
    readonly input: {
      readonly threadId: string;
      readonly messageId: string;
      readonly attachmentId: string;
    };
    readonly output: AgentRuntimeOperations["thread.attachment"]["output"];
  };
  readonly "thread.attachment": {
    readonly input: {
      readonly threadId: string;
      readonly sourceThreadId?: string;
      readonly itemId: string;
      readonly attachmentId: string;
    };
    readonly output:
      | {
          readonly path: string;
          readonly attachment: AgentWire<import("@nodex/runtime-contracts").ChatAttachment>;
          readonly originalPath?: string;
        }
      | { readonly dataUrl: string }
      | null;
  };
  readonly "thread.item.full": {
    readonly input: {
      readonly threadId: string;
      readonly itemId: string;
      readonly sourceThreadId?: string;
    };
    readonly output: AgentTurnItem | null;
  };
  /** Lossless, resumable canonical item content; never constrained by whole-item transport size. */
  readonly "thread.item.content": {
    readonly input: {
      readonly threadId: string;
      readonly itemId: string;
      readonly runId?: string | null;
      readonly sourceThreadId?: string;
      readonly format?: "text" | "json";
      readonly textOffset?: number;
      readonly maxChars?: number;
    };
    readonly output:
      | (AgentItemContentSlice & {
          readonly reference: import("./HistoryRead.ts").HistoryItemReference;
        })
      | null;
  };
  readonly "events.observe": {
    readonly input: {
      readonly threadId?: string;
      readonly afterSequence?: number;
      readonly eventTypes?: ReadonlyArray<OrchestrationV2DomainEvent["type"]>;
      /** Observe subagent and queue updates below this Thread, plus its delegation settings. */
      readonly subagentTree?: boolean;
      /**
       * A transcript reader holds every item it was sent: live items arrive as patches against
       * its copy, and assistant message records, which repeat item text, are not sent.
       */
      readonly delivery?: "transcript" | "invalidation";
    };
    readonly output: {
      readonly subscribed: true;
      readonly subscriptionId: string;
      readonly afterSequence: number;
    };
  };
  readonly "sessions.search-native": {
    readonly input: import("../orchestration-v2/NativeSearchHistory.ts").NativeSearchHistoryInput;
    readonly output: import("../orchestration-v2/NativeSearchHistory.ts").NativeSearchHistoryState;
  };
  readonly "sessions.search": {
    readonly input: import("../orchestration-v2/SessionSearch.ts").SessionSearchInput;
    readonly output: import("../orchestration-v2/SessionSearch.ts").SessionSearchPage;
  };
  readonly "sessions.search-resolve": {
    readonly input: import("../orchestration-v2/SessionSearch.ts").SessionSearchResolveInput;
    readonly output: import("../orchestration-v2/SessionSearch.ts").SessionSearchResolvePage;
  };
  readonly "sessions.metadata": {
    readonly input: { readonly threadIds: readonly string[] };
    readonly output: readonly import("../orchestration-v2/SessionMetadata.ts").SessionExecutionMetadata[];
  };
  readonly "sessions.catalog": {
    readonly input: import("../orchestration-v2/SessionCatalog.ts").SessionCatalogInput;
    readonly output: import("../orchestration-v2/SessionCatalog.ts").SessionCatalogPage;
  };
  /**
   * Non-idle roots from live-state SQL indexes: active Runs, user attention, delegated/native
   * background work, or completions that will wake the root. Child questions never require user
   * attention; live delegated approvals do, except provider-native children that ask on their
   * parent. Side-chat attention also reaches its source. Idle roots are absent. `rootThreadIds`
   * point-reads those roots; otherwise pages follow `cursor`.
   */
  readonly "execution.activity": {
    readonly input: {
      readonly cursor?: string;
      readonly limit?: number;
      readonly rootThreadIds?: readonly string[];
    };
    readonly output: {
      readonly snapshotSequence: number;
      readonly items: readonly AgentRootActivity[];
      readonly nextCursor: string | null;
    };
  };
  readonly "execution.observe": {
    readonly input: { readonly threadId?: string; readonly afterSequence?: number };
    readonly output: {
      readonly subscribed: true;
      readonly subscriptionId: string;
      readonly afterSequence: number;
    };
  };
  readonly "events.unobserve": {
    readonly input: { readonly subscriptionId: string };
    readonly output: { readonly unsubscribed: true };
  };
  /** Reading keeps the usage ledger current while someone is looking at it. */
  readonly "usage.history.read": {
    readonly input: {
      readonly timeZone: string;
      readonly origin: import("../../../../src/shared/usage-history.ts").UsageOrigin;
      readonly sources: readonly import("../../../../src/shared/usage-history.ts").UsageSource[];
    };
    readonly output: import("../../../../src/shared/usage-history.ts").UsageHistorySnapshot;
  };
  readonly "usage.history.access.read": {
    readonly input: Record<string, never>;
    readonly output: import("../../../../src/shared/usage-history.ts").AgentHistoryAccessState;
  };
  /** Granting allows reading provider history; withdrawing also forgets what was read. */
  readonly "usage.history.access.set": {
    readonly input: { readonly granted: boolean };
    readonly output: import("../../../../src/shared/usage-history.ts").AgentHistoryAccessState;
  };
  /**
   * Claude Code conversations held outside Nodex. Granting access creates their store; withdrawing
   * deletes it with everything that was read.
   */
  readonly "external-history.state": {
    readonly input: { readonly homes: readonly string[] };
    readonly output: import("../external-history/ExternalHistory.ts").ExternalHistoryState;
  };
  readonly "external-history.access.set": {
    readonly input: { readonly granted: boolean };
    readonly output: null;
  };
  /** Starts reading what changed in these homes, in the background, if access is granted. */
  readonly "external-history.refresh": {
    readonly input: { readonly homes: readonly string[] };
    readonly output: null;
  };
  /** Conversations a search may return, newest first, without those Nodex shows as its own chats. */
  readonly "external-history.catalog": {
    readonly input: Record<string, never>;
    readonly output: readonly import("../external-history/ExternalHistory.ts").ExternalConversation[];
  };
  readonly "external-history.search": {
    readonly input: import("../orchestration-v2/SessionSearch.ts").SessionSearchInput;
    readonly output: import("../orchestration-v2/SessionSearch.ts").SessionSearchPage;
  };
  readonly "external-history.read": {
    readonly input: import("../external-history/ExternalHistory.ts").ExternalConversationReadInput;
    readonly output:
      | import("../external-history/ExternalHistory.ts").ExternalConversationPage
      | null;
  };
  /**
   * Host only: lets one window read here. A reader presenting the token whose SHA-256 is
   * `tokenHash` (lowercase hex) from exactly `origin` is admitted at the returned `url`.
   */
  readonly "readers.grant": {
    readonly input: {
      readonly grantId: string;
      readonly tokenHash: string;
      readonly origin: string;
    };
    readonly output: { readonly url: string };
  };
  /** Host only: ends a grant and closes the readers connected with it. */
  readonly "readers.revoke": {
    readonly input: { readonly grantId: string };
    readonly output: { readonly revoked: boolean };
  };
  /** Readers connected now. A connected reader is a window reading, which keeps the process. */
  readonly "readers.activity": {
    readonly input: Record<string, never>;
    readonly output: { readonly open: number };
  };
  readonly "runtime.identity": {
    readonly input: Record<string, never>;
    readonly output: AgentRuntimeIdentity;
  };
  readonly shutdown: {
    readonly input: Record<string, never>;
    readonly output: { readonly stopped: true };
  };
}

export type AgentRuntimeMethod = keyof AgentRuntimeOperations;

/**
 * Whether a person waits for a request. It follows where the sending work began: `interactive`
 * under someone's own action, such as opening a chat or sending a message, and `background`
 * for everything Nodex does on its own, such as monitors and reconciliation.
 */
export type AgentRuntimeRequestClass = "interactive" | "background";

export type AgentRuntimeRequest = {
  readonly [M in AgentRuntimeMethod]: {
    readonly id: string;
    readonly method: M;
    readonly input: AgentRuntimeOperations[M]["input"];
    /** Absent means background. */
    readonly class?: AgentRuntimeRequestClass;
  };
}[AgentRuntimeMethod];

export type AgentRuntimeResponse =
  | { readonly id: string; readonly success: true; readonly output: unknown }
  | {
      readonly id: string;
      readonly success: false;
      readonly error: {
        readonly message: string;
        readonly tag?: string;
        readonly code?: string;
        readonly retryable?: boolean;
        readonly reason?: string;
        /** The Mods whose guards stopped a message before it was stored. */
        readonly heldBy?: readonly AgentModRef[];
        readonly acp?: import("./AcpManagementContract.ts").AgentAcpFailure;
      };
    };

export interface AgentHostTool {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly annotations?: Readonly<Record<string, unknown>>;
  readonly requiredCapability?: import("../mcp/McpInvocationContext.ts").McpCapability;
}

export type AgentHostTurnIdentity = AgentWire<HostTurnIdentity> & {
  readonly runtimeId: string;
  readonly runtimeGeneration: string;
};
export type AgentHostNativeSessionIdentity = AgentWire<HostNativeSessionIdentity> & {
  readonly runtimeId: string;
  readonly runtimeGeneration: string;
};
export type AgentHostExecutionIdentity = AgentHostTurnIdentity | AgentHostNativeSessionIdentity;
export type AgentHostToolIdentity = AgentHostExecutionIdentity & {
  readonly nativeCallId?: string;
  readonly nativeCallKey?: string;
  readonly mcpClientId?: number;
  readonly mcpRequestId?: string | number;
  readonly requestMetadata?: Readonly<Record<string, unknown>>;
};
export type RuntimeMessageInvocation =
  typeof import("@nodex/provider-core/server/ExecutionHost").RuntimeMessageInvocation.Type;

/** The thread a prewarmed native session will serve, and what that thread's next turn is told. */
export interface AgentHostThreadPrewarm {
  readonly rootThreadId: string;
  readonly guidance: ThreadGuidance;
}

export interface AgentSideChatPromotion {
  readonly sessionId: string;
  readonly requestId: string;
  readonly operationId: string;
  readonly memberProof?: string;
}

export type AgentHostRequest =
  | {
      readonly type: "host.request";
      readonly id: string;
      readonly operation: "session.promote-side-chat";
      readonly identity: { readonly runtimeId: string; readonly runtimeGeneration: string };
      readonly threadId: string;
      readonly promotion: AgentSideChatPromotion;
    }
  | {
      readonly type: "host.request";
      readonly id: string;
      readonly operation: "message.admit";
      readonly identity: { readonly runtimeId: string; readonly runtimeGeneration: string };
      readonly message: import("@nodex/provider-core/server/ExecutionHost").RuntimeMessageAdmission;
    }
  /** Answered with a `CheckedMessage`. */
  | {
      readonly type: "host.request";
      readonly id: string;
      readonly operation: "message.check";
      readonly identity: { readonly runtimeId: string; readonly runtimeGeneration: string };
      readonly message: import("@nodex/provider-core/server/ExecutionHost").MessageCheck;
    }
  /** Answered with a `RewrittenMessage`. */
  | {
      readonly type: "host.request";
      readonly id: string;
      readonly operation: "message.rewrite";
      readonly identity: { readonly runtimeId: string; readonly runtimeGeneration: string };
      readonly message: import("@nodex/provider-core/server/ExecutionHost").MessageRewrite;
    }
  | {
      readonly type: "host.request";
      readonly id: string;
      readonly operation: "plugins.open";
      readonly identity: { readonly runtimeId: string; readonly runtimeGeneration: string };
      readonly attachmentId: string;
      readonly request: import("@nodex/provider-core/server/ExecutionHost").OpenSessionPluginsRequest;
    }
  | {
      readonly type: "host.request";
      readonly id: string;
      readonly operation: "plugins.revision";
      readonly identity: { readonly runtimeId: string; readonly runtimeGeneration: string };
      readonly attachmentId: string;
    }
  | {
      readonly type: "host.request";
      readonly id: string;
      readonly operation: "plugins.close";
      readonly identity: { readonly runtimeId: string; readonly runtimeGeneration: string };
      readonly attachmentId: string;
    }
  | {
      readonly type: "host.request";
      readonly id: string;
      readonly operation: "turn.prepare";
      readonly identity: AgentHostTurnIdentity;
    }
  | {
      readonly type: "host.request";
      readonly id: string;
      readonly operation: "turn.confirm";
      readonly identity: AgentHostTurnIdentity;
    }
  | {
      readonly type: "host.request";
      readonly id: string;
      readonly operation: "thread.prepare";
      readonly identity: {
        readonly runtimeId: string;
        readonly runtimeGeneration: string;
        readonly threadId: string;
        readonly providerInstanceId: string;
        readonly nativeDriver: string;
      };
      readonly cwd: string | null;
      readonly forMcp?: true;
      readonly prewarm?: AgentHostThreadPrewarm;
      /** The chat's system prompt leaves Nodex's tools out. */
      readonly nodexTools?: false;
      /** The provider instance's models that hear audio, which tools that record may serve. */
      readonly audioModels?: readonly string[];
    }
  | {
      readonly type: "host.request";
      readonly id: string;
      readonly operation: "desktop.skill-roots";
      readonly cwd: string | null;
      readonly identity: {
        readonly runtimeId: string;
        readonly runtimeGeneration: string;
        readonly providerInstanceId: string;
        readonly nativeDriver: string;
      };
    }
  | (DesktopTurnObservation & {
      readonly type: "host.request";
      readonly id: string;
      readonly operation: "turn.native";
      readonly identity: AgentHostTurnIdentity;
      readonly nativeThreadId: string;
      readonly nativeTurnId: string;
      readonly turnKey?: string;
    })
  | {
      readonly type: "host.request";
      readonly id: string;
      readonly operation: "tool.call";
      readonly identity: AgentHostToolIdentity;
      readonly desktopToolAttachment?: DesktopToolAttachment;
      readonly tool: string;
      readonly input: unknown;
    };
export type AgentHostResult =
  | {
      readonly type: "host.result";
      readonly id: string;
      readonly success: true;
      readonly output: unknown;
    }
  | {
      readonly type: "host.result";
      readonly id: string;
      readonly success: false;
      readonly error: {
        readonly message: string;
        readonly code?:
          | typeof NODEX_FAILURE_CODES.claudeCodeUnavailable
          | typeof NODEX_FAILURE_CODES.messageAdmissionMissing
          | typeof NODEX_FAILURE_CODES.messageHeld;
        /** False when the Host will refuse the same request again. */
        readonly retryable?: boolean;
        /** The Mods whose guards stopped a message, with `messageHeld`. */
        readonly heldBy?: readonly AgentModRef[];
      };
    };

export type AgentRuntimeNotification =
  | {
      readonly type: "host.cancel";
      readonly id: string;
      readonly runtimeId: string;
      readonly runtimeGeneration: string;
    }
  | {
      readonly type: "native.voice.event";
      readonly claimId: string;
      readonly source: AgentNativeSource;
      readonly notification: { readonly method: string; readonly params: unknown };
    }
  | {
      readonly type: "native.voice.closed";
      readonly claimId: string;
      readonly source: AgentNativeSource;
    }
  | AgentHostRequest
  /** An execution fact for the Desktop Host's product analytics; the Runtime never reports it. */
  | {
      readonly type: "product-analytics";
      readonly name: string;
      readonly properties: Readonly<Record<string, unknown>>;
    }
  | { readonly type: "prediction.changed"; readonly threadId: string }
  | { readonly type: "providers.changed" }
  | { readonly type: "ready"; readonly identity: AgentRuntimeIdentity }
  | {
      readonly type: "execution.native-session.closed";
      readonly runtimeId: string;
      readonly runtimeGeneration: string;
      readonly providerSessionId: string;
      readonly nativeGeneration: number;
      readonly incarnationId: string;
    }
  | {
      readonly type: "event.resume";
      readonly subscriptionId: string;
      readonly resume: AgentTranscriptResume;
    }
  | { readonly type: "event"; readonly subscriptionId: string; readonly event: AgentEvent }
  | {
      readonly type: "event.invalidation";
      readonly subscriptionId: string;
      readonly sequence: number;
    }
  /** A transcript subscription's next version of a live item it already holds. */
  | {
      readonly type: "event.item-patch";
      readonly subscriptionId: string;
      readonly sequence: number;
      readonly patch: ItemPatch;
    }
  | {
      readonly type: "execution.lifecycle";
      readonly subscriptionId: string;
      readonly runtimeGeneration: string;
      readonly sequence: number;
      readonly threadId: string;
      readonly eventType: "run.updated" | "thread.deleted";
      readonly runId?: string;
      readonly runStatus?: OrchestrationV2Run["status"];
    }
  /** Execution observation: a committed event may have changed this root's activity. */
  | { readonly type: "activity"; readonly rootThreadId: string; readonly sequence: number }
  | { readonly type: "event.error"; readonly subscriptionId: string; readonly message: string };
