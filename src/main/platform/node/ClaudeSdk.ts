import { readClaudeWebSearchResults } from "@nodex/agent-runtime/claude-web-search";
import type { claudeAgent } from "../../../shared/agents/claude";
import type { AgentProfile } from "../../../shared/agents/profiles";
import { readClaudeHistoryRecords, readClaudeHistoryRecord } from "./ClaudeHistoryRecords";
// @effect-diagnostics asyncFunction:off
import { isAbsolute, join } from "node:path";
import { Worker } from "node:worker_threads";
import type {
  Options,
  SDKSessionInfo,
  ModelInfo,
  SlashCommand,
  Settings,
} from "@anthropic-ai/claude-agent-sdk";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type { AgentPromptImage } from "../../../shared/agent-conversation";
import type { AgentToolOutput } from "../../../shared/agent-tool-output";
import type {
  ClaudeRuntimeDiagnostics,
  ClaudeResolvedIntelligence,
} from "../../../shared/claude-models";
import { agentRuntimeError, AgentRuntimeError } from "../../agent-backend/AgentRuntimeError";
import type {
  ClaudeNativeAnswers,
  ClaudeNativeHistoryPage,
  ClaudeNativeOperation,
  ClaudeNativeRequestFor,
  ClaudeNativeWorkerAnswer,
  ClaudeNativeWorkerData,
} from "../../claude-native-worker/claude-native-worker-protocol";
import { resolveClaudeLaunch } from "./ClaudeExecutable";
import { hostEnvironmentHome } from "./HostExecutableSearch";
import { resolveClaudeIntelligence } from "./ClaudeIntelligence";
import { HostShellEnvironment } from "../../host-runtime/HostShellEnvironment";
import { MainConfig } from "../../app/MainConfig";
import { claudeSdkModuleUrl } from "./ClaudeSdkModule";

export interface ClaudeSdkDiscovery {
  readonly models: readonly ModelInfo[];
  readonly commands: readonly SlashCommand[];
  readonly diagnostics: ClaudeRuntimeDiagnostics;
  readonly intelligence: ClaudeResolvedIntelligence;
}
export interface ClaudeSdkDiscoveryInput {
  readonly instance: AgentProfile<typeof claudeAgent.driver>;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly allowPathDiscovery?: boolean;
  readonly cwd: string;
}
interface HistoryInput extends ClaudeSdkDiscoveryInput {
  readonly sessionId: string;
}
export type ClaudeNativeScopeInput = Pick<ClaudeSdkDiscoveryInput, "instance" | "environment">;
export class ClaudeSdk extends Context.Service<
  ClaudeSdk,
  {
    readonly nativeHome: (
      input: ClaudeNativeScopeInput,
    ) => Effect.Effect<string, AgentRuntimeError>;
    readonly listSessions: (
      input: ClaudeNativeScopeInput,
      page: { readonly offset: number; readonly limit: number },
    ) => Effect.Effect<readonly SDKSessionInfo[], AgentRuntimeError>;
    readonly sessionInfo: (
      input: ClaudeNativeScopeInput,
      sessionId: string,
    ) => Effect.Effect<SDKSessionInfo | null, AgentRuntimeError>;
    readonly discover: (
      input: ClaudeSdkDiscoveryInput,
    ) => Effect.Effect<ClaudeSdkDiscovery, AgentRuntimeError, Scope.Scope>;
    readonly configuration: (
      input: Pick<ClaudeSdkDiscoveryInput, "instance" | "environment" | "cwd"> & {
        readonly userSettingsOnly?: boolean;
      },
    ) => Effect.Effect<
      Pick<Settings, "skillOverrides"> & {
        readonly skillOverrideSources?: readonly {
          readonly source: "user" | "project" | "local" | "managed" | "flag";
          readonly path?: string;
          readonly skillOverrides?: Settings["skillOverrides"];
          readonly hasPolicyHelper: boolean;
        }[];
      },
      AgentRuntimeError
    >;
    readonly historyPage: (
      input: HistoryInput,
      page?: { readonly before?: string; readonly limit?: number },
    ) => Effect.Effect<ClaudeNativeHistoryPage, AgentRuntimeError>;
    readonly historyImage: (
      input: HistoryInput,
      nativeMessageId: string,
      index: number,
    ) => Effect.Effect<AgentPromptImage, AgentRuntimeError>;
    readonly historyToolOutput: (
      input: HistoryInput,
      nativeMessageId: string,
      toolUseId: string,
    ) => Effect.Effect<AgentToolOutput, AgentRuntimeError>;
  }
>()("nodex/main/platform/node/ClaudeSdk") {}

const failure = (operation: string, cause: unknown) =>
  Schema.is(AgentRuntimeError)(cause)
    ? cause
    : agentRuntimeError({
        operation: `Claude ${operation}`,
        reason:
          cause && typeof cause === "object" && "_tag" in cause && cause._tag === "TimeoutError"
            ? "timeout"
            : cause &&
                typeof cause === "object" &&
                "code" in cause &&
                cause.code === "NODEX_NATIVE_SESSION_NOT_FOUND"
              ? "resource-not-found"
              : operation === "launch"
                ? "spawn"
                : operation === "initialize"
                  ? "initialize"
                  : "request",
        retryable: false,
        cause,
      });

/** Only an explicit instance directory overrides native account selection; it never changes HOME. */
export const claudeEnvironment = (
  environment: Readonly<Record<string, string | undefined>>,
  instance: AgentProfile<typeof claudeAgent.driver>,
): Record<string, string | undefined> => {
  const result = { ...environment };
  delete result.CLAUDECODE;
  delete result.CLAUDE_CODE_ENTRYPOINT;
  if (!instance.settings.configDirectory) return result;
  const directory = instance.settings.configDirectory.startsWith("~/")
    ? join(hostEnvironmentHome(environment) ?? "", instance.settings.configDirectory.slice(2))
    : instance.settings.configDirectory;
  if (
    !isAbsolute(directory) &&
    !/^[A-Za-z]:[\\/]/u.test(directory) &&
    !directory.startsWith("\\\\")
  )
    throw new Error("Claude config directory must be absolute or start with ~/.");
  result.CLAUDE_CONFIG_DIR = directory;
  return result;
};
/** Native discovery can inspect configuration but cannot submit work or acquire application tools. */
export const claudeDiscoveryOptions = (
  input: ClaudeSdkDiscoveryInput,
  executable: string,
): Options => {
  const environment = claudeEnvironment(input.environment, input.instance);
  environment.ENABLE_CLAUDEAI_MCP_SERVERS = "false";
  delete environment.FORCE_CODE_TERMINAL;
  environment.CLAUDE_CODE_AUTO_CONNECT_IDE = "0";
  environment.CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL = "1";
  return {
    cwd: input.cwd,
    pathToClaudeCodeExecutable: executable,
    env: environment,
    settingSources: ["user", "project", "local"],
    systemPrompt: { type: "preset", preset: "claude_code" },
    tools: [],
    allowedTools: [],
    permissionMode: "dontAsk",
    allowDangerouslySkipPermissions: false,
    persistSession: false,
    settings: { disableAllHooks: true },
    // Discovery also reads Claude Code versions that cannot take settings over stdin.
    settingsDelivery: "argv",
    mcpServers: {},
    strictMcpConfig: true,
  };
};
const discover = Effect.fn("ClaudeSdk.discover")(function* (
  input: ClaudeSdkDiscoveryInput,
  executable: string,
  moduleUrl: string,
) {
  const sdk = yield* Effect.tryPromise({
    try: () => import(moduleUrl) as Promise<typeof import("@anthropic-ai/claude-agent-sdk")>,
    catch: (cause) => failure("load SDK", cause),
  });
  const session = yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        sdk.query({
          prompt: Stream.toAsyncIterable(Stream.never),
          options: claudeDiscoveryOptions(input, executable),
        }),
      catch: (cause) => failure("launch", cause),
    }),
    (resource) => Effect.sync(() => resource.close()),
  );
  const call = <A>(operation: string, evaluate: () => Promise<A>) =>
    Effect.tryPromise({ try: evaluate, catch: (cause) => failure(operation, cause) }).pipe(
      Effect.timeout("30 seconds"),
      Effect.mapError((cause) => failure(operation, cause)),
    );
  const initialized = yield* call("initialize", () => session.initializationResult());
  const nativeSettings = session as typeof session & { getSettings?: () => Promise<unknown> };
  const settings =
    typeof nativeSettings.getSettings === "function"
      ? yield* call("intelligence read", () => nativeSettings.getSettings!()).pipe(
          Effect.catch(() => Effect.void),
        )
      : undefined;
  return {
    models: initialized.models ?? [],
    commands: initialized.commands ?? [],
    intelligence: resolveClaudeIntelligence({
      settings,
      models: initialized.models ?? [],
      customModels: input.instance.settings.customModels,
      environment: claudeEnvironment(input.environment, input.instance),
      acknowledged: {},
      ...(initialized.fast_mode_state ? { fastState: initialized.fast_mode_state } : {}),
    }),
    diagnostics: {
      health: {
        status: "unknown",
        executable,
        version: null,
        account: initialized.account ?? null,
        error: null,
      },
      agents: (initialized.agents ?? []).map((agent) => ({
        name: agent.name,
        description: agent.description,
      })),
      mcpServers: [],
      capabilities: [],
    },
  } satisfies ClaudeSdkDiscovery;
});

const nativeOperations = ({
  moduleUrl,
  workerPath,
}: {
  readonly moduleUrl: string;
  readonly workerPath: string;
}) => {
  // Native history reads process.env; a bounded worker isolates each account without mutating Main.
  const ask = <O extends ClaudeNativeOperation>(
    { environment, instance }: ClaudeNativeScopeInput,
    request: ClaudeNativeRequestFor<O>,
  ): Effect.Effect<ClaudeNativeAnswers[O], AgentRuntimeError> =>
    Effect.callback<ClaudeNativeAnswers[O], AgentRuntimeError>((resume) => {
      const worker = new Worker(workerPath, {
        name: "claude-native",
        env: claudeEnvironment(environment, instance),
        workerData: { moduleUrl, request } satisfies ClaudeNativeWorkerData,
        resourceLimits: { maxOldGenerationSizeMb: 128 },
      });
      const fail = (cause: unknown) => resume(Effect.fail(failure(request.operation, cause)));
      worker.once("message", (answer: ClaudeNativeWorkerAnswer) => {
        if (answer.ok) resume(Effect.succeed(answer.value as ClaudeNativeAnswers[O]));
        else fail(Object.assign(new Error(answer.message), { code: answer.code }));
      });
      worker.once("error", fail);
      worker.once("exit", (code) => fail(new Error(`Native history worker exited (${code})`)));
      return Effect.promise(() => worker.terminate()).pipe(Effect.asVoid);
    }).pipe(
      Effect.timeout("30 seconds"),
      Effect.mapError((cause) => failure(request.operation, cause)),
    );
  const historyPage: ClaudeSdk["Service"]["historyPage"] = (input, page) =>
    Effect.gen(function* () {
      const home = yield* nativeHome(input);
      const selected = yield* Effect.tryPromise({
        try: () => readClaudeHistoryRecords({ home, sessionId: input.sessionId, ...page }),
        catch: (cause) => failure("history", cause),
      });
      const history = yield* ask<"history">(input, {
        operation: "history",
        sessionId: input.sessionId,
        records: selected.entries,
        before: selected.before,
        hasMore: selected.hasMore,
      });
      // The SDK history reader returns message blocks without structured tool output.
      const resultsById = new Map(
        selected.entries.flatMap((entry) => {
          const results = readClaudeWebSearchResults(entry.toolUseResult);
          return entry.uuid && results.length
            ? [[entry.uuid, results.map((hit) => ({ ...hit, type: "web_search_result" }))] as const]
            : [];
        }),
      );
      return {
        ...history,
        messages: history.messages.map((message) => {
          const tool_use_result = resultsById.get(message.uuid);
          return tool_use_result ? { ...message, tool_use_result } : message;
        }),
      };
    });
  const historyImage: ClaudeSdk["Service"]["historyImage"] = (input, nativeMessageId, index) =>
    Effect.gen(function* () {
      const home = yield* nativeHome(input);
      const records = yield* Effect.tryPromise({
        try: () => readClaudeHistoryRecord({ home, sessionId: input.sessionId, nativeMessageId }),
        catch: (cause) => failure("image", cause),
      });
      return yield* ask<"image">(input, {
        operation: "image",
        sessionId: input.sessionId,
        records,
        nativeMessageId,
        index,
      });
    });
  const historyToolOutput: ClaudeSdk["Service"]["historyToolOutput"] = (
    input,
    nativeMessageId,
    toolUseId,
  ) =>
    Effect.gen(function* () {
      const home = yield* nativeHome(input);
      const records = yield* Effect.tryPromise({
        try: () => readClaudeHistoryRecord({ home, sessionId: input.sessionId, nativeMessageId }),
        catch: (cause) => failure("tool-output", cause),
      });
      return yield* ask<"tool-output">(input, {
        operation: "tool-output",
        sessionId: input.sessionId,
        records,
        nativeMessageId,
        toolUseId,
      });
    });
  const configuration: ClaudeSdk["Service"]["configuration"] = (input) =>
    ask<"configuration">(input, {
      operation: "configuration",
      cwd: input.cwd,
      userSettingsOnly: input.userSettingsOnly ?? false,
    });
  const nativeHome: ClaudeSdk["Service"]["nativeHome"] = (input) =>
    ask<"home">(input, { operation: "home" });
  const listSessions: ClaudeSdk["Service"]["listSessions"] = (input, { limit, offset }) =>
    ask<"catalog">(input, { operation: "catalog", limit, offset });
  const sessionInfo: ClaudeSdk["Service"]["sessionInfo"] = (input, sessionId) =>
    ask<"session-info">(input, { operation: "session-info", sessionId });

  return {
    nativeHome,
    listSessions,
    sessionInfo,
    historyPage,
    configuration,
    historyImage,
    historyToolOutput,
  };
};
/** `workerPath` is the bundled `claude-native-worker`. */
export const live = ({ workerPath }: { readonly workerPath: string }) =>
  Layer.effect(
    ClaudeSdk,
    Effect.gen(function* () {
      const config = yield* MainConfig;
      const shellEnvironment = yield* HostShellEnvironment;
      const moduleUrl = claudeSdkModuleUrl(config);
      const discoverMetadata = Effect.fn("ClaudeSdk.discoverMetadata")(function* (
        input: ClaudeSdkDiscoveryInput,
      ) {
        const explicitPath = input.instance.environment?.some(({ name }) =>
          config.platform === "win32" ? name.toUpperCase() === "PATH" : name === "PATH",
        );
        const launch = yield* resolveClaudeLaunch(
          {
            binary: input.instance.binaryPath,
            environment: claudeEnvironment(input.environment, input.instance),
            platform: config.platform,
            cwd: input.cwd,
            homeDirectory: config.homeDirectory,
            allowPathDiscovery: !explicitPath && input.allowPathDiscovery !== false,
          },
          shellEnvironment,
        ).pipe(Effect.mapError((cause) => failure("launch", cause)));
        return yield* discover(
          { ...input, environment: launch.environment },
          launch.executable,
          moduleUrl,
        );
      });
      return ClaudeSdk.of({
        ...nativeOperations({ moduleUrl, workerPath }),
        discover: discoverMetadata,
      });
    }),
  );
