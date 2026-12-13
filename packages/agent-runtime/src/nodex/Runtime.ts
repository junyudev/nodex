import * as Delegation from "./Delegation.ts";
import * as ModelPolicy from "./ModelPolicy.ts";
import { DEFAULT_MODEL_POLICY } from "../../../../src/shared/model-policy.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { FetchHttpClient } from "effect/http";
import type { ProviderInstanceConfigMap } from "@nodex/runtime-contracts";
import { DEFAULT_SIGNAL_EXPORT } from "@nodex/runtime-shared/observability";
import * as OtelEnvironment from "@nodex/runtime-shared/otelEnvironment";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@nodex/provider-core/server/ProviderContinuationRequests";
import * as ProviderEventLoggers from "@nodex/provider-core/server/ProviderEventLoggers";
import * as ProviderLatestVersions from "@nodex/provider-core/server/ProviderLatestVersions";
import * as McpProviderSessions from "@nodex/provider-core/server/McpProviderSessions";
import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as ProjectEnrichment from "../project/ProjectEnrichmentService.ts";
import * as ProjectFavicon from "../project/ProjectFaviconResolver.ts";
import * as RepositoryIdentity from "../project/RepositoryIdentityResolver.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as ProviderHost from "../provider/ProviderHostLive.ts";
import * as ProviderInstances from "../provider/ProviderInstanceRegistry.ts";
import { pendingProviderModels } from "../provider/PendingProviderModels.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as CodexInstallation from "../provider/CodexInstallation.ts";
import * as AntigravityInstallation from "../provider/AntigravityInstallation.ts";
import * as AntigravityUsage from "../provider/Drivers/AntigravityUsage.ts";
import { BUILT_IN_DRIVERS } from "../provider/builtInDrivers.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ResetCredits from "../provider/resetCreditCoordinator.ts";
import * as AcpRegistrySupport from "@nodex/provider-acp-registry/server/AcpRegistrySupport";
import * as OpenCodeRuntime from "@nodex/provider-opencode/server/OpenCodeRuntime";
import * as OpenCodeServerLedger from "@nodex/provider-opencode/server/OpenCodeServerLedger";
import * as CodexAdapter from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as ClaudeAdapter from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as DesktopTools from "../desktopTools/Layer.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as ResourceCleanup from "../orchestration-v2/ResourceCleanupService.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as Recovery from "../orchestration-v2/ProviderRuntimeRecoveryService.ts";
import * as ProviderSessions from "../orchestration-v2/ProviderSessionManager.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as Duration from "effect/Duration";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as ServerActivation from "../serverActivation.ts";
import * as ImportedExecution from "./ImportedExecution.ts";
import * as ProviderConfiguration from "./ProviderConfiguration.ts";
import * as ProviderDeclarations from "./ProviderDeclarations.ts";
import { NodePtyAdapterLive } from "./NodePtyAdapter.ts";
import * as AgentProcessPriority from "../platform/node/AgentProcessPriority.ts";
import type { AgentRuntimeConfiguration } from "./Interface.ts";
import type { AgentRuntimeStopReason } from "./ProcessLifecycle.ts";

const layerPlatform = Layer.mergeAll(
  FetchHttpClient.layer,
  NodePtyAdapterLive,
  AgentProcessPriority.layer,
).pipe(Layer.provideMerge(NodeServices.layer));

/** Configuration derives every writable path beneath the dedicated runtime home. */
export const layerConfiguration = (configuration: AgentRuntimeConfiguration) =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const path = yield* Path.Path;
      if (!path.isAbsolute(configuration.home)) {
        return yield* Effect.fail(new Error("Agent Runtime home must be an absolute path."));
      }
      const derived = yield* ServerConfig.deriveServerPaths(configuration.home, undefined, {
        baseDirIsExplicit: true,
      });
      const paths = { ...derived, dbPath: path.join(configuration.home, "agent-runtime.sqlite") };
      yield* ServerConfig.ensureServerDirectories(paths);
      return ServerConfig.make({
        ...paths,
        cwd: configuration.cwd,
        baseDir: configuration.home,
        logLevel: "Error",
        traceMinLevel: "Info",
        traceTimingEnabled: false,
        traceBatchWindowMs: 200,
        traceMaxBytes: 10 * 1024 * 1024,
        traceMaxFiles: 10,
        otlpTracesUrl: undefined,
        otlpMetricsUrl: undefined,
        otlpLogsUrl: undefined,
        otlpTracesExport: DEFAULT_SIGNAL_EXPORT,
        otlpMetricsExport: DEFAULT_SIGNAL_EXPORT,
        otlpLogsExport: DEFAULT_SIGNAL_EXPORT,
        otelEnvironment: OtelEnvironment.none,
        mode: "desktop",
        port: 0,
        host: "127.0.0.1",
        staticDir: undefined,
        devUrl: undefined,
        devAllowedOrigins: [],
        noBrowser: true,
        startupPresentation: "headless",
        desktopBootstrapToken: undefined,
        autoBootstrapProjectFromCwd: false,
        logWebSocketEvents: false,
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      });
    }),
  ).pipe(Layer.provide(layerPlatform));

const layerStoredSettings = ServerSettings.layer.pipe(
  Layer.provide(ServerSecretStore.layer),
  Layer.provideMerge(Sqlite.layerConfig),
);
const layerSettings = Layer.effect(
  ServerSettings.ServerSettingsService,
  Effect.gen(function* () {
    return ProviderConfiguration.effectiveSettings(
      yield* ServerSettings.ServerSettingsService,
      yield* ProviderConfiguration.ProviderPolicy,
    );
  }),
).pipe(Layer.provide(layerStoredSettings), Layer.provideMerge(Sqlite.layerConfig));
const layerPower = Layer.effect(HostPowerMonitor.HostPowerMonitor, HostPowerMonitor.make());
const layerBackground = BackgroundPolicy.layer.pipe(
  Layer.provide(layerPower),
  Layer.provide(layerSettings),
);
const layerProjectEnrichment = ProjectEnrichment.layer.pipe(
  Layer.provide(ProjectFavicon.layer.pipe(Layer.provide(WorkspacePaths.layer))),
  Layer.provide(RepositoryIdentity.layer),
);
const layerProviderInfrastructure = Layer.mergeAll(
  CodexAdapter.layerAppServerClientFactory,
  ClaudeAdapter.layerQueryRunner,
  IdAllocator.layer,
  McpProviderSessions.layer,
  ProviderContinuationRequests.layer,
  ProviderLatestVersions.layer,
  ResetCredits.layer,
  ModelManifest.layerModelCatalog.pipe(Layer.provideMerge(ModelManifest.layer)),
  CodexInstallation.CodexInstallation.layer,
  AntigravityInstallation.AntigravityInstallation.layer,
  AcpRegistrySupport.layerFromHost.pipe(Layer.provide(ProviderHost.layer)),
  OpenCodeRuntime.layer.pipe(
    Layer.provide(
      Layer.unwrap(
        Effect.gen(function* () {
          const configuration = yield* ServerConfig.ServerConfig;
          return OpenCodeServerLedger.layer({ stateDir: configuration.stateDir });
        }),
      ),
    ),
  ),
).pipe(
  Layer.provideMerge(ModelManifest.layer),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(ServerEnvironment.layerIdentity),
  Layer.provideMerge(ServerSecretStore.layer),
);

const WORKER_STOP_TIMEOUT = Duration.seconds(1);

/**
 * Why this process stops, as the Host's shutdown request says. A process stopped without that
 * request lost its Host, which is a failure.
 */
export class StopReason extends Context.Service<StopReason, Ref.Ref<AgentRuntimeStopReason>>()(
  "nodex/agent-runtime/StopReason",
) {}
export const layerStopReason = Layer.effect(
  StopReason,
  Ref.make<AgentRuntimeStopReason>("failure"),
);

/** Parked background workers start only after startup recovery admits commands. */
class ExecutionActivation extends Context.Service<ExecutionActivation, Deferred.Deferred<void>>()(
  "nodex/agent-runtime/ExecutionActivation",
) {}
const layerActivation = Layer.effect(ExecutionActivation, Deferred.make<void>());
const layerServerActivation = Layer.effect(
  ServerActivation.ServerActivation,
  ExecutionActivation.useSync((activation) => Deferred.await(activation)),
);

/**
 * The engine is the orchestration production composition. Nodex supplies only platform
 * capabilities and its explicit policy overrides; HTTP/MCP credentials come from the scoped
 * transport host, never from a renderer.
 */
export const layerEngine = (configuration: AgentRuntimeConfiguration) =>
  Layer.unwrap(
    ProviderDeclarations.admit(configuration.providers).pipe(
      Effect.map((providers) => layerAdmittedEngine(configuration, providers)),
    ),
  );

const layerAdmittedEngine = (
  configuration: AgentRuntimeConfiguration,
  providers: ProviderInstanceConfigMap,
) => {
  const modelPolicy = configuration.modelPolicy ?? DEFAULT_MODEL_POLICY;
  const configMap = ModelPolicy.executionProviders(modelPolicy, providers);
  const layerPolicy = ProviderConfiguration.layerPolicy(configMap);
  const layerInstances = ProviderInstances.layer({
    drivers: BUILT_IN_DRIVERS,
    configMap,
    pendingModels: pendingProviderModels,
  }).pipe(Layer.provide(ProviderHost.layer), Layer.provide(layerProviderInfrastructure));
  return Layer.mergeAll(
    RuntimeLayer.layerProduction,
    RuntimeLayer.layerEventSink,
    RuntimeLayer.layerStores,
  )
    .pipe(
      Layer.provide(ResourceCleanup.layer),
      Layer.provideMerge(
        Layer.unwrap(
          Effect.map(ServerConfig.ServerConfig, ({ attachmentsDir }) =>
            DesktopTools.layer(configuration.home, attachmentsDir).pipe(
              Layer.provide(RuntimeLayer.layerRuntimeApprovalsProvided),
              Layer.provide(RuntimeLayer.layerEventSink),
            ),
          ),
        ),
      ),
      Layer.provide(layerServerActivation),
      Layer.provideMerge(layerActivation),
      Layer.provideMerge(ProjectionStore.layer),
      Layer.provideMerge(ThreadCommandExecutor.layer),
      Layer.provideMerge(ProviderAdapterRegistry.layerFromProviderInstanceRegistry),
      Layer.provideMerge(layerProjectEnrichment),
      Layer.provideMerge(WorkspacePaths.layer),
      // Rewind anchors on Run ordinals; nothing is written into user repositories.
      Layer.provideMerge(CheckpointStore.layerWithoutWorkspaceState),
      Layer.provideMerge(GitVcsDriver.layer),
      Layer.provideMerge(TextGeneration.layer),
      Layer.provideMerge(AntigravityUsage.layer.pipe(Layer.provide(ProviderHost.layer))),
      Layer.provideMerge(ProviderRegistry.layer),
      Layer.provideMerge(layerInstances),
      Layer.provideMerge(layerProviderInfrastructure),
      Layer.provideMerge(layerBackground),
      Layer.provideMerge(layerSettings),
      Layer.provideMerge(layerPolicy),
    )
    .pipe(
      Layer.provideMerge(
        Layer.effect(
          Delegation.RuntimeDelegation,
          Delegation.make(configuration.subagentsMayDelegate ?? true),
        ),
      ),
      Layer.provideMerge(
        Layer.effect(ModelPolicy.RuntimeModelPolicy, ModelPolicy.make(modelPolicy, providers)),
      ),
    )
    .pipe(
      Layer.provideMerge(ServerSecretStore.layer),
      Layer.provideMerge(layerConfiguration(configuration)),
      Layer.provideMerge(layerPlatform),
    );
};

/**
 * Recovery finishes before external command admission, the outbox worker and parked
 * production workers start.
 */
export const acquireExecution = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const recovery = yield* Recovery.ProviderRuntimeRecoveryService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const sessions = yield* ProviderSessions.ProviderSessionManagerV2;
  const stopReason = yield* StopReason;
  yield* ImportedExecution.consume((yield* ServerConfig.ServerConfig).baseDir);
  yield* settings.start;
  yield* recovery.recover;
  yield* orchestrator.recoverDelegatedTasks;
  yield* orchestrator.recoverContextRequests;
  const worker = yield* EffectWorker.runDaemon.pipe(Effect.forkScoped);
  yield* Deferred.succeed(yield* ExecutionActivation, undefined);
  // Restart intent is durable before anything slow: a running worker would settle an intent
  // the moment it is written, and one stuck in an uninterruptible step only gets a moment.
  yield* Effect.addFinalizer(() =>
    Fiber.interrupt(worker).pipe(
      Effect.timeoutOption(WORKER_STOP_TIMEOUT),
      Effect.andThen(Ref.get(stopReason)),
      Effect.flatMap(recovery.prepareForShutdown),
      Effect.ensuring(sessions.shutdown),
      Effect.andThen(recovery.reconcile("shutdown")),
      Effect.ignoreCause,
    ),
  );
  return { orchestrator, recovery };
});
