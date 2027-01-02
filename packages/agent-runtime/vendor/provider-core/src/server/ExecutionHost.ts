import { NODEX_FAILURE_CODES } from "../failureCause.ts";
import type { SessionPlugins, SessionPluginsRequest } from "../../../../../../src/shared/agent-plugins/session-plugins.ts";
import type { DesktopToolActivity } from "./desktopToolActivity.ts";
import {
  OrchestrationV2MessageModChange,
  OrchestrationV2MessageMods,
  OrchestrationV2ModRef,
} from "@nodex/runtime-contracts";
import type {
  OrchestrationV2ProviderThread,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@nodex/runtime-contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { mergeProcessEnvironments } from "@nodex/runtime-shared/HostProcess";
import { isHostProviderVariable } from "./instanceEnvironment.ts";

/** Exact admitted native session incarnation and Run; never inferred from a reusable bearer. */
export interface HostTurnIdentity {
  readonly nativeDriver?: import("@nodex/runtime-contracts").ProviderDriverKind;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly attemptId: RunAttemptId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly providerSessionId: ProviderSessionId;
  readonly providerThreadId: OrchestrationV2ProviderThread["id"];
  readonly nativeGeneration: number;
  readonly nativeThreadRef: OrchestrationV2ProviderThread["nativeThreadRef"];
  readonly cwd: string | null;
}

/** Providers without causal tool metadata expose their real Session incarnation, with no invented Run. */
export type HostNativeSessionIdentity = Omit<HostTurnIdentity, "runId" | "attemptId"> & {
  readonly source: "native-session";
  readonly runId: null;
  readonly attemptId: null;
  readonly incarnationId: string;
};
export type DesktopTurnObservation =
  | { readonly phase: "started" }
  | { readonly phase: "ended"; readonly completed?: boolean }
  | { readonly phase: "activity"; readonly activity: DesktopToolActivity };

export type HostTurnIdentityReport = DesktopTurnObservation & {
  readonly identity: HostTurnIdentity;
  readonly nativeThreadId: string;
  readonly nativeTurnId: string;
  /** Stable across a native provider changing the Turn ID it uses for routing. */
  readonly turnKey?: string;
};

export type HostExecutionIdentity = HostTurnIdentity | HostNativeSessionIdentity;

/**
 * What a workspace's setup changed in its environment: variables it set and variables it
 * removed. A process started in that workspace applies both on top of its own environment.
 */
export interface HostWorkspaceEnvironment {
  readonly set: Readonly<Record<string, string>>;
  readonly exclude: readonly string[];
}

/**
 * The host's Desktop Tool runtime for a provider that connects MCP servers itself. The server is
 * launched exactly as given, because native tool peers verify its signed process ancestry.
 */
export interface HostDesktopTools {
  readonly server: {
    /**
     * Launches with the same key start the same server, whatever else they differ in: chats share
     * a running one, and a chat keeps its own.
     */
    readonly key: string;
    readonly command: string;
    readonly args: readonly string[];
    readonly env: Readonly<Record<string, string>>;
  };
  /** Local plugin directories whose skills teach an agent to use the available tools. */
  readonly pluginRoots: readonly string[];
}

/** Routing and skill context for the shell that a native provider launches. */
export const HostCliShell = Schema.Struct({
  taskId: Schema.String,
  profileHome: Schema.optionalKey(Schema.String),
  bin: Schema.String,
  skill: Schema.String,
});
export type HostCliShell = typeof HostCliShell.Type;

/** Context returned by the host after admitting the Turn. */
export const HostTurnPreparation = Schema.Struct({
  instructions: Schema.optionalKey(Schema.String),
  cliShell: Schema.optionalKey(HostCliShell),
  sourceRoots: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type HostTurnPreparation = typeof HostTurnPreparation.Type;

/** What a host contributes to a native thread as it starts, resumes or forks. */
export interface HostThreadPreparation {
  readonly launch?: HostTurnPreparation;
  readonly config?: Readonly<Record<string, unknown>>;
  readonly environment?: HostWorkspaceEnvironment;
  readonly desktopTools?: HostDesktopTools;
  readonly decisionRun?: true;
}

/** The environment with a workspace's setup changes applied. */
export const withWorkspaceEnvironment = (
  environment: NodeJS.ProcessEnv,
  workspace: HostWorkspaceEnvironment | undefined,
  isolateProviderCredentials = false,
  platform = process.platform,
): NodeJS.ProcessEnv => {
  if (workspace === undefined) return environment;
  const removed = Object.fromEntries(workspace.exclude.map((name) => [name, undefined]));
  if (!isolateProviderCredentials) {
    return mergeProcessEnvironments(platform, environment, removed, workspace.set);
  }
  // Workspace setup can supply tools and project variables, but cannot redirect managed billing
  // or restore a native account home. Managed launch values remain authoritative.
  const reserved = (name: string) =>
    isHostProviderVariable(name) ||
    /^(?:HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|XDG_CONFIG_HOME)$/iu.test(name);
  const workspaceChanges = (values: Readonly<NodeJS.ProcessEnv>) =>
    Object.fromEntries(Object.entries(values).filter(([name]) => !reserved(name)));
  return mergeProcessEnvironments(
    platform,
    environment,
    workspaceChanges(removed),
    workspaceChanges(workspace.set),
  );
};

export class ExecutionHostError extends Schema.TaggedError<ExecutionHostError>()(
  "ExecutionHostError",
  {
    operation: Schema.String,
    message: Schema.String,
    code: Schema.optionalKey(Schema.Literals([
      NODEX_FAILURE_CODES.claudeCodeUnavailable,
      NODEX_FAILURE_CODES.messageAdmissionMissing,
      NODEX_FAILURE_CODES.messageHeld,
    ])),
    /** False when the Host will refuse the same request again. */
    retryable: Schema.optionalKey(Schema.Boolean),
    /** With `messageHeld`, the Mods that held the message. */
    heldBy: Schema.optionalKey(Schema.Array(OrchestrationV2ModRef)),
  },
) {}

export interface SessionPluginAttachment {
  /** Null when the Session receives no plugins, including while the Host cannot prepare them. */
  readonly plugins: SessionPlugins | null;
  /**
   * The plugin revision the Session should run now; null when none is available. A revision
   * that differs from `plugins.revision` asks the backend to reopen at its next safe point.
   */
  readonly revision: Effect.Effect<string | null>;
}

export interface OpenSessionPluginsRequest extends SessionPluginsRequest {
  /** Forks may open the native target before its Nodex Session has been committed. */
  readonly sourceThreadId?: string;
}

export const RuntimeMessageInvocation = Schema.Struct({
  memberProof: Schema.optionalKey(Schema.String),
  senderThreadId: Schema.optionalKey(Schema.String),
  senderRunId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export const MessageInvocation = Context.Reference<typeof RuntimeMessageInvocation.Type>(
  "@nodex/provider-core/ExecutionHost/MessageInvocation",
  { defaultValue: () => ({}) },
);

export type RuntimeMessageAdmission = {
  readonly rootThreadId: string;
  readonly messageId: string;
  readonly requester:
    | { readonly kind: "member"; readonly proof?: string }
    | {
        readonly kind: "agent";
        readonly threadId: string;
        readonly rootThreadId?: string;
        readonly runId: string | null;
      }
    | { readonly kind: "continuation"; readonly runId: string }
    | { readonly kind: "automation" };
};

type MessageAdmissionHost =
  | {
      /** A product Host binds Sessions in Core and must admit their Member input. */
      readonly threadCreationOwner: "host";
      readonly admitMessage: (input: RuntimeMessageAdmission) => Effect.Effect<void, ExecutionHostError>;
    }
  | { readonly threadCreationOwner?: "execution"; readonly admitMessage?: undefined };

/** Everything in a message that reaches its Agent as words. */
export interface MessageWords {
  readonly text: string;
  /** Answers, context records and pasted texts, one entry for each string in them. */
  readonly parts: readonly string[];
}

/** Words that enter a chat. Mods' guards see them before the Runtime stores anything. */
export interface MessageCheck extends MessageWords {
  /** The chat's root Thread, which decides the Project and so the Mods. */
  readonly rootThreadId: string;
  /** Who wrote the words, from admission and never from the words. */
  readonly from: "person" | "automation" | "agent";
  /** Mods the person left out of this message. */
  readonly without: readonly string[];
  /** Whether rewrites may follow. Answers and slash commands are only guarded. */
  readonly rewritable: boolean;
}

export const CheckedMessage = Schema.Struct({
  text: Schema.String,
  /** One entry for each that was asked about, in the same order. */
  parts: Schema.Array(Schema.String),
  /** What was hidden, and which Mods will rewrite the message. Absent when no Mod took part. */
  mods: Schema.optionalKey(
    Schema.Struct({
      changes: OrchestrationV2MessageMods.fields.changes,
      rewriting: OrchestrationV2MessageMods.fields.rewriting,
    }),
  ),
});
export type CheckedMessage = typeof CheckedMessage.Type;

/** A stored message about to reach its Agent. */
export interface MessageRewrite extends Pick<MessageCheck, "rootThreadId" | "from" | "without"> {
  readonly messageId: string;
  /** The checked words. */
  readonly text: string;
  readonly rewriting: NonNullable<OrchestrationV2MessageMods["rewriting"]>;
}

export const RewrittenMessage = Schema.Struct({
  text: Schema.String,
  /** Notes Mods added beside the words, checked like the words. */
  notes: Schema.Array(
    Schema.Struct({ ...OrchestrationV2ModRef.fields, text: Schema.String }),
  ),
  changes: Schema.Array(OrchestrationV2MessageModChange),
});
export type RewrittenMessage = typeof RewrittenMessage.Type;

/** Lets a Host's Mods take part in messages. Without it, messages pass unchanged. */
export interface MessageModHost {
  /**
   * Fails with `NODEX_FAILURE_CODES.messageHeld` when a guard stops the message or cannot check
   * it. The message is then not stored.
   */
  readonly checkMessage: (input: MessageCheck) => Effect.Effect<CheckedMessage, ExecutionHostError>;
  /** Waits for the Mods' rewrites. A rewrite that fails is a change that says so. */
  readonly rewriteMessage: (
    input: MessageRewrite,
  ) => Effect.Effect<RewrittenMessage, ExecutionHostError>;
}

/** Which guidance a chat receives beside its Agent's main prompt. */
export interface ThreadGuidance {
  /** Nodex's tools, and how to use them. */
  readonly nodex: boolean;
  /** The person's own instructions. */
  readonly personal: boolean;
  /**
   * Hand-offs and reviews, for a chat that directs work: tasks it delegated and side chats do their
   * own part instead, and a chat without Nodex's tools cannot delegate.
   */
  readonly directsWork: boolean;
}

/** Where an Agent keeps the steps the person follows: its provider's own list, or `update_steps`. */
export type StepList = "provider" | "nodex";

/** A host may admit a Turn and supply trusted CLI/skill context before native execution. */
export class ExecutionHost extends Context.Reference<{
  /** Physical host generation fences persisted observations across process restarts. */
  readonly runtimeGeneration?: string;
  readonly messageMods?: MessageModHost;
  readonly registerNativeSession?: (identity: {
    readonly credentialId: string;
    readonly providerSessionId: ProviderSessionId;
    readonly nativeGeneration: number;
  }) => Effect.Effect<void, never, Scope.Scope>;
  /** Attached host toolsets; omitted by hosts that own the complete tool registry. */
  readonly toolAvailability?: { readonly browser: boolean; readonly device: boolean };
  readonly orchestrationInstructions?: (agent: {
    /** Null for an Agent that lists no steps. */
    readonly stepList: StepList | null;
  }) => string;
  readonly captureNativeToolCall?: (input: {
    readonly identity: HostTurnIdentity;
    readonly nativeCallId: string;
    /** The provider ran this call in a child while lending it the parent execution. */
    readonly nativeSubagent?: true;
    readonly nativeThreadId?: string;
    readonly nativeTurnId?: string;
  }) => Effect.Effect<string, ExecutionHostError>;
  readonly releaseNativeToolCall?: (token: string) => Effect.Effect<void>;
  /** Refresh the Host hold fence if attribution began before the startup checkpoint settled. */
  readonly confirmTurn?: (identity: HostTurnIdentity) => Effect.Effect<void, ExecutionHostError>;
  readonly prepareTurn: (
    identity: HostTurnIdentity,
  ) => Effect.Effect<HostTurnPreparation & { readonly identity?: HostTurnIdentity }, ExecutionHostError>;
  /**
   * Provider configuration the host contributes whenever a native thread starts, resumes or
   * forks, such as desktop tools that live outside the execution process, and the environment
   * its workspace setup prepared for the working directory.
   */
  readonly prepareThread?: (input: {
    readonly threadId: ThreadId;
    readonly providerInstanceId: ProviderInstanceId;
    readonly nativeDriver: import("@nodex/runtime-contracts").ProviderDriverKind;
    readonly cwd: string | null;
    /** Resolve the MCP credential scope before provisioning native tools or launch resources. */
    readonly forMcp?: true;
    /** The thread a prewarmed native session will serve, which decides what it launches with. */
    readonly prewarm?: {
      readonly rootThreadId: ThreadId;
      readonly guidance: ThreadGuidance;
    };
    /** The chat's system prompt leaves Nodex's tools out, desktop tools among them. */
    readonly nodexTools?: false;
    /** The provider instance's models that hear audio, which tools that record may serve. */
    readonly audioModels?: readonly string[];
  }) => Effect.Effect<HostThreadPreparation, ExecutionHostError>;
  /**
   * Only a Codex Session fails when its plugins cannot be resolved, because its thread needs
   * the plugin scope to start. Other Sessions then receive no plugins and reply anyway.
   */
  readonly openPlugins?: (
    request: OpenSessionPluginsRequest,
  ) => Effect.Effect<SessionPluginAttachment, ExecutionHostError, Scope.Scope>;
  /** Desktop activity is addressed by its captured execution and opaque Desktop Turn. */
  readonly observeNativeTurn?: (input: HostTurnIdentityReport) => Effect.Effect<void>;
} & MessageAdmissionHost>("@nodex/provider-core/server/ExecutionHost", {
  defaultValue: () => ({ prepareTurn: () => Effect.succeed({}) }),
}) {}

/** Captured at authenticated MCP ingress; native execution identities cannot drift. */
export class McpTurnAdmission extends Context.Reference<{
  readonly actor: (HostExecutionIdentity & { readonly runtimeId: string; readonly runtimeGeneration: string; readonly nativeCallId?: string; readonly nativeCallKey?: string }) | undefined;
  readonly requestId: string | number | undefined;
  readonly assertCurrent: () => Effect.Effect<void, ExecutionHostError>;
  /** Completes when this captured execution is cancelled or its authority is replaced. */
  readonly awaitRevoked?: Effect.Effect<void>;
} | undefined>("@nodex/provider-core/server/McpTurnAdmission", { defaultValue: () => undefined }) {}


/** Bind the actual tool handler, including work that outlives the provider's foreground call. */
export const withMcpTurnLifetime = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.flatMap(McpTurnAdmission, (admission) => admission?.awaitRevoked === undefined
    ? effect
    : Effect.raceFirst(effect, admission.awaitRevoked.pipe(Effect.andThen(Effect.interrupt))));
