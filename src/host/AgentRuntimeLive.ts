import { buildAgentProfileProvider } from "../main/agent-backend/profile-providers";
import { agentDefinition } from "../shared/agents/registry";
import { CODEX_BINDING, codexAgent } from "../shared/agents/codex";
import { managedAcpBinding } from "../shared/agents/acp-registry";
import { declaredSubscriptionAgents } from "../shared/subscription-usage";

import { ExecutionNode } from "./ExecutionNodeLive";
import {
  providerKeyComponentDemand,
  providerKeyProviders,
} from "../main/agent-runtime/provider-key-providers";
import { preparedProvider } from "../main/agent-runtime/provider-preparation";
import { replyViewsFolder } from "../main/agent-runtime/agent-runtime-folders";
import { SessionFolders } from "../main/agent-backend/SessionFolders";
import { forgetChatInput } from "../main/agent-runtime/chat-input";
import { ProfilePersistedAtoms } from "../main/local-store/ProfilePersistedAtoms";
import { makeLibraryUploads } from "../main/library-application/LibraryUploads";
import { makeSessionReader } from "./RuntimeNotificationSessions";
import { ReadbackRuntime } from "./ReadbackRuntime";
import { heldThreadIds } from "./work-application/execution-holds";
import { modelPolicyCatalog } from "../main/agent-runtime/model-policy-catalog";
import { isProviderOn } from "../shared/model-policy";
import { NodexAccount } from "../main/nodex-account/NodexAccount";
import { ProductAnalytics } from "../main/product-analytics/ProductAnalytics";
import { managedNodexProviders } from "../main/nodex-account/managed-providers";
import { acpProviderStorageScopes } from "../main/platform/node/AcpProfilePaths";
import { CodexVisualizationState } from "../main/codex-application/CodexVisualizationState";
import { CodexConversations } from "../main/codex-application/CodexConversations";
import { projectCodexConversationThreadSettings } from "../main/codex-application/CodexConversationSnapshotProjection";
import { codexVisualizationPassiveParts } from "../shared/codex-visualization-passive-context";
import { createHash, randomUUID } from "node:crypto";
import { delimiter, isAbsolute, join } from "node:path";
import * as NodeServices from "../main/platform/node/NodeServices";
import type {
  AgentRuntimeConfiguration,
  AgentRuntimeOperations,
  AgentRuntimeIdentity,
} from "@nodex/agent-runtime/contracts";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Schedule from "effect/Schedule";
import { make as makePageWorkspaces } from "../main/agent-backend/PageWorkspaceApplication";
import * as FileSystem from "effect/FileSystem";
import type * as Scope from "effect/Scope";
import {
  codexAppServerEndpointEnvironment,
  codexCliAppServerArgs,
} from "../shared/codex-app-server-launch";
import { acpProviderConfiguration } from "../main/agent-runtime/AcpProviderConfiguration";
import { AgentImageFitting } from "../main/agent-backend/AgentImageFitting";
import { layer as promptImagesLayer } from "../main/agent-backend/NativePromptImages";
import { TemporaryAssets } from "../main/local-store/TemporaryAssets";
import { getThreadGoalAttachmentsRoot } from "../main/thread-goal-attachments";
import {
  NativeSessionWorkspace,
  layer as sessionWorkspaceLayer,
} from "../main/agent-backend/NativeSessionWorkspace";
import {
  AgentRuntimeApplication,
  AgentRuntimeApplicationError,
  make as makeApplication,
  type AgentRuntimeApplicationConnection,
} from "../main/agent-runtime/AgentRuntimeApplication";
import { AgentChatWorktrees } from "../main/codex-application/AgentChatWorktrees";
import {
  makePluginMcpBroker,
  PluginMcpBroker,
  PluginMcpFailure,
  type PluginMcpInstallation,
  type PluginMcpLeaseScope,
} from "./agent-plugins/broker";
import { makeSkillProjectionStore } from "./agent-plugins/SkillProjection";
import { make as makeHost } from "../main/agent-runtime/AgentRuntimeHost";
import {
  makeMessageWithdrawals,
  MessageWithdrawals,
} from "../main/agent-runtime/MessageWithdrawals";
import { HostDesktopTools } from "./HostDesktopTools";
import {
  HostAgentPolicy,
  isAgentProviderVariable,
  scrubHostAgentEnvironment,
} from "./HostAgentPolicy";
import {
  followAccountPlan,
  make as makeProviderCatalog,
} from "../main/agent-runtime/AgentRuntimeProviderCatalog";
import {
  AgentRuntimeSubscriptionUsage,
  make as makeSubscriptionUsage,
} from "../main/agent-runtime/AgentRuntimeSubscriptionUsage";
import {
  HostToolExecutor,
  HostAppToolCatalog,
  type AgentRuntimeHostToolExecutor,
} from "./HostToolExecutor";
import {
  AgentRuntimeSupervisor,
  make as makeSupervisor,
} from "../main/agent-runtime/AgentRuntimeSupervisor";
import { AgentsMap, make as makeAgentsMap } from "../main/agent-runtime/AgentsMap";
import { projectWorkspaceSessionSidebarPlacementFromCore } from "../main/core-client/project-workspace-adapter";
import * as SessionActivity from "../main/agent-runtime/AgentRuntimeSessionActivity";
import { AgentRuntimeSessionActivity } from "../main/agent-runtime/AgentRuntimeSessionActivity";
import {
  AgentRuntimeProviderConfiguration,
  AgentRuntimeProviderConfigurationError,
  confirmModelRetirement,
  makeProviderSettingsRefresh,
} from "../main/agent-runtime/AgentRuntimeProviderConfiguration";
import { CoreAuthority } from "../main/core-runtime/CoreAuthority";
import { readAutomationTurnPolicy } from "./automation-application/AutomationTurnPolicy";
import { turnReturnsToPerson } from "../shared/codex-thread-notification";
import { readLiveWaits } from "./waits/WaitRuntime";
import { CoreModules } from "../main/core-runtime/CoreModules";
import { DatabaseNotifierRuntime } from "../main/host-runtime/DatabaseNotifierRuntime";
import { subscribe as subscribeExecutionChanges } from "../main/agent-runtime/AgentRuntimeExecutionChanges";
import {
  usageHistorySources,
  nativeImportSources,
  nativeImportProviderId,
} from "../main/agent-runtime/AgentRuntimeNativeImportSources";
import { HostShellEnvironment } from "../main/host-runtime/HostShellEnvironment";
import {
  agentRuntimeEntrypoint,
  agentRuntimeNodeExecutable,
} from "../main/platform/node/AgentRuntimeEntrypoint";
import { isolatedClaudeProbe } from "@nodex/agent-runtime/contracts";
import { isProviderKeyRuntimeInstanceId } from "../shared/provider-keys";
import { isNodexProviderId } from "../shared/nodex-models";
import { appComponentDefinition } from "../main/app-components/AppComponentCatalog";
import {
  codexComponentAvailability,
  needsCodexComponentForAccounts,
  hasCodexSession,
  readCodexComponent,
} from "../main/app-components/CodexComponent";
import { AppComponents } from "../main/app-components/AppComponents";
import {
  claudeCodeLocation,
  claudeCodeReadiness,
  ensureClaudeCode,
} from "../main/app-components/ClaudeCodeComponent";
import {
  acquireAgentRuntimeProcess,
  AgentRuntimeProcessError,
} from "../main/platform/node/AgentRuntimeProcess";
import { HostDiagnostics } from "./HostDiagnostics";
import { codexAccountHistoryEnvironment } from "../main/platform/node/CodexAccountHome";
import { CodexAccount } from "../main/codex-application/CodexAccount";
import { reportedPlan } from "../main/codex-application/CodexAccountState";
import { canonicalNativeSessionHome } from "../main/platform/node/NativeSessionCatalogPaths";
import { shellQuote } from "../main/platform/node/NodexCliShell";
import {
  agentRuntimeHostEnvironment,
  managedProviderEntries,
} from "../main/agent-runtime/AgentRuntimeHostEnvironment";
import { ApplicationSettings } from "../main/settings/ApplicationSettings";
import { CodexApplicationEventHub } from "../main/codex-application/CodexApplicationEventHub";
import { UserPresence } from "./UserPresence";
import { ProjectWorkspace } from "../main/project-application/ProjectWorkspace";
import { run as runSessionNotifications } from "../main/agent-runtime/AgentRuntimeSessionNotifications";
import { make as makeUserInputAutoResolution } from "../main/agent-runtime/AgentRuntimeUserInputAutoResolution";
import { run as runSessionPredictions } from "../main/agent-runtime/AgentRuntimeSessionPredictions";
import { readCodexComposerPredictionEnvironment } from "../main/codex-application/CodexComposerPrediction";
import { resolveComposerPredictionConfiguration } from "../main/codex-application/CodexComposerPredictionDefaults";
import {
  make as makeQuiescence,
  reportsNoWork,
} from "../main/agent-runtime/AgentRuntimeQuiescence";
import { CodexLocalLaunch, CodexPlatform } from "./ProviderPlatform";
import { CodexTurnPresentation } from "./TurnPresentation";
import { MainApplicationError } from "../main/app/MainApplication";
import { MainConfig } from "../main/app/MainConfig";
import {
  AGENT_RUNTIME_STARTUP_PROBE_ENV,
  AGENT_RUNTIME_STARTUP_EVIDENCE_FILE,
  type AgentRuntimeStartupEvidence,
} from "../shared/agent-runtime-startup-evidence";
import { PLUGIN_CATALOG_LOAD_DEADLINE } from "./agent-plugins/PluginCatalogCache";
import { includesProject } from "./agent-plugins/PluginCatalog";
import { PluginCatalogSource } from "./agent-plugins/PluginCatalogSource";

/** A quiet execution process with no live or pending work stops after this period. */
const AGENT_RUNTIME_IDLE_AFTER = "3 minutes";

class HostActivation extends Context.Service<
  HostActivation,
  {
    readonly activate: (execute: AgentRuntimeHostToolExecutor) => Effect.Effect<void>;
    readonly resume: Effect.Effect<void, unknown>;
  }
>()("nodex/main/app/AgentRuntimeHostActivation") {}

const pluginBroker = Layer.effect(
  PluginMcpBroker,
  Effect.gen(function* () {
    const { environment } = yield* MainConfig;
    // Windows environment names are case-insensitive.
    const variable = (name: string) =>
      Object.entries(environment).find(([key]) => key.toUpperCase() === name)?.[1];
    const catalog = Option.getOrUndefined(yield* Effect.serviceOption(PluginCatalogSource));
    return yield* makePluginMcpBroker({
      executableSearchPath: variable("PATH")?.split(delimiter).filter(isAbsolute) ?? [],
      windowsSystemRoot: variable("SYSTEMROOT"),
      resolveHeaders: ({ declaredHeaders }) => Effect.succeed(declaredHeaders),
      resolveMod: Effect.fnUntraced(function* (
        { pluginId, project }: PluginMcpLeaseScope,
        installation: PluginMcpInstallation,
      ) {
        if (!catalog) return yield* new PluginMcpFailure("server_inactive");
        const projectId = project.projectId || null;
        const snapshot = yield* catalog.read(projectId, {
          maxWait: PLUGIN_CATALOG_LOAD_DEADLINE,
          freshOnly: true,
        });
        const pkg = snapshot?.entries.find(
          (plugin) =>
            plugin.id === pluginId &&
            plugin.root === installation.packageRoot &&
            plugin.package?.digest === installation.generation &&
            includesProject(plugin.scope, projectId),
        )?.package;
        if (!pkg) return yield* new PluginMcpFailure("server_inactive");
        return pkg.mod;
      }),
    });
  }).pipe(
    Effect.mapError(
      (cause) =>
        new MainApplicationError({ phase: "startup", operation: "plugin-mcp-broker", cause }),
    ),
  ),
);
const usesManagedClaudeCode = (
  provider: AgentRuntimeConfiguration["providers"][string] | undefined,
): provider is AgentRuntimeConfiguration["providers"][string] & {
  readonly config: { readonly isolated: true };
} =>
  provider?.driver === "claudeAgent" &&
  Predicate.isObject(provider.config) &&
  "isolated" in provider.config &&
  provider.config.isolated === true;

const isManagedClaudeInstance = (id: string, driver: string | undefined) =>
  driver === "claudeAgent" && (isProviderKeyRuntimeInstanceId(id) || isNodexProviderId(id));

const supervisor = Layer.effectContext(
  Effect.gen(function* () {
    const config = yield* MainConfig;
    const platform = yield* CodexPlatform;
    const nodeRuntime = yield* ExecutionNode;
    const codexLaunch = yield* CodexLocalLaunch;
    const settings = yield* ApplicationSettings;
    const withdrawals = makeMessageWithdrawals();
    const nodexAccount = Option.getOrUndefined(yield* Effect.serviceOption(NodexAccount));
    const managedAccount = nodexAccount?.managed ?? Effect.succeed(null);
    const components = Option.getOrUndefined(yield* Effect.serviceOption(AppComponents));
    const offersCodex = Boolean(components && appComponentDefinition(config, "codex"));
    const codexState =
      offersCodex && components ? readCodexComponent(components) : Effect.succeed(undefined);
    const withComponentAvailability = (readPackage: typeof platform.packageAfterStartupCheck) =>
      Effect.gen(function* () {
        const runtime = yield* readPackage;
        return codexComponentAvailability(yield* codexState, runtime);
      });
    const readCodexAvailability = withComponentAvailability(
      platform.ordinaryPackageAfterStartupCheck,
    );
    const readManagedCodexAvailability = withComponentAvailability(
      platform.packageAfterStartupCheck,
    );
    const claudeCode = components ? claudeCodeLocation(config) : undefined;
    const claudeCodeState =
      components?.read.pipe(
        Effect.map((state) => state.components.find(({ id }) => id === "claude-code")),
      ) ?? Effect.succeed(undefined);
    const requestProviderComponents = Effect.gen(function* () {
      if (!components || (!claudeCode && !offersCodex)) return;
      const snapshot = yield* settings.snapshot().pipe(Effect.option);
      if (Option.isNone(snapshot)) return;
      const { providerKeys, modelPolicy } = snapshot.value;
      const keyDemand = providerKeyComponentDemand(providerKeys.connections);
      const managed = isProviderOn(modelPolicy, {
        instanceId: "nodex",
        driver: "codex",
        source: "nodex",
      })
        ? yield* managedAccount
        : null;
      if (
        offersCodex &&
        (keyDemand.codex ||
          needsCodexComponentForAccounts({
            usesExternalExecutable: platform.usesExternalExecutable,
            accountPresent: !platform.usesExternalExecutable && (yield* platform.accountPresent),
            creditModels: managed?.access.models ?? [],
          }))
      )
        yield* components.request("codex");
      if (
        claudeCode &&
        (keyDemand.claudeCode ||
          managed?.access.models.some((entry) => entry.protocol === "anthropic"))
      ) {
        yield* components.request("claude-code");
      }
    });
    const shell = yield* HostShellEnvironment;
    const explicitCodexEndpoints = codexAppServerEndpointEnvironment(config.environment);
    const core = yield* CoreAuthority;
    const modules = yield* CoreModules;
    const requestCodexForSessions = Effect.gen(function* () {
      if (!components || !offersCodex || platform.usesExternalExecutable) return;
      const state = yield* codexState;
      if (state && (!state.enabled || state.installation.status !== "on-demand")) return;
      for (const archived of [false, true]) {
        let after: string | null = null;
        do {
          const page: import("../main/core-client/types").ProjectWorkspaceReadSnapshot =
            yield* modules.workspace.read({
              kind: "session_window",
              archived,
              exclude_drafts: true,
              order: "identity",
              window: { first: 100, after },
            });
          if (page.value.kind !== "session_window") return;
          if (hasCodexSession(page.value.sessions.items.map(({ task }) => task)))
            return yield* components.request("codex");
          after = page.value.sessions.next_cursor ?? null;
        } while (after);
      }
    });
    const images = yield* AgentImageFitting;
    const assets = yield* TemporaryAssets;
    const workspace = yield* NativeSessionWorkspace;
    const folders = yield* SessionFolders;
    const uploads = yield* makeLibraryUploads;
    const pageWorkspaces = yield* makePageWorkspaces;
    const presentation = Option.getOrUndefined(yield* Effect.serviceOption(CodexTurnPresentation));
    const visualizationState = Option.getOrUndefined(
      yield* Effect.serviceOption(CodexVisualizationState),
    );
    const persistedAtoms = Option.getOrUndefined(
      yield* Effect.serviceOption(ProfilePersistedAtoms),
    );
    const conversations = Option.getOrUndefined(yield* Effect.serviceOption(CodexConversations));
    const desktop = yield* HostDesktopTools;
    const broker = yield* PluginMcpBroker;
    const pluginCatalog = Option.getOrUndefined(yield* Effect.serviceOption(PluginCatalogSource));
    const plugins = pluginCatalog
      ? {
          catalog: pluginCatalog,
          broker,
          skillProjections: yield* makeSkillProjectionStore(config.nodexHome),
        }
      : undefined;
    const pip = desktop.pip;
    const appToolCatalog = yield* HostAppToolCatalog;
    const hostPolicy = Option.getOrUndefined(yield* Effect.serviceOption(HostAgentPolicy));
    const fs = yield* FileSystem.FileSystem;
    const runtimeExists = fs.exists(
      join(config.nodexHome, "agent-runtime", "agent-runtime.sqlite"),
    );
    const database = yield* DatabaseNotifierRuntime;
    // Keep each Thread invalidation until the window broadcaster takes it.
    const predictionChanges = yield* PubSub.bounded<string>(64);
    yield* Effect.addFinalizer(() => PubSub.shutdown(predictionChanges));
    const ready = yield* Deferred.make<AgentRuntimeSupervisor["Service"]>();
    const toolsReady = yield* Deferred.make<AgentRuntimeHostToolExecutor>();
    const executionChanges = Deferred.await(ready).pipe(
      Effect.flatMap((runtime) => subscribeExecutionChanges(runtime.get())),
      Effect.map((events) =>
        events.pipe(
          Stream.merge(database.projectSessionInvalidations.pipe(Stream.map(() => undefined))),
        ),
      ),
    );
    const keptProviderCatalog = yield* makeProviderCatalog({
      home: join(config.nodexHome, "agent-runtime"),
      // Everything the engine reads to declare providers, except secrets and probe results.
      identity: Effect.gen(function* () {
        const engine = yield* fs.stat(agentRuntimeEntrypoint(config));
        const snapshot = yield* settings.snapshot();
        const recovered = yield* shell.latest;
        const codex = yield* readCodexAvailability;
        const managed = yield* managedAccount;
        const declaration = {
          engine: [String(engine.size), Option.getOrNull(engine.mtime)?.getTime() ?? null],
          codex: [
            codex,
            platform.accountHome.effectiveHome,
            codexCliAppServerArgs(
              !hostPolicy && recovered && recovered.status !== "failed"
                ? { ...recovered.environment, ...explicitCodexEndpoints }
                : config.environment,
            ),
            codexLaunch.declaration,
            yield* readManagedCodexAvailability,
          ],
          providers: [
            snapshot.agentProfiles,
            snapshot.acpAgents,
            // How a connection looks changes nothing an Agent runs on.
            snapshot.providerKeys.connections.map(({ mark: _mark, ...connection }) => connection),
          ],
          modelPolicy: snapshot.modelPolicy,
          nodex: managed && { identity: managed.identity, models: managed.access.models },
        };
        return createHash("sha256").update(JSON.stringify(declaration)).digest("hex");
      }),
      running: Deferred.await(ready).pipe(
        Effect.flatMap((runtime) => runtime.inspect),
        Effect.map((identity) => identity !== null),
      ),
    });
    const providerCatalog = {
      ...keptProviderCatalog,
      project: (providers: AgentRuntimeOperations["providers.read"]["output"]) =>
        Effect.gen(function* () {
          const managed = yield* managedAccount;
          const { modelPolicy } = yield* settings.snapshot().pipe(Effect.orDie);

          const probe = claudeCode
            ? isolatedClaudeProbe(claudeCodeReadiness(yield* claudeCodeState))
            : null;
          const component = yield* codexState;
          const codex = codexComponentAvailability(component, platform.package.current);
          // The kept catalog and deferred live refresh can both be older than Main's Components.
          const current = providers.map((provider) => {
            if (!provider.enabled) return provider;
            const usesComponent =
              component &&
              provider.driver === CODEX_BINDING.driver &&
              !(
                platform.usesExternalExecutable && provider.instanceId === CODEX_BINDING.instanceId
              );
            if (usesComponent) {
              const installationSource = codexAgent.setup.installation;
              if (codex.status === "available") return { ...provider, installationSource };
              return {
                ...provider,
                installed: false,
                status: "error" as const,
                availability: "unavailable" as const,
                installationSource,
                componentUnavailableReason: codex.reason,
                unavailableReason: codex.message,
                message: codex.message,
              };
            }
            if (!probe || !isManagedClaudeInstance(provider.instanceId, provider.driver))
              return provider;
            const { message: _, ...descriptors } = provider;
            return { ...descriptors, ...probe };
          });
          return modelPolicyCatalog(current, modelPolicy, managed);
        }),
    };
    // Projectless work and Agent execution's own working directory share one Profile directory;
    // the app path is never a working directory (packaged, it is a file inside the archive).
    const projectlessWorkspaceRoot = join(config.nodexHome, "tasks");
    const ensureProjectlessWorkspaceRoot = fs.makeDirectory(projectlessWorkspaceRoot, {
      recursive: true,
    });
    // Keyed by generation identity: callers hold the supervisor's usage-tracking view of a process.
    const prepared = new WeakMap<AgentRuntimeIdentity, AgentRuntimeConfiguration>();
    const preparedEnvironment = new WeakMap<
      AgentRuntimeIdentity,
      Readonly<Record<string, string | undefined>>
    >();
    const physicalNativeImportSources = (connection: AgentRuntimeApplicationConnection) =>
      Effect.try(() => {
        const configuration = prepared.get(connection.identity);
        const environment = preparedEnvironment.get(connection.identity);
        if (!configuration || !environment)
          throw new Error("Physical provider configuration is unavailable");
        return nativeImportSources({
          configuration,
          environment,
          platform: config.platform,
          homeDirectory: config.homeDirectory,
          codexHome: platform.accountHome.sharedHome,
        });
      });
    const notifyExecutionHoldTarget = (sessionId: string) =>
      database.notifyExecutionHoldInvalidation({ kind: "sessions", session_ids: [sessionId] });
    const product = yield* makeApplication({
      connect: Deferred.await(ready).pipe(Effect.flatMap((runtime) => runtime.get())),
      currentConnection: Deferred.await(ready).pipe(
        Effect.flatMap((runtime) => runtime.currentConnection),
      ),
      notifyExecutionHoldTarget,
      withdrawals,
      usageHistorySources: (connection) =>
        Effect.try(() => {
          const configuration = prepared.get(connection.identity);
          const environment = preparedEnvironment.get(connection.identity);
          if (!configuration || !environment)
            throw new Error("Physical provider configuration is unavailable");
          return usageHistorySources({
            configuration,
            environment,
            platform: config.platform,
            homeDirectory: config.homeDirectory,
            codexHome: platform.accountHome.sharedHome,
          });
        }),
      nativeImportSourceHome: (connection, input) =>
        Effect.gen(function* () {
          const histories = yield* physicalNativeImportSources(connection);
          const providerId = nativeImportProviderId(input);
          const source = histories.find((history) => history.providerInstanceId === providerId);
          const definition = source ? agentDefinition(source.driver) : null;
          const sourceHome =
            definition?.capabilities.nativeHistory === input.backendKind ? source?.homePath : null;
          if (!definition || !sourceHome)
            return yield* new AgentRuntimeApplicationError({
              operation: "import",
              message: "Native history configuration is unavailable",
              admissionRejected: true,
            });
          // Active account homes are fixed for this physical generation, so
          // provider refresh cannot replace this source after import admission.
          return yield* Effect.tryPromise({
            try: () => canonicalNativeSessionHome(sourceHome),
            catch: () =>
              new AgentRuntimeApplicationError({
                operation: "import",
                message: `${definition.label}'s history folder is unavailable.`,
                admissionRejected: true,
              }),
          });
        }),
      nativeCodexSettings: (threadId) => {
        const view = conversations?.read(threadId);
        const current = view?.canonicalState;
        const settings =
          (current ? projectCodexConversationThreadSettings(current) : null) ??
          view?.snapshot?.latestThreadSettings;
        if (!settings) return null;
        return {
          ...settings,
          collaborationMode:
            current?.latestCollaborationMode ??
            view?.snapshot?.latestCollaborationMode ??
            settings.collaborationMode,
        };
      },
      predictionChanges: Stream.fromPubSub(predictionChanges),
      providerCatalog,
      whileRunning: (effect) =>
        Deferred.await(ready).pipe(Effect.flatMap((runtime) => runtime.whileRunning(effect))),
      projectless: {
        engineProjectId: `nodex:projectless:${core.identity.profileId}`,
        workspaceRoot: projectlessWorkspaceRoot,
        ensureWorkspaceRoot: ensureProjectlessWorkspaceRoot,
      },
      fitImage: images.fit,
      resolveImageAsset: assets.resolveAssetPath,
      // The Runtime attachment store and Library export cache live under this Profile home.
      ownedImageRoots: [
        config.nodexHome,
        assets.rootPath,
        getThreadGoalAttachmentsRoot(platform.codexHome),
        ...(hostPolicy ? [hostPolicy.coreHome] : []),
      ],
      interactiveState: visualizationState
        ? {
            unsent: (threadId) =>
              visualizationState
                .readUnsentPassiveContext({ hostId: "local", threadId })
                .pipe(
                  Effect.map((context) =>
                    context
                      ? { key: context.key, parts: codexVisualizationPassiveParts(context) }
                      : undefined,
                  ),
                ),
            // A lost mark only means the same state is offered once more.
            sent: (threadId, key) =>
              visualizationState
                .markPassiveContextSent({ hostId: "local", threadId }, key)
                .pipe(Effect.ignore),
          }
        : undefined,
      prepareWorkspace: workspace.prepare,
      keepChatFile: ({ name, mimeType, path }) =>
        fs
          .readFile(path)
          .pipe(
            Effect.flatMap((bytes) => uploads.save("deleted-chat-file", { name, mimeType, bytes })),
          ),
      cleanDeletedChatFolders: folders.cleanDeleted,
      pageWorkspaces,
      refreshPageWorkspace: pageWorkspaces.refresh,
      pageWorkspaceThreads: pageWorkspaces.threadsAtPath,
      presentation,
      releaseDesktopSession: desktop.releaseSession,
      forgetChat: ({ sessionId, threadId }) =>
        Effect.gen(function* () {
          if (persistedAtoms) forgetChatInput(persistedAtoms, [sessionId, threadId]);
          yield* fs.remove(replyViewsFolder(config.nodexHome, sessionId), {
            recursive: true,
            force: true,
          });
          yield* visualizationState?.clearThread({ hostId: "local", threadId }) ?? Effect.void;
        }).pipe(
          // What a deleted chat leaves behind never holds its deletion back.
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not remove what a deleted chat left", cause),
          ),
        ),
      ...(pip
        ? {
            retireDesktopTask: (taskId, action) =>
              pip.retireTasks({ action, threadIds: [taskId] }).pipe(Effect.ignoreCause),
          }
        : {}),
      reconcileWorkspace: workspace.reconcile,
      // Product writers span Core admission through execution acknowledgement; hold the process.
      writing: (operation) =>
        Deferred.await(ready).pipe(Effect.flatMap((runtime) => runtime.writing(operation))),
      runtimeExists,
      subscribeExecutionChanges: executionChanges,
    });
    const execute: AgentRuntimeHostToolExecutor = (caller, name, input) =>
      Deferred.await(toolsReady).pipe(Effect.flatMap((tools) => tools(caller, name, input)));
    const projectlessId = `nodex:projectless:${core.identity.profileId}`;
    const activity = yield* SessionActivity.make({
      resolveSessions: yield* SessionActivity.coreSessionResolver,
    });
    const userInputAutoResolution = yield* makeUserInputAutoResolution({
      transitions: activity.transitions,
    });
    const presence = yield* UserPresence;
    const applicationEvents = yield* CodexApplicationEventHub;
    const projects = yield* ProjectWorkspace;
    const readSession = yield* makeSessionReader;
    const readbacks = yield* Effect.serviceOption(ReadbackRuntime);
    if (Option.isSome(readbacks))
      yield* activity.transitions.pipe(
        Stream.runForEach(readbacks.value.observe),
        Effect.forkScoped({ startImmediately: true }),
      );
    yield* runSessionNotifications({
      transitions: activity.transitions,
      isSeen: ({ rootThreadId, sessionId }) =>
        presence.isSeen({ conversationId: rootThreadId, sessionId }),
      readAutomationNotificationPolicy: (messageId, sessionId, startedAt) =>
        readAutomationTurnPolicy(modules, messageId, sessionId, startedAt),
      readSession,
      recordAttention: projects.recordProjectSessionAttention,
      publish: (event) => {
        applicationEvents.publish({ kind: "threadNotification", value: event });
        // Session notifications finish their unread write before publishing read activity.
        if (
          event.type === "user-input-requested" ||
          (event.type === "turn-completed" && turnReturnsToPerson(event))
        )
          applicationEvents.publish({
            kind: "hostMessage",
            value: {
              type: "threadReadActivity",
              hostId: event.hostId,
              conversationId: event.conversation.conversationId,
              activity:
                event.type === "turn-completed"
                  ? { type: "turn-completed", turnId: event.turnId }
                  : { type: "request" },
            },
          });
      },
    }).pipe(Effect.forkScoped);
    const predictionHosts = yield* readCodexComposerPredictionEnvironment(config.environment);
    yield* runSessionPredictions({
      transitions: activity.transitions,
      configuration: settings.snapshot().pipe(
        Effect.map(({ composerPredictions }) =>
          resolveComposerPredictionConfiguration(
            predictionHosts,
            composerPredictions.enabled,
            "local",
          ),
        ),
        Effect.orElseSucceed(() => null),
      ),
      configurationChanges: settings.composerPredictionSettingsChanges,
    }).pipe(Effect.forkScoped);
    const drivers = new Map<string, string>();
    const readConfiguration = Effect.gen(function* () {
      const executable = yield* Effect.try({
        try: () =>
          agentRuntimeNodeExecutable({
            isPackaged: config.isPackaged,
            environment: config.environment,
            nodeRuntime,
          }),
        catch: (cause) => cause,
      });
      const snapshot = yield* settings.snapshot();
      const loginEnvironment = yield* shell.load;
      const availability = yield* readCodexAvailability;
      const codexPackage = availability.status === "available" ? availability.package : undefined;
      const unavailableConfiguration = (current: typeof availability) =>
        current.status === "unavailable"
          ? {
              ...(current.reason === "external-unusable"
                ? {}
                : { installationSource: codexAgent.setup.installation }),
              reason: current.reason,
              message: current.message,
            }
          : undefined;
      const codexUnavailable = unavailableConfiguration(availability);
      const accountHome = codexPackage ? yield* codexLaunch.prepareAccount : platform.accountHome;
      const inheritedEnvironment = yield* agentRuntimeHostEnvironment({
        host: config,
        loginEnvironment,
        additionalSearchPaths: codexPackage?.additionalSearchPaths ?? [],
        overrides: { ...explicitCodexEndpoints, NODEX_HOME: config.nodexHome },
      });
      const environment = hostPolicy
        ? scrubHostAgentEnvironment(inheritedEnvironment, hostPolicy.coreHome)
        : inheritedEnvironment;
      const codexOverrides = codexPackage
        ? yield* codexLaunch.resolveOverrides(loginEnvironment, codexPackage.additionalSearchPaths)
        : [];
      const providers: Record<string, AgentRuntimeConfiguration["providers"][string]> = {
        codex: {
          driver: "codex",
          displayName: "Codex",
          enabled: true,
          ...(codexUnavailable ? { componentUnavailable: codexUnavailable } : {}),
          // The app's own local Codex launch, so both read one account and one history.
          environment: Object.entries(codexAccountHistoryEnvironment(accountHome, environment)).map(
            ([name, value]) => ({ name, value, sensitive: false }),
          ),
          config: {
            setupMode: "existing",
            ...(codexPackage ? { binaryPath: codexPackage.binaryPath } : {}),
            homePath: accountHome.effectiveHome,
            launchArgs: [
              ...codexCliAppServerArgs(hostPolicy ? config.environment : environment).filter(
                (arg) => arg !== "app-server",
              ),
              ...codexOverrides,
            ]
              .map(shellQuote)
              .join(" "),
          },
        },
      };
      for (const profile of snapshot.agentProfiles) {
        providers[profile.id] = yield* preparedProvider(
          profile.id,
          { driver: profile.driver, displayName: profile.displayName },
          Effect.gen(function* () {
            const launch = profile.enabled
              ? yield* settings.agentProfileLaunchConfiguration(profile.driver, profile.id)
              : null;
            return yield* buildAgentProfileProvider(launch?.profile ?? profile, launch, {
              config,
              environment,
              shell,
            });
          }),
        );
      }
      for (const configured of snapshot.acpAgents.instances) {
        const id = configured.id;
        if (!id) continue;
        providers[id] = yield* preparedProvider(
          id,
          { driver: managedAcpBinding(id).driver, displayName: configured.displayName },
          Effect.gen(function* () {
            const launch = configured.enabled ? yield* settings.acpLaunchConfiguration(id) : null;
            const provider = acpProviderConfiguration({
              instance: configured,
              inheritedEnvironment: environment,
              environment: launch?.environment ?? {},
              homeDirectory: config.homeDirectory,
              profileDirectory: config.nodexHome,
            });
            const storageScopes = yield* Effect.tryPromise(() =>
              acpProviderStorageScopes({
                environment: provider.environment ?? [],
                homeDirectory: config.homeDirectory,
                platform: config.platform,
              }),
            );
            return { ...provider, config: { ...provider.config, ...storageScopes } };
          }),
        );
      }
      const managedAvailability = platform.usesExternalExecutable
        ? yield* readManagedCodexAvailability
        : availability;
      const managedPackage =
        managedAvailability.status === "available" ? managedAvailability.package : undefined;
      const managedCodex = {
        codexBinary: managedPackage?.binaryPath,
        codexUnavailable: unavailableConfiguration(managedAvailability),
        // Execution's own search path already has these unless the person runs another Codex.
        ...(platform.usesExternalExecutable && managedPackage?.additionalSearchPaths.length
          ? {
              codexSearchPath: [...managedPackage.additionalSearchPaths, environment.PATH ?? ""]
                .filter(Boolean)
                .join(config.platform === "win32" ? ";" : ":"),
            }
          : {}),
      };
      // Host policy admits what a person configured; Nodex declares only its own variables.
      if (hostPolicy)
        for (const [id, provider] of Object.entries(providers))
          providers[id] = {
            ...provider,
            environment: provider.environment?.filter(({ name, value }) =>
              isAgentProviderVariable(name, value, hostPolicy.coreHome),
            ),
          };
      const managed = managedNodexProviders({
        ...managedCodex,
        home: config.nodexHome,
        managed: isProviderOn(snapshot.modelPolicy, {
          instanceId: "nodex",
          driver: "codex",
          source: "nodex",
        })
          ? yield* managedAccount
          : null,
      });
      const keys = yield* Effect.forEach(
        snapshot.providerKeys.connections.filter(({ enabled }) => enabled),
        ({ id }) =>
          settings.providerKeySecret(id).pipe(
            Effect.option,
            Effect.map((key) => Option.map(key, (value) => [id, value] as const)),
          ),
      );
      const { providers: keyProviders, catalogs } = providerKeyProviders({
        ...managedCodex,
        home: config.nodexHome,
        connections: snapshot.providerKeys.connections,
        keys: new Map(keys.flatMap((key) => (Option.isSome(key) ? [key.value] : []))),
      });
      const connections = yield* managedProviderEntries(
        { ...managed, ...keyProviders },
        hostPolicy ? undefined : { platform: config.platform, environment },
      );
      for (const [id, provider] of connections) {
        const home = (provider.config as { readonly homePath: string }).homePath;
        providers[id] = yield* preparedProvider(
          id,
          provider,
          Effect.gen(function* () {
            if (provider.enabled) yield* fs.makeDirectory(home, { recursive: true, mode: 0o700 });
            for (const { path, contents } of catalogs.filter((entry) => entry.instanceId === id)) {
              if (yield* fs.exists(path)) continue;
              const temporary = `${path}.${randomUUID()}.tmp`;
              yield* fs
                .writeFileString(temporary, contents, { mode: 0o600 })
                .pipe(
                  Effect.andThen(fs.rename(temporary, path)),
                  Effect.ensuring(fs.remove(temporary, { force: true }).pipe(Effect.ignore)),
                );
            }
            return provider;
          }),
        );
      }
      if (claudeCode) {
        const component = { ...claudeCode, ...claudeCodeReadiness(yield* claudeCodeState) };
        for (const [id, provider] of Object.entries(providers)) {
          if (usesManagedClaudeCode(provider))
            providers[id] = { ...provider, config: { ...provider.config, claudeCode: component } };
        }
      }
      const configuration: AgentRuntimeConfiguration = {
        home: join(config.nodexHome, "agent-runtime"),
        cwd: projectlessWorkspaceRoot,
        hostFilesDir: assets.rootPath,
        providers,
        composerPredictions: snapshot.composerPredictions.enabled,
        automaticWorkAtOnce: snapshot.agentRuntime.automaticWorkAtOnce,
        pausedThreadIds: yield* heldThreadIds(modules),
        modelPolicy: snapshot.modelPolicy,
        subagentsMayDelegate: snapshot.agentRuntime.subagentsMayDelegate,
        continueAfterUsageLimits: snapshot.agentRuntime.continueAfterUsageLimits,
        host: { tools: appToolCatalog, ...(plugins ? { sessionPlugins: true } : {}) },
      };
      for (const [id, provider] of Object.entries(providers)) drivers.set(id, provider.driver);
      return { configuration, environment, executable };
    });
    const quiescence = yield* makeQuiescence(join(config.nodexHome, "agent-runtime"));
    const analytics = yield* ProductAnalytics;
    const diagnostics = Option.getOrUndefined(yield* Effect.serviceOption(HostDiagnostics));
    const runtime = yield* makeSupervisor<
      Exclude<
        | Effect.Services<ReturnType<typeof makeHost>>
        | Effect.Services<ReturnType<typeof acquireAgentRuntimeProcess>>,
        Scope.Scope
      >
    >({
      reportStartFailure: diagnostics?.reportAgentRuntimeStartFailure,
      acquire: (host) =>
        Effect.gen(function* () {
          const { configuration, environment, executable } = yield* readConfiguration;
          yield* ensureProjectlessWorkspaceRoot;
          const entryPath = agentRuntimeEntrypoint(config);
          // A development build can lack the bundle; say so instead of a bare process exit.
          if (!(yield* fs.exists(entryPath)))
            return yield* new AgentRuntimeProcessError({
              reason: "start",
              startFailure: "runtime-entrypoint-missing",
              message: `Agent execution is not built: ${entryPath} is missing (vp run build:agent-runtime)`,
            });
          const connection = yield* acquireAgentRuntimeProcess({
            executable,
            entryPath,
            configuration,
            environment,
            profileHome: config.nodexHome,
            agentRunner: hostPolicy?.agentRunner,
            host,
            productEvent: analytics.recordFromRuntime,
            predictionChanged: (id) => PubSub.publish(predictionChanges, id).pipe(Effect.asVoid),
            providerCatalogChanged: keptProviderCatalog.invalidate,
          });
          prepared.set(connection.identity, configuration);
          preparedEnvironment.set(connection.identity, environment);
          return connection;
        }),
      activate: (connection) => {
        const configuration = prepared.get(connection.identity);
        if (!configuration) return Effect.fail(new Error("Execution configuration is unavailable"));
        return makeHost(connection, {
          notifyExecutionHoldTarget,
          ...(plugins ? { plugins } : {}),
          desktop,
          workspaceEnvironment: workspace.environment,
          presentation,
          withdrawals,
          projectlessId,
          get providers() {
            return prepared.get(connection.identity)?.providers ?? configuration.providers;
          },
          providerDriver: (id) => drivers.get(id),
          ...(offersCodex
            ? {
                checkCodex: (id: string) =>
                  drivers.get(id) === "codex"
                    ? readCodexAvailability.pipe(
                        Effect.map((state) =>
                          state.status === "unavailable" ? state.message : null,
                        ),
                      )
                    : Effect.succeed(null),
              }
            : {}),
          ...(components && claudeCode
            ? {
                checkClaudeCode: (id: string) =>
                  isManagedClaudeInstance(id, drivers.get(id))
                    ? ensureClaudeCode(components)
                    : Effect.succeed(null),
              }
            : {}),
          execute,
          agentInstructions: settings.snapshot().pipe(
            Effect.map((snapshot) => snapshot.agentRuntime.instructions),
            Effect.orDie,
          ),
          instructionProviders: (instanceIds) =>
            connection.request("providers.read", { instanceIds }).pipe(
              Effect.flatMap((providers) =>
                providerCatalog.project(providers).pipe(
                  // Settings also shows model inventory for accounts without a live instance.
                  Effect.map((projected) =>
                    projected.filter(({ instanceId }) =>
                      providers.some((provider) => provider.instanceId === instanceId),
                    ),
                  ),
                ),
              ),
              Effect.orElseSucceed(() => []),
            ),
        }).pipe(
          Effect.tap(() =>
            userInputAutoResolution
              .attach(connection)
              .pipe(
                Effect.catchCause(() =>
                  Effect.logWarning(
                    "Question deadlines are unavailable for this execution process",
                  ),
                ),
              ),
          ),
          Effect.tap(() =>
            activity
              .attach(connection)
              .pipe(
                Effect.catchCause(() =>
                  Effect.logWarning("Session activity is unavailable for this execution process"),
                ),
              ),
          ),
          Effect.tap(() => product.reconcileSessionActivity(connection).pipe(Effect.forkScoped)),
          Effect.tap(() =>
            Deferred.await(toolsReady).pipe(
              Effect.andThen(
                // Its own failure must not block cleanup or live reconciliation below.
                product
                  .reconcileStore(
                    connection,
                    `${core.identity.profileId}:${core.identity.storeEpoch}`,
                  )
                  .pipe(
                    Effect.catchCause((cause) =>
                      Effect.logWarning(
                        "Session reconciliation will retry after the next connection",
                      ).pipe(
                        Effect.annotateLogs({ cause, runtimeId: connection.identity.runtimeId }),
                      ),
                    ),
                  ),
              ),
              Effect.andThen(product.cleanupDeletedSessions),
              Effect.andThen(product.reconcileLiveExecutions()),
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "Agent execution reconciliation will retry after the next connection",
                ).pipe(Effect.annotateLogs({ cause, runtimeId: connection.identity.runtimeId })),
              ),
              Effect.forkScoped,
            ),
          ),
        );
      },
      idle: { after: AGENT_RUNTIME_IDLE_AFTER, quiescent: reportsNoWork },
      quiescence,
    });
    const refresh = (yield* makeProviderSettingsRefresh({
      states: runtime.connectionChanges,
      current: runtime.currentConnection,
      apply: (connection) =>
        Effect.gen(function* () {
          const { configuration } = yield* readConfiguration;
          const result = yield* connection.request("providers.configure", {
            providers: configuration.providers,
            automaticWorkAtOnce: configuration.automaticWorkAtOnce,
            modelPolicy: configuration.modelPolicy,
            subagentsMayDelegate: configuration.subagentsMayDelegate,
            continueAfterUsageLimits: configuration.continueAfterUsageLimits,
          });
          prepared.set(connection.identity, configuration);
          return result;
        }),
    })).pipe(
      Effect.mapError((cause) => new AgentRuntimeProviderConfigurationError({ cause })),
      Effect.map((result) => result ?? { applied: true, deferredInstanceIds: [] }),
    );
    const refreshProviders = requestProviderComponents.pipe(Effect.andThen(refresh));
    const refreshPredictions = yield* makeProviderSettingsRefresh({
      states: runtime.connectionChanges,
      current: runtime.currentConnection,
      apply: (connection) =>
        settings.snapshot().pipe(
          Effect.flatMap(({ composerPredictions }) =>
            connection.request("native.prediction.configure", {
              enabled: composerPredictions.enabled,
            }),
          ),
        ),
    });
    yield* settings.composerPredictionSettingsChanges.pipe(
      Stream.runForEach(() =>
        refreshPredictions.pipe(
          Effect.catch(() => Effect.logWarning("Could not refresh prediction preferences")),
        ),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
    // Agents are checked on a schedule only while someone is there to see the answer.
    yield* Stream.zipLatest(
      presence.atWindow,
      runtime.connectionChanges.pipe(
        // A process that stopped answering may have missed the last report, so it hears it again.
        Stream.map((state) => (state.status === "ready" ? state.generation : null)),
        Stream.changes,
        Stream.filter((generation) => generation !== null),
      ),
    ).pipe(
      Stream.runForEach(([atWindow]) =>
        runtime
          .whileRunning(runtime.request("host-presence.report", { atWindow }))
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Agent checks could not learn whether someone is there").pipe(
                Effect.annotateLogs({ cause }),
              ),
            ),
          ),
      ),
      Effect.forkScoped,
    );
    yield* settings.modelPolicyChanges.pipe(
      Stream.drop(1),
      Stream.runForEach(() =>
        confirmModelRetirement({
          refresh: refreshProviders,
          stop: runtime.withStopped(Effect.void),
        }),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* Deferred.succeed(ready, runtime);
    const codexCatalogReady = yield* Deferred.make<void>();
    if (platform.package.current.status === "unavailable") {
      yield* platform.package.available.pipe(
        Effect.andThen(refresh),
        Effect.catch(() => Effect.logWarning("Codex availability could not refresh.")),
        Effect.andThen(Deferred.succeed(codexCatalogReady, undefined)),
        Effect.forkScoped({ startImmediately: true }),
      );
    }
    if (nodexAccount)
      yield* nodexAccount.onModelsChanged(
        confirmModelRetirement({
          refresh: refreshProviders,
          stop: runtime
            .withStopped(
              Effect.logWarning(
                "Agent execution stopped because Nodex model retirement could not be confirmed",
              ),
            )
            .pipe(Effect.orDie),
        }).pipe(Effect.ensuring(keptProviderCatalog.invalidate)),
      );
    if (components && offersCodex) {
      yield* components.changes.pipe(
        Stream.map(({ components }) => components.find(({ id }) => id === "codex")),
        Stream.filter((component) => component !== undefined),
        Stream.map((component) => {
          if (!component.enabled) return "turned-off";
          const { installation } = component;
          if (installation.status === "failed" && installation.retryAt === null) return "failed";
          return installation.status === "installed" || installation.status === "on-demand"
            ? installation.status
            : "installing";
        }),
        Stream.changes,
        Stream.runForEach((status) =>
          (status === "on-demand"
            ? requestProviderComponents.pipe(Effect.andThen(requestCodexForSessions))
            : Effect.void
          ).pipe(
            Effect.andThen(refresh),
            Effect.catch(() => Effect.logWarning("Codex Component readiness could not refresh.")),
          ),
        ),
        Effect.forkScoped,
      );
      yield* Stream.fromSchedule(Schedule.spaced("15 seconds")).pipe(
        Stream.runForEach(() =>
          Effect.gen(function* () {
            const state = yield* codexState;
            if (
              !platform.usesExternalExecutable &&
              state?.enabled &&
              state.installation.status === "on-demand" &&
              (yield* platform.accountPresent)
            )
              yield* components.request("codex");
          }),
        ),
        Effect.forkScoped,
      );
      yield* database.projectSessionInvalidations.pipe(
        Stream.debounce("250 millis"),
        Stream.runForEach(() => requestCodexForSessions.pipe(Effect.ignore)),
        Effect.forkScoped,
      );
    }
    if (components && claudeCode) {
      yield* components.changes.pipe(
        Stream.filter((snapshot) => snapshot.components.some(({ id }) => id === "claude-code")),
        Stream.map((snapshot) =>
          claudeCodeReadiness(snapshot.components.find(({ id }) => id === "claude-code")),
        ),
        Stream.changesWith(
          (first, second) => first.status === second.status && first.message === second.message,
        ),
        Stream.runForEach(() =>
          refreshProviders.pipe(
            Effect.catch(() => Effect.logWarning("Claude Code readiness could not refresh.")),
          ),
        ),
        Effect.forkScoped({ startImmediately: true }),
      );
    }
    const subscriptionUsage = yield* makeSubscriptionUsage({
      meters: (yield* settings.snapshot()).usageMeters,
      meterChanges: settings.usageMeterSettingsChanges,
      declared: settings.snapshot().pipe(
        Effect.map((snapshot) =>
          declaredSubscriptionAgents([
            ...snapshot.agentProfiles,
            ...snapshot.acpAgents.instances.map((instance) => ({
              ...managedAcpBinding(instance.id),
              id: instance.id,
              enabled: instance.enabled,
              settings: {},
            })),
          ]),
        ),
      ),
      known: product.knownCatalog(),
      refresh: (instanceIds) => product.catalog({ instanceIds, refresh: true, readUsage: true }),
      refreshWhileRunning: (instanceIds) =>
        product.catalogWhileRunning({ instanceIds, refresh: true, readUsage: true }),
      logout: product.logoutProviders,
      served: providerCatalog.served,
      connectionChanges: runtime.connectionChanges,
      activityChanges: activity.activityChanges,
    });
    // A reset credit gives the person's Codex account room now, so its replies stop waiting.
    const codexAccount = Option.getOrUndefined(yield* Effect.serviceOption(CodexAccount));
    if (codexAccount)
      yield* codexAccount.resets.pipe(
        Stream.runForEach(() =>
          runtime.getUnlessQuiet.pipe(
            Effect.flatMap((connection) =>
              connection
                ? connection.request("usage-waits.continue", {
                    providerInstanceIds: [CODEX_BINDING.instanceId],
                  })
                : Effect.void,
            ),
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "Replies waiting for the Codex usage limit could not continue",
              ).pipe(Effect.annotateLogs({ cause })),
            ),
          ),
        ),
        Effect.forkScoped,
      );
    if (codexAccount)
      yield* followAccountPlan({
        instanceId: CODEX_BINDING.instanceId,
        plans: SubscriptionRef.changes(codexAccount.snapshot).pipe(Stream.map(reportedPlan)),
        kept: keptProviderCatalog.saved,
        read: product
          .catalog({
            instanceIds: [CODEX_BINDING.instanceId],
            refresh: true,
            waitForChecks: true,
          })
          // Only a whole catalog is kept for when execution is stopped.
          .pipe(Effect.tap(() => product.catalogWhileRunning({}))),
      }).pipe(Effect.forkScoped);
    // Managed worktree listing and retention learn about Agent chats from here on.
    yield* (yield* AgentChatWorktrees).register(product.worktreeChats);
    yield* Stream.mergeAll(
      [
        database.projectSessionInvalidations.pipe(Stream.map(() => undefined)),
        Stream.fromSchedule(Schedule.spaced("15 seconds")).pipe(Stream.map(() => undefined)),
        activity.activityChanges.pipe(Stream.map(() => undefined)),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Stream.debounce("250 millis"),
      Stream.runForEach(() =>
        runtime.currentConnection.pipe(
          Effect.flatMap((connection) =>
            connection
              ? Effect.succeed(connection)
              : pageWorkspaces.cleanupDue.pipe(
                  Effect.flatMap((due) => (due ? runtime.get() : Effect.succeed(null))),
                ),
          ),
          Effect.flatMap(pageWorkspaces.reconcile),
          Effect.catchCause((cause) =>
            Effect.logWarning("Page Workspace reconciliation deferred").pipe(
              Effect.annotateLogs({ cause }),
            ),
          ),
        ),
      ),
      Effect.forkScoped,
    );
    const agentsMap = yield* makeAgentsMap({
      activity: activity.readAll,
      waits: readLiveWaits(modules),
      connect: Effect.gen(function* () {
        const current = yield* runtime.currentConnection;
        if (current) return current;
        return (yield* runtimeExists) ? yield* runtime.get() : null;
      }),
      resolveSessions: yield* SessionActivity.coreSessionResolver,
      placements: (ids) =>
        modules.workspace.read({ kind: "session_sidebar_placements", session_ids: ids }).pipe(
          Effect.map((snapshot) => {
            if (snapshot.value.kind !== "session_sidebar_placements")
              throw new Error("Core did not return Session placements.");
            return snapshot.value.placements.map(projectWorkspaceSessionSidebarPlacementFromCore);
          }),
        ),
      changes: [activity.executionChanges, database.workInvalidations, database.inboxInvalidations],
    });
    return Context.make(AgentRuntimeSupervisor, runtime).pipe(
      Context.add(AgentsMap, agentsMap),
      Context.add(AgentRuntimeSessionActivity, {
        read: activity.read,
        readAll: activity.readAll,
        activityChanges: activity.activityChanges,
        connection: runtime.connectionState,
        connectionChanges: runtime.connectionChanges,
      }),
      // Changed Agent settings can add, remove, or change subscription accounts.
      Context.add(AgentRuntimeProviderConfiguration, {
        catalogChanges: Stream.fromEffect(Deferred.await(codexCatalogReady)),
        // An idle Runtime may never publish provider changes after a settings edit.
        refresh: refreshProviders.pipe(
          Effect.ensuring(keptProviderCatalog.invalidate),
          Effect.ensuring(subscriptionUsage.reread),
        ),
      }),
      Context.add(AgentRuntimeSubscriptionUsage, subscriptionUsage),
      Context.add(AgentRuntimeApplication, product),
      Context.add(MessageWithdrawals, withdrawals),
      Context.add(HostActivation, {
        activate: (tools) => Deferred.succeed(toolsReady, tools).pipe(Effect.asVoid),
        resume: requestProviderComponents.pipe(
          Effect.andThen(requestCodexForSessions.pipe(Effect.ignore)),
          Effect.andThen(runtime.getUnlessQuiet),
          Effect.asVoid,
        ),
      }),
    );
  }).pipe(
    Effect.mapError(
      (cause) =>
        new MainApplicationError({ phase: "startup", operation: "agent-runtime-host", cause }),
    ),
  ),
).pipe(Layer.provide(NodeServices.layer));

/** Execution and its Host-owned capabilities acquire before product tools activate. */
export const runtime = supervisor.pipe(
  Layer.provideMerge(Layer.mergeAll(promptImagesLayer, sessionWorkspaceLayer, pluginBroker)),
);

/** Product tool semantics activate after Session, Workbench and automation Modules exist. */
export const hostTools = Layer.effectDiscard(
  Effect.gen(function* () {
    const activation = yield* HostActivation;
    const { execute } = yield* HostToolExecutor;
    yield* activation.activate(execute);
    const config = yield* MainConfig;
    const runId = config.isolatedRunId;
    if (config.environment[AGENT_RUNTIME_STARTUP_PROBE_ENV] === "1" && runId) {
      // Only an explicitly supervised disposable launch forces the otherwise lazy runtime.
      const runtime = yield* AgentRuntimeSupervisor;
      const connection = yield* runtime.get();
      const node = yield* ExecutionNode;
      if (node.status !== "available") return yield* Effect.fail(new Error(node.message));
      const fs = yield* FileSystem.FileSystem;
      const directory = join(config.nodexHome, "run");
      const file = join(directory, AGENT_RUNTIME_STARTUP_EVIDENCE_FILE);
      const evidence: AgentRuntimeStartupEvidence = {
        schemaVersion: 1,
        runId,
        hostPid: process.pid,
        runtimeId: connection.identity.runtimeId,
        runtimeGeneration: connection.identity.runtimeGeneration,
        nodeSource: node.source,
        nodeVersion: node.version,
      };
      yield* fs.makeDirectory(directory, { recursive: true });
      yield* fs.writeFileString(`${file}.tmp`, JSON.stringify(evidence), { mode: 0o600 });
      yield* fs.rename(`${file}.tmp`, file);
      return;
    }
    yield* activation.resume.pipe(
      Effect.catchCause(() =>
        Effect.logWarning("Agent execution will resume on the next operation"),
      ),
      Effect.forkScoped,
    );
  }).pipe(
    Effect.mapError(
      (cause) =>
        new MainApplicationError({
          phase: "startup",
          operation: "agent-runtime-startup-probe",
          cause,
        }),
    ),
  ),
);
