import {
  type ClaudeSettings,
  type ModelCapabilities,
  type ServerProvider,
  type ServerProviderModel,
  type ServerProviderSlashCommand,
} from "@nodex/runtime-contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as HostProcess from "@nodex/runtime-shared/HostProcess";
import { createModelCapabilities, readCustomModelEntries } from "@nodex/runtime-shared/model";
import { resolveSpawnCommand } from "@nodex/runtime-shared/shell";
import type {
  Options as ClaudeQueryOptions,
  SlashCommand as ClaudeSlashCommand,
  SDKControlGetUsageResponse,
  SDKUserMessage,
  SettingSource,
} from "@anthropic-ai/claude-agent-sdk";
import { loadClaudeAgentSdk } from "./ClaudeAgentSdk.ts";
import { queryClaudeAppliedSettings } from "./ClaudeAppliedSettings.ts";

import {
  buildServerProvider,
  COMPACT_SLASH_COMMAND,
  AUTH_PROBE_TIMEOUT_MS,
  DEFAULT_TIMEOUT_MS,
  isCommandMissingCause,
  parseGenericCliVersion,
  providerModelsFromSettings,
  spawnAndCollect,
  type ServerProviderDraft,
} from "@nodex/provider-core/server/snapshotProbe";
import { isolatedClaudeProbe } from "../nodex/ClaudeCodeReadiness.ts";
import { resolveClaudeSdkExecutablePath } from "./Drivers/ClaudeExecutable.ts";
import { makeClaudeEnvironment } from "./Drivers/ClaudeHome.ts";
import { discoverClaudeSkills } from "./Drivers/ClaudeSkills.ts";
import type { ProviderWorkspaceSnapshot } from "@nodex/provider-core/server/driver";
import { makeUnavailableUsageLimits } from "@nodex/provider-core/server/usageLimits";
import {
  type ClaudeScopedLimitNames,
  claudeUsageResponseToLimits,
  recordClaudeUsageResponse,
} from "./claudeUsageLimits.ts";
import {
  BUNDLED_CLAUDE_MODEL_CATALOG,
  type ClaudeModelCatalog,
  type ClaudeModelLineupEntry,
  parseClaudeModelLineup,
  formatClaudeVersionUpgradeMessage,
  resolveClaudeModelsForVersion,
  resolveClaudeUpdateRequiredModels,
} from "./ClaudeModelCatalog.ts";

const ULTRACODE_OPTION_ID = "ultracode";
const ULTRACODE_UNAVAILABLE_REASON =
  "Dynamic workflows are off for this Claude Code account. Turn them on in Claude Code's /config to use Ultracode.";

/**
 * Claude Code answers whether Ultracode can run only for the session's model, so the probe
 * asks about a current model that supports it and the answer reflects the account alone.
 */
const ULTRACODE_PROBE_MODEL = BUNDLED_CLAUDE_MODEL_CATALOG.models.find(
  ({ model }) =>
    !model.isLegacy &&
    model.capabilities?.optionDescriptors?.some(
      (descriptor) => descriptor.id === ULTRACODE_OPTION_ID,
    ),
)?.model.slug;

/** Ultracode stays listed but explains itself when the account cannot run workflows. */
export function markClaudeUltracodeUnavailable(
  models: ReadonlyArray<ServerProviderModel>,
): ReadonlyArray<ServerProviderModel> {
  return models.map((model) => {
    const descriptors = model.capabilities?.optionDescriptors;
    if (!model.capabilities || !descriptors?.some(({ id }) => id === ULTRACODE_OPTION_ID))
      return model;
    return {
      ...model,
      capabilities: {
        ...model.capabilities,
        optionDescriptors: descriptors.map((descriptor) =>
          descriptor.id === ULTRACODE_OPTION_ID && descriptor.type === "boolean"
            ? { ...descriptor, unavailableReason: ULTRACODE_UNAVAILABLE_REASON }
            : descriptor,
        ),
      },
    };
  });
}

const DEFAULT_CLAUDE_MODEL_CAPABILITIES: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [],
});

/** The catalog with the instance's own models. */
function claudeModelsFromSettings(
  models: ClaudeModelCatalog["models"],
  { customModels, isolated }: ClaudeSettings,
) {
  const listed = providerModelsFromSettings(
    models.map((entry) => entry.model),
    customModels,
    DEFAULT_CLAUDE_MODEL_CAPABILITIES,
  );
  if (!isolated) return listed;
  // An isolated instance's endpoint names its models, including the ones the catalog knows.
  const names = new Map(readCustomModelEntries(customModels).map(({ slug, name }) => [slug, name]));
  return listed.map((model) => ({ ...model, name: names.get(model.slug) ?? model.name }));
}

const CLAUDE_PRESENTATION = {
  displayName: "Claude",
  showInteractionModeToggle: true,
  reportsContextWindow: true,
  // Native rollback truncates the conversation at any earlier Turn, so any user message can be edited.
  supportsConversationRollback: true,
} as const;
function toTitleCaseWords(value: string): string {
  const parts: Array<string> = [];
  for (const part of value.split(/[\s_-]+/g)) {
    if (part.length > 0) {
      parts.push(part[0]!.toUpperCase() + part.slice(1).toLowerCase());
    }
  }
  return parts.join(" ");
}

function claudeSubscriptionLabel(subscriptionType: string | undefined): string | undefined {
  const normalized = subscriptionType?.toLowerCase().replace(/[\s_-]+/g, "");
  if (!normalized) return undefined;

  switch (normalized) {
    case "claudemaxsubscription":
      return "Max";
    case "claudemax5xsubscription":
      return "Max 5x";
    case "claudemax20xsubscription":
      return "Max 20x";
    case "claudeenterprisesubscription":
      return "Enterprise";
    case "claudeteamsubscription":
      return "Team";
    case "claudeprosubscription":
      return "Pro";
    case "claudefreesubscription":
      return "Free";
    case "max":
    case "maxplan":
      return "Max";
    case "max5":
      return "Max 5x";
    case "max20":
      return "Max 20x";
    case "enterprise":
      return "Enterprise";
    case "team":
      return "Team";
    case "pro":
      return "Pro";
    case "free":
      return "Free";
    default:
      return toTitleCaseWords(subscriptionType!);
  }
}

function normalizeClaudeAuthMethod(authMethod: string | undefined): string | undefined {
  const normalized = authMethod?.toLowerCase().replace(/[\s_-]+/g, "");
  if (!normalized) return undefined;
  if (
    normalized === "apikey" ||
    normalized === "anthropicapikey" ||
    normalized === "anthropicauthtoken"
  ) {
    return "apiKey";
  }
  return undefined;
}

function formatClaudeSubscriptionAuthLabel(subscriptionType: string): string {
  const subscriptionLabel =
    claudeSubscriptionLabel(subscriptionType) ?? toTitleCaseWords(subscriptionType);
  const normalized = subscriptionLabel.toLowerCase().replace(/[\s_-]+/g, "");

  if (normalized.startsWith("claude") && normalized.endsWith("subscription")) {
    return subscriptionLabel;
  }
  if (normalized.startsWith("claude")) {
    return `${subscriptionLabel} Subscription`;
  }
  if (normalized.endsWith("subscription")) {
    return `Claude ${subscriptionLabel}`;
  }
  return `Claude ${subscriptionLabel} Subscription`;
}

function claudeAuthMetadata(input: {
  readonly subscriptionType: string | undefined;
  readonly authMethod: string | undefined;
}): { readonly type: string; readonly label: string } | undefined {
  if (normalizeClaudeAuthMethod(input.authMethod) === "apiKey") {
    return {
      type: "apiKey",
      label: "Claude API Key",
    };
  }

  if (input.subscriptionType) {
    return {
      type: input.subscriptionType,
      label: formatClaudeSubscriptionAuthLabel(input.subscriptionType),
    };
  }

  return undefined;
}

function apiProviderAuthMetadata(
  apiProvider: string | undefined,
): { readonly type: string; readonly label: string } | undefined {
  return apiProvider === "bedrock" ? { type: "bedrock", label: "Amazon Bedrock" } : undefined;
}

/**
 * Whether the SDK's account payload evidences a credential the CLI can use.
 *
 * The capability probe resolves for a logged-out CLI, so a completed probe only
 * proves Claude Code started. `tokenSource: "none"` is the CLI reporting it
 * found no token at all, and is the one shape that disproves authentication.
 * Everything else either names a credential or, on a third-party backend, omits
 * these fields by design because auth lives with AWS or gcloud instead.
 *
 * Silence is deliberately not disproof. Profile-authenticated installs report no
 * token source, and a CLI too old to send an account payload reports nothing at
 * all; treating either as logged out would sign working setups out of Settings.
 * `apiKeySource: "none"` means no API key is in use, so it is no evidence either.
 */
function claudeAuthStatus(
  capabilities: Pick<
    ClaudeCapabilitiesProbe,
    "email" | "subscriptionType" | "tokenSource" | "apiKeySource" | "apiProvider"
  >,
): "authenticated" | "unauthenticated" {
  if (capabilities.apiProvider !== undefined && capabilities.apiProvider !== "firstParty") {
    return "authenticated";
  }
  if (capabilities.tokenSource !== "none") return "authenticated";
  // An `ANTHROPIC_API_KEY` install reports no token source but is authenticated
  // all the same, so the key and account fields still get a say.
  const hasApiKey = Boolean(capabilities.apiKeySource) && capabilities.apiKeySource !== "none";
  return hasApiKey || capabilities.email || capabilities.subscriptionType
    ? "authenticated"
    : "unauthenticated";
}

// ── SDK capability probe ────────────────────────────────────────────

// Amazon Bedrock initializes far slower than first-party auth: the SDK boots the
// Bedrock backend and runs the `awsAuthRefresh` credential hook before returning
// account info. The previous 8s budget expired mid-init, so the probe returned
// `undefined` and left the provider unverified and unselectable in the picker.
const CAPABILITIES_PROBE_TIMEOUT_MS = 25_000;

/**
 * Keep workspace-scoped command discovery intact while isolating the periodic
 * health check from configured MCP servers.
 */
export const CLAUDE_CAPABILITIES_PROBE_SETTING_SOURCES = [
  "user",
  "project",
  "local",
] as const satisfies ReadonlyArray<SettingSource>;

/** Build the exact SDK options used by the periodic Claude capability probe. */
export function buildClaudeCapabilitiesProbeQueryOptions(input: {
  readonly executablePath: string;
  readonly abortController: AbortController;
  readonly environment: NodeJS.ProcessEnv;
  readonly cwd: string | undefined;
  readonly platform?: NodeJS.Platform;
}): ClaudeQueryOptions {
  return {
    persistSession: false,
    pathToClaudeCodeExecutable: input.executablePath,
    abortController: input.abortController,
    settingSources: [...CLAUDE_CAPABILITIES_PROBE_SETTING_SOURCES],
    // The probe keeps filesystem setting sources for slash-command discovery,
    // but must not run the user's hooks: it fires every few minutes, so
    // SessionStart hooks would run on every health check.
    settings: { disableAllHooks: true },
    // The probe also reads Claude Code versions that cannot take settings over stdin.
    settingsDelivery: "argv",
    allowedTools: [],
    // Ignore MCP definitions from every filesystem setting source above.
    strictMcpConfig: true,
    env: HostProcess.mergeProcessEnvironments(
      input.platform ?? process.platform,
      input.environment,
      {
        // Connected claude.ai MCP servers are discovered outside filesystem
        // config; disable them independently for this health check.
        ENABLE_CLAUDEAI_MCP_SERVERS: "false",
        // This is a noninteractive health check, so IDE discovery cannot add any
        // useful capability data. Skipping it also avoids Claude spawning a
        // Windows `tasklist | findstr` process tree on every periodic refresh.
        FORCE_CODE_TERMINAL: undefined,
        CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
        CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: "1",
      },
    ),
    ...(input.cwd ? { cwd: input.cwd } : {}),
    stderr: () => {},
  };
}

function nonEmptyProbeString(value: string): string | undefined {
  const candidate = value.trim();
  return candidate ? candidate : undefined;
}

type ClaudeCapabilitiesProbe = {
  readonly modelLineup?: ReadonlyArray<ClaudeModelLineupEntry>;
  readonly email: string | undefined;
  /**
   * The organization UUID from the login's `.claude.json`. The driver reads it
   * in the same cached probe, so it describes the same login as the rest.
   */
  readonly workspaceId?: string | undefined;
  readonly subscriptionType: string | undefined;
  readonly tokenSource: string | undefined;
  /** Where the CLI found an API key, when it authenticates with one. */
  readonly apiKeySource: string | undefined;
  /**
   * Active API backend reported by the SDK's `AccountInfo`. Anthropic OAuth
   * login only applies when `"firstParty"`; for Amazon Bedrock (`"bedrock"`)
   * the subscription/token fields are absent and auth is external AWS creds.
   */
  readonly apiProvider: string | undefined;
  readonly slashCommands: ReadonlyArray<ServerProviderSlashCommand>;
  /** Whether dynamic workflows, and so Ultracode, can run for this login; unknown when absent. */
  readonly workflowsAvailable?: boolean;
  /**
   * Subscription windows from the SDK's `get_usage` control request, or
   * `undefined` when the request itself failed. Absent windows on an
   * otherwise successful response mean the account has none (API key).
   */
  readonly usage?: Pick<SDKControlGetUsageResponse, "rate_limits_available" | "rate_limits">;
  /**
   * When `get_usage` answered. The probe is cached, so a status check that
   * reuses it must date the windows by this, not by the check itself.
   */
  readonly usageReadAt?: string;
};

// These built-ins offer no usable action in an app-hosted chat.
const CLAUDE_BUILTINS_UNAVAILABLE_IN_CHAT = new Set([
  "__remote-workflow",
  "workflow-launch-exec",
  "design",
  "design-sync",
  "design-login",
  "design-consent",
  "design-revoke",
  "heapdump",
  "color",
  "focus",
  "statusline",
  "terminal-setup",
  "vim",
  "agents",
  "list-agents",
  "auto-mode-setup",
  "rename",
  "resume",
  "export",
]);

function normalizeClaudeCommandAliases(
  name: string,
  aliases: readonly string[] | undefined,
): readonly string[] {
  const seen = new Set([name.toLowerCase()]);
  return (aliases ?? []).flatMap((alias) => {
    const spelling = alias.replace(/^[\s/]+/u, "").trimEnd();
    const key = spelling.toLowerCase();
    if (!key || seen.has(key)) return [];
    seen.add(key);
    return [spelling];
  });
}

function projectClaudeSlashCommands(
  commands: ReadonlyArray<ClaudeSlashCommand> | undefined,
): ReadonlyArray<ServerProviderSlashCommand> {
  return dedupeSlashCommands(
    (commands ?? []).flatMap((command) => {
      const name = nonEmptyProbeString(command.name);
      if (!name) {
        return [];
      }

      const localName = name.slice(name.lastIndexOf(":") + 1).toLowerCase();
      if (
        command.builtin === true &&
        (name.startsWith("__") ||
          localName.startsWith("__") ||
          CLAUDE_BUILTINS_UNAVAILABLE_IN_CHAT.has(localName))
      ) {
        return [];
      }

      const description = nonEmptyProbeString(command.description);
      const argumentHint = nonEmptyProbeString(command.argumentHint);
      const aliases = normalizeClaudeCommandAliases(name, command.aliases);

      return [
        {
          name,
          ...(description ? { description } : {}),
          ...(argumentHint ? { input: { hint: argumentHint } } : {}),
          ...(aliases.length > 0 ? { aliases } : {}),
          ...(command.builtin === undefined ? {} : { builtin: command.builtin }),
        } satisfies ServerProviderSlashCommand,
      ];
    }),
  );
}

function dedupeSlashCommands(
  commands: ReadonlyArray<ServerProviderSlashCommand>,
): ReadonlyArray<ServerProviderSlashCommand> {
  const commandsByName = new Map<string, ServerProviderSlashCommand>();

  for (const command of commands) {
    const name = nonEmptyProbeString(command.name);
    if (!name) {
      continue;
    }

    const key = name.toLowerCase();
    const existing = commandsByName.get(key);
    if (!existing) {
      commandsByName.set(key, {
        ...command,
        name,
      });
      continue;
    }

    commandsByName.set(key, {
      ...existing,
      ...(existing.description
        ? {}
        : command.description
          ? { description: command.description }
          : {}),
      ...(existing.input?.hint
        ? {}
        : command.input?.hint
          ? { input: { hint: command.input.hint } }
          : {}),
    });
  }

  return [...commandsByName.values()];
}

function waitForAbortSignal(signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

/**
 * Probe account information by spawning a lightweight Claude Agent SDK
 * session and reading the initialization result.
 *
 * We pass a never-yielding AsyncIterable as the prompt so that no user
 * message is ever written to the subprocess stdin. This means the Claude
 * Code subprocess completes its local initialization IPC (returning
 * account info and slash commands) but never starts an API request to
 * Anthropic. We read the init data and then abort the subprocess.
 *
 * This is used as a fallback when `claude auth status` does not include
 * subscription type information.
 */
const probeClaudeCapabilities = (
  claudeSettings: ClaudeSettings,
  environment?: NodeJS.ProcessEnv,
  cwd?: string,
  includeUsage = true,
) => {
  const abort = new AbortController();
  return Effect.gen(function* () {
    const claudeEnvironment = yield* makeClaudeEnvironment(claudeSettings, environment);
    const executablePath = yield* resolveClaudeSdkExecutablePath(
      claudeSettings.binaryPath,
      claudeEnvironment,
    );
    const platform = yield* HostProcess.Platform;
    return yield* Effect.tryPromise(async () => {
      const q = (await loadClaudeAgentSdk()).query({
        // Never yield — we only need initialization data, not a conversation.
        // This prevents any prompt from reaching the Anthropic API.
        // oxlint-disable-next-line require-yield
        prompt: (async function* (): AsyncGenerator<SDKUserMessage> {
          await waitForAbortSignal(abort.signal);
        })(),
        options: buildClaudeCapabilitiesProbeQueryOptions({
          executablePath,
          abortController: abort,
          environment: claudeEnvironment,
          cwd,
          platform,
        }),
      });
      const init = await q.initializationResult();
      return { q, init };
    });
  }).pipe(
    Effect.timeout(CAPABILITIES_PROBE_TIMEOUT_MS),
    Effect.flatMap(({ q, init }) =>
      Effect.gen(function* () {
        // Usage has its own deadline so a slow optional request cannot discard initialization.
        // Only the rate limits are read, so skip the local transcript scan that fills
        // `behaviors`: with a few GB of transcripts it outlasts the deadline.
        const usageResult = includeUsage
          ? yield* Effect.tryPromise(() =>
              q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
            ).pipe(Effect.timeout(DEFAULT_TIMEOUT_MS), Effect.result)
          : undefined;
        const usage =
          usageResult && Result.isSuccess(usageResult)
            ? {
                usage: {
                  rate_limits_available: usageResult.success.rate_limits_available,
                  rate_limits: usageResult.success.rate_limits,
                },
                usageReadAt: DateTime.formatIso(yield* DateTime.now),
              }
            : undefined;
        // Account facts belong to the status check. The probe never prompts, so
        // pointing it at another model changes nothing else.
        const workflowsAvailable =
          includeUsage && ULTRACODE_PROBE_MODEL
            ? yield* Effect.tryPromise(async () => {
                await q.setModel(ULTRACODE_PROBE_MODEL);
                return (await queryClaudeAppliedSettings(q))?.ultracodeAvailable ?? undefined;
              }).pipe(
                Effect.timeout(DEFAULT_TIMEOUT_MS),
                Effect.orElseSucceed(() => undefined),
              )
            : undefined;
        const account = init.account as
          | {
              readonly email?: string;
              readonly subscriptionType?: string;
              readonly tokenSource?: string;
              readonly apiKeySource?: string;
              readonly apiProvider?: string;
            }
          | undefined;
        // The SDK keeps this list current with command changes received by the probe.
        const commands = yield* Effect.tryPromise(() => q.supportedCommands());
        return {
          email: account?.email,
          subscriptionType: account?.subscriptionType,
          tokenSource: account?.tokenSource,
          apiKeySource: account?.apiKeySource,
          apiProvider: account?.apiProvider,
          slashCommands: projectClaudeSlashCommands(commands),
          modelLineup: parseClaudeModelLineup(init.models),
          ...(workflowsAvailable === undefined ? {} : { workflowsAvailable }),
          ...usage,
        } satisfies ClaudeCapabilitiesProbe;
      }),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        if (!abort.signal.aborted) abort.abort();
      }),
    ),
    Effect.result,
    Effect.map((result) => (Result.isSuccess(result) ? result.success : undefined)),
  );
};

const runClaudeCommand = Effect.fn("runClaudeCommand")(function* (
  claudeSettings: ClaudeSettings,
  args: ReadonlyArray<string>,
  environment?: NodeJS.ProcessEnv,
) {
  const claudeEnvironment = yield* makeClaudeEnvironment(claudeSettings, environment);
  const spawnCommand = yield* resolveSpawnCommand(claudeSettings.binaryPath, args, {
    env: claudeEnvironment,
  });
  const command = ChildProcess.make(spawnCommand.command, spawnCommand.args, {
    detached: false,
    forceKillAfter: "1 second",
    env: claudeEnvironment,
    shell: spawnCommand.shell,
  });
  return yield* spawnAndCollect(claudeSettings.binaryPath, command);
});

/**
 * Signs this profile's Claude Code out as `claude auth logout` does in a terminal, so every app
 * that shares its config directory is signed out too. Answers with the CLI's own explanation
 * when it reports a failure, otherwise null; the caller's re-check decides the outcome.
 */
export const signOutClaudeCli = Effect.fn("signOutClaudeCli")(function* (
  claudeSettings: ClaudeSettings,
  environment?: NodeJS.ProcessEnv,
) {
  const result = yield* runClaudeCommand(
    claudeSettings,
    ["auth", "logout"],
    environment ?? process.env,
  ).pipe(Effect.timeoutOption(DEFAULT_TIMEOUT_MS));
  if (Option.isNone(result)) return "Claude Code did not finish signing out.";
  if (result.value.code === 0) return null;
  const explanation = `${result.value.stderr}\n${result.value.stdout}`
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean);
  return explanation ?? "Claude Code could not sign out.";
});

/** Read commands from the same cwd Claude uses for a workspace session. */
export const probeClaudeWorkspaceSnapshot = Effect.fn("probeClaudeWorkspaceSnapshot")(function* (
  claudeSettings: ClaudeSettings,
  machineSnapshot: ServerProvider,
  cwd: string,
  environment?: NodeJS.ProcessEnv,
): Effect.fn.Return<ProviderWorkspaceSnapshot, never, FileSystem.FileSystem | Path.Path> {
  if (!claudeSettings.enabled) return machineSnapshot;
  const skills = yield* discoverClaudeSkills(claudeSettings, cwd, environment);
  const capabilities = yield* probeClaudeCapabilities(claudeSettings, environment, cwd, false);
  return {
    ...machineSnapshot,
    skills,
    slashCommands: dedupeSlashCommands([
      ...(capabilities?.slashCommands ?? []),
      COMPACT_SLASH_COMMAND,
    ]),
    slashCommandsPending: !capabilities,
  };
});

export const checkClaudeProviderStatus = Effect.fn("checkClaudeProviderStatus")(function* (
  claudeSettings: ClaudeSettings,
  resolveCapabilities?: (
    claudeSettings: ClaudeSettings,
  ) => Effect.Effect<ClaudeCapabilitiesProbe | undefined>,
  environment?: NodeJS.ProcessEnv,
  cwd?: string,
  modelCatalog: Effect.Effect<ClaudeModelCatalog> = Effect.succeed(BUNDLED_CLAUDE_MODEL_CATALOG),
  /** Shared with the adapter so turn events reuse the scoped-bucket names this probe saw. */
  scopedLimitNames?: Ref.Ref<ClaudeScopedLimitNames>,
): Effect.fn.Return<
  ServerProviderDraft,
  never,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> {
  const resolvedEnvironment = environment ?? process.env;
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const allModels = claudeModelsFromSettings((yield* modelCatalog).models, claudeSettings);

  if (claudeSettings.isolated)
    return buildServerProvider({
      presentation: CLAUDE_PRESENTATION,
      enabled: claudeSettings.enabled,
      checkedAt,
      models: allModels,
      probe: isolatedClaudeProbe(claudeSettings.claudeCode),
    });

  if (!claudeSettings.enabled) {
    return buildServerProvider({
      presentation: CLAUDE_PRESENTATION,
      enabled: false,
      checkedAt,
      models: allModels,
      probe: {
        installed: false,
        version: null,
        status: "warning",
        auth: { status: "unknown" },
        message: "Claude is disabled in Nodex settings.",
      },
    });
  }

  const versionProbe = yield* runClaudeCommand(
    claudeSettings,
    ["--version"],
    resolvedEnvironment,
  ).pipe(Effect.timeoutOption(AUTH_PROBE_TIMEOUT_MS), Effect.result);

  if (Result.isFailure(versionProbe)) {
    const error = versionProbe.failure;
    // Absence is an ordinary provider status. Never log command arguments,
    // environment values, or raw probe output from a failed health check.
    const log = isCommandMissingCause(error) ? Effect.logDebug : Effect.logWarning;
    yield* log("Claude Agent CLI health check failed.", { errorTag: error._tag });
    return buildServerProvider({
      presentation: CLAUDE_PRESENTATION,
      enabled: claudeSettings.enabled,
      checkedAt,
      models: allModels,
      probe: {
        installed: !isCommandMissingCause(error),
        version: null,
        status: "error",
        auth: { status: "unknown" },
        message: isCommandMissingCause(error)
          ? "Claude Agent CLI (`claude`) was not found on PATH."
          : "Failed to execute Claude Agent CLI health check.",
      },
    });
  }

  if (Option.isNone(versionProbe.success)) {
    return buildServerProvider({
      presentation: CLAUDE_PRESENTATION,
      enabled: claudeSettings.enabled,
      checkedAt,
      models: allModels,
      probe: {
        installed: true,
        version: null,
        status: "error",
        auth: { status: "unknown" },
        issue: "unresponsive",
        message: "Claude Agent CLI didn’t answer its readiness check within 30 seconds.",
      },
    });
  }

  const version = versionProbe.success.value;
  const parsedVersion = parseGenericCliVersion(`${version.stdout}\n${version.stderr}`);
  if (version.code !== 0) {
    yield* Effect.logWarning("Claude Agent CLI version probe exited with a non-zero status.", {
      exitCode: version.code,
      stdoutLength: version.stdout.length,
      stderrLength: version.stderr.length,
    });
    return buildServerProvider({
      presentation: CLAUDE_PRESENTATION,
      enabled: claudeSettings.enabled,
      checkedAt,
      models: allModels,
      probe: {
        installed: true,
        version: parsedVersion,
        status: "error",
        auth: { status: "unknown" },
        message: "Claude Agent CLI is installed but failed to run.",
      },
    });
  }

  const capabilities = resolveCapabilities
    ? yield* resolveCapabilities(claudeSettings).pipe(Effect.orElseSucceed(() => undefined))
    : undefined;
  const catalog = yield* modelCatalog;
  const models = providerModelsFromSettings(
    resolveClaudeModelsForVersion(catalog, parsedVersion),
    claudeSettings.customModels,
    DEFAULT_CLAUDE_MODEL_CAPABILITIES,
  );
  const updateRequiredModels = resolveClaudeUpdateRequiredModels(catalog, parsedVersion);
  const versionUpgradeMessage = formatClaudeVersionUpgradeMessage(catalog, parsedVersion);

  const skills = yield* discoverClaudeSkills(claudeSettings, cwd, resolvedEnvironment);
  const slashCommands = [...(capabilities?.slashCommands ?? []), COMPACT_SLASH_COMMAND];
  const dedupedSlashCommands = dedupeSlashCommands(slashCommands);

  if (!capabilities) {
    return buildServerProvider({
      presentation: CLAUDE_PRESENTATION,
      enabled: claudeSettings.enabled,
      checkedAt,
      models,
      updateRequiredModels,
      slashCommands: dedupedSlashCommands,
      skills,
      probe: {
        installed: true,
        version: parsedVersion,
        status: "warning",
        auth: { status: "unknown" },
        message: "Could not verify Claude authentication status from initialization result.",
      },
    });
  }

  if (claudeAuthStatus(capabilities) === "unauthenticated") {
    return buildServerProvider({
      presentation: CLAUDE_PRESENTATION,
      enabled: claudeSettings.enabled,
      checkedAt,
      models,
      slashCommands: dedupedSlashCommands,
      skills,
      probe: {
        installed: true,
        version: parsedVersion,
        status: "error",
        auth: { status: "unauthenticated" },
        message: "Claude Code is not authenticated. Run `claude auth login` and try again.",
      },
    });
  }

  const authMetadata =
    claudeAuthMetadata({
      subscriptionType: capabilities.subscriptionType,
      authMethod: capabilities.tokenSource,
    }) ?? apiProviderAuthMetadata(capabilities.apiProvider);
  const usageRead = capabilities.usage
    ? { response: capabilities.usage, checkedAt: capabilities.usageReadAt ?? checkedAt }
    : undefined;
  const usageLimits = !usageRead
    ? makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed" })
    : scopedLimitNames
      ? yield* recordClaudeUsageResponse(scopedLimitNames, usageRead)
      : claudeUsageResponseToLimits(usageRead).limits;
  return buildServerProvider({
    presentation: CLAUDE_PRESENTATION,
    enabled: claudeSettings.enabled,
    checkedAt,
    models:
      capabilities.workflowsAvailable === false ? markClaudeUltracodeUnavailable(models) : models,
    updateRequiredModels,
    slashCommands: dedupedSlashCommands,
    skills,
    probe: {
      installed: true,
      version: parsedVersion,
      status: "ready",
      auth: {
        status: "authenticated",
        ...(capabilities.email ? { email: capabilities.email } : {}),
        ...(capabilities.workspaceId ? { workspaceId: capabilities.workspaceId } : {}),
        ...(authMetadata ? authMetadata : {}),
      },
      ...(versionUpgradeMessage ? { message: versionUpgradeMessage } : {}),
      usageLimits,
    },
  });
});

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

export const makePendingClaudeProvider = (
  claudeSettings: ClaudeSettings,
  modelCatalog: Effect.Effect<ClaudeModelCatalog> = Effect.succeed(BUNDLED_CLAUDE_MODEL_CATALOG),
): Effect.Effect<ServerProviderDraft> =>
  Effect.gen(function* () {
    const checkedAt = yield* nowIso;
    const models = claudeModelsFromSettings((yield* modelCatalog).models, claudeSettings);

    if (!claudeSettings.enabled) {
      return buildServerProvider({
        presentation: CLAUDE_PRESENTATION,
        enabled: false,
        checkedAt,
        models,
        probe: {
          installed: false,
          version: null,
          status: "warning",
          auth: { status: "unknown" },
          message: "Claude is disabled in Nodex settings.",
        },
      });
    }

    return buildServerProvider({
      presentation: CLAUDE_PRESENTATION,
      enabled: true,
      checkedAt,
      models,
      probe:
        claudeSettings.isolated && claudeSettings.claudeCode
          ? isolatedClaudeProbe(claudeSettings.claudeCode)
          : {
              installed: false,
              version: null,
              status: "warning",
              auth: { status: "unknown" },
              message: "Claude provider status has not been checked in this session yet.",
            },
    });
  });

export { probeClaudeCapabilities };
