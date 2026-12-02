import {
  officialAcpRegistryIconUrlForAgentId,
  ProviderDriverKind,
  resolveOfficialAcpRegistryIconUrl,
  TextGenerationError,
  AcpRegistryOperationError,
  type ServerProvider,
  type ServerProviderModel,
} from "@nodex/runtime-contracts";
import { AcpRegistrySettings } from "../settings.ts";
import * as HostProcess from "@nodex/runtime-shared/HostProcess";
import { createModelCapabilities } from "@nodex/runtime-shared/model";
import * as Clock from "effect/Clock";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProviderHost from "@nodex/provider-core/server/ProviderHost";
import { AcpRegistryAdapterV2Driver, type AcpRegistryAdapterV2DriverEnv } from "./adapter.ts";
import type { ProviderTextGeneration } from "@nodex/provider-core/server/textGeneration";
import { ProviderDriverError } from "@nodex/provider-core/server/errors";
import { makeManagedServerProvider } from "@nodex/provider-core/server/managedProvider";
import { mergeProviderInstanceEnvironment } from "@nodex/provider-core/server/instanceEnvironment";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@nodex/provider-core/server/driver";
import { providerModelsFromSettings } from "@nodex/provider-core/server/snapshotProbe";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@nodex/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@nodex/provider-core/server/snapshotSettings";
import {
  type AcpRegistryAvailableCommands,
  type AcpRegistryConfigurationProbe,
  type AcpRegistryConfigurationProbeResult,
  type AcpRegistryLiveConfiguration,
  deleteAcpRegistrySession,
  disableAcpRegistryProvider,
  listAcpRegistrySessions,
  listAcpRegistryProviders,
  logoutAcpRegistry,
  probeAcpRegistryConfiguration,
  setAcpRegistryProvider,
} from "./probe.ts";
import * as AcpRegistrySupport from "./AcpRegistrySupport.ts";
import * as AcpRegistryRuntimeCoordinator from "./AcpRegistryRuntimeCoordinator.ts";
import * as AcpRegistryAuth from "./auth.ts";
import * as AcpRegistryConnectionState from "./connectionState.ts";

const registryKind = ProviderDriverKind.make("acpRegistry");
const workbuddyKind = ProviderDriverKind.make("workbuddy");
const decodeSettings = Schema.decodeSync(AcpRegistrySettings);
// How long a successful discovery probe stays valid. Periodic health
// refreshes reuse it instead of spawning a fresh disposable ACP session;
// failed or unauthenticated probes are never cached so a completed sign-in
// is detected on the next refresh.
const PROBE_SUCCESS_TTL_MS = 15 * 60 * 1_000;
const WORKBUDDY_CATALOG_TTL_MS = 60 * 1_000;
const MAINTENANCE = makeManualOnlyProviderMaintenanceCapabilities({
  provider: registryKind,
  packageName: null,
});

const makeUnsupportedTextGeneration = (): ProviderTextGeneration => {
  const unsupported = (operation: string) =>
    Effect.fail(
      new TextGenerationError({
        operation,
        detail: "ACP Registry instances do not provide application text generation.",
      }),
    );
  return {
    generateStructured: () => unsupported("generateStructured"),
    generateCommitMessage: () => unsupported("generateCommitMessage"),
    generatePrContent: () => unsupported("generatePrContent"),
    generateBranchName: () => unsupported("generateBranchName"),
    generateReviewGuide: () => unsupported("generateReviewGuide"),
  };
};

function modelsFromDiscovery(
  discovery: AcpRegistryLiveConfiguration | undefined,
  customModels: ReadonlyArray<string>,
  preset?: AcpRegistrySettings["preset"],
): ReadonlyArray<ServerProviderModel> {
  if (discovery === undefined) return [];
  const discovered = discovery?.models ?? [];
  const isWorkbuddy = preset === "workbuddy";
  const defaultModel = isWorkbuddy
    ? (discovered.find((model) => model.id === discovery.currentModelId && model.creditMultiplier === 0) ??
        discovered.find((model) => model.creditMultiplier === 0))?.id
    : discovery.currentModelId;
  // Discovered session config options and modes ride on every model so the
  // composer's generic option controls can drive them per thread.
  const capabilities = createModelCapabilities({
    optionDescriptors: discovery?.configOptions ?? [],
    inputModalities: discovery?.inputModalities,
  });
  const builtInModels: ReadonlyArray<ServerProviderModel> =
    !isWorkbuddy && discovered.length === 0 && discovery.supportsModelSelection !== true
      ? [
          {
            slug: "default",
            name: "Default",
            isCustom: false,
            isDefault: true,
            capabilities,
          },
        ]
      : discovered.map((model) => ({
          slug: model.id,
          name: model.name,
          isCustom: false,
          ...(model.id === defaultModel ? { isDefault: true } : {}),
          ...(model.creditMultiplier === undefined ? {} : { creditMultiplier: model.creditMultiplier }),
          capabilities,
        }));
  return providerModelsFromSettings(
    builtInModels,
    isWorkbuddy || discovery.supportsModelSelection === false ? [] : customModels,
    capabilities,
  );
}

export function acpRegistrySnapshotReadiness(
  inspection:
    | AcpRegistrySupport.AcpRegistryInspection
    | { readonly status: "failed"; readonly message: string },
): Pick<ServerProvider, "installed" | "version" | "status" | "message"> {
  switch (inspection.status) {
    case "ready":
      return { installed: true, version: inspection.version, status: "ready" };
    case "unconfigured":
      return {
        installed: false,
        version: null,
        status: "warning",
        message:
          "Select an ACP Registry agent or configure a local ACP executable before starting a thread.",
      };
    case "not_found":
      return {
        installed: false,
        version: null,
        status: "error",
        message: `ACP Registry does not contain agent '${inspection.agentId}'.`,
      };
    case "unsupported":
      return {
        installed: false,
        version: inspection.version,
        status: "error",
        message: `ACP Registry agent '${inspection.agentId}' has no compatible distribution for this environment.`,
      };
    case "missing_runner":
      return {
        installed: false,
        version: inspection.version,
        status: "error",
        message:
          inspection.distribution === "local"
            ? "Local ACP executable is not available on this environment's PATH."
            : `ACP executable '${inspection.runner}' is not available on this environment's PATH.`,
      };
    case "unprepared":
      return {
        installed: false,
        version: inspection.version,
        status: "warning",
        message: `ACP Registry agent '${inspection.agentId}' has not been prepared on this environment.`,
      };
    case "failed":
      return {
        installed: false,
        version: null,
        status: "error",
        message: inspection.message,
      };
  }
}

interface SnapshotIdentity {
  readonly instanceId: ProviderInstance["instanceId"];
  readonly displayName: string | undefined;
  readonly accentColor: string | undefined;
  readonly continuationKey: string;
}

function baseSnapshot(
  input: SnapshotIdentity & {
    readonly settings: AcpRegistrySettings;
    readonly checkedAt: string;
    readonly installed: boolean;
    readonly version: string | null;
    readonly status: ServerProvider["status"];
    readonly auth: ServerProvider["auth"];
    readonly documentationUrl?: string;
    readonly message?: string;
    readonly probe?: AcpRegistryConfigurationProbeResult;
    readonly probeError?: AcpRegistryOperationError;
  },
): ServerProvider {
  const iconUrl =
    input.settings.source === "local"
      ? null
      : (resolveOfficialAcpRegistryIconUrl(input.probe?.probe.icon) ??
        officialAcpRegistryIconUrlForAgentId(input.settings.agentId));
  return {
    instanceId: input.instanceId,
    driver: input.settings.preset === "workbuddy" ? workbuddyKind : registryKind,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    continuation: { groupKey: input.continuationKey },
    // The registry driver rejects every application text-generation operation,
    // so selectors must not offer these instances for commit, PR, branch, or
    // title generation.
    supportsTextGeneration: false,
    supportedRuntimeModes: ["approval-required", "full-access"],
    enabled: input.settings.enabled,
    installed: input.installed,
    installationSource: input.settings.source === "local"
      ? { kind: "external" }
      : { kind: "managed", id: registryKind },
    version: input.version,
    status: input.settings.enabled ? input.status : "disabled",
    ...(input.probe?.account ? { usageLimits: input.probe.account.limits } : {}),
    auth: { ...input.auth, canLogout: input.auth.canLogout ?? false },
    discovery: {
      status: input.probe ? "ready" : input.probeError ? "failed" : "unknown",
      checkedAt: input.checkedAt,
      ...(input.probe ? { supportsModelSelection: input.probe.probe.supportsModelSelection } : {}),
    },
    checkedAt: input.checkedAt,
    setup: {
      canInstall: false,
      ...(input.documentationUrl ? { documentationUrl: input.documentationUrl } : {}),
      canAuthenticate:
        input.installed &&
        (input.probe
          ? input.probe.probe.authMethods.length > 0
          : input.settings.source === "local"
            ? (input.probeError?.authMethods?.length ?? 0) > 0
            : input.settings.agentId.length > 0),
    },
    ...(input.message ? { message: input.message } : {}),
    models: modelsFromDiscovery(input.probe?.probe, input.settings.customModels, input.settings.preset),
    ...(input.probe === undefined
      ? {}
      : {
          nativeSessions: {
            canList: input.probe.probe.sessionManagement.canList,
            canLoad: input.probe.probe.sessionManagement.canLoad,
            canResume: input.probe.probe.sessionManagement.canResume,
            canDelete: input.probe.probe.sessionManagement.canDelete,
          },
          configurableProviders: input.probe.probe.sessionManagement.canConfigureProviders,
        }),
    slashCommands: input.probe?.slashCommands ?? [],
    skills: input.probe?.skills ?? [],
  };
}

export function applyAcpRegistryAvailableCommands(
  provider: ServerProvider,
  commands: Option.Option<AcpRegistryAvailableCommands>,
): ServerProvider {
  return Option.match(commands, {
    onNone: () => provider,
    onSome: ({ slashCommands, skills }) => ({ ...provider, slashCommands, skills }),
  });
}

export function applyAcpRegistryLiveConfiguration(
  provider: ServerProvider,
  configuration: AcpRegistryLiveConfiguration,
  customModels: ReadonlyArray<string>,
): ServerProvider {
  const { message: _staleProbeMessage, ...snapshot } = provider;
  return {
    ...snapshot,
    status: provider.enabled ? "ready" : provider.status,
    auth: provider.auth.status === "unauthenticated" ? { status: "unknown" } : provider.auth,
    discovery: {
      status: "ready",
      checkedAt: provider.checkedAt,
      supportsModelSelection: configuration.supportsModelSelection,
    },
    models: modelsFromDiscovery(
      {
        ...configuration,
        inputModalities:
          configuration.inputModalities ??
          provider.models.find((model) => model.capabilities?.inputModalities !== undefined)
            ?.capabilities?.inputModalities,
      },
      customModels,
      provider.driver === workbuddyKind ? "workbuddy" : undefined,
    ),
  };
}

function applyAcpRegistryUrlAuthAction(
  provider: ServerProvider,
  action: Option.Option<NonNullable<ServerProvider["auth"]["action"]>>,
): ServerProvider {
  const { action: _previousAction, ...auth } = provider.auth;
  return {
    ...provider,
    auth: Option.match(action, {
      onNone: () => auth,
      onSome: (nextAction) => ({ ...auth, action: nextAction }),
    }),
  };
}

const buildInitialAcpRegistrySnapshot = Effect.fn("AcpRegistryDriver.buildInitialSnapshot")(
  function* (input: SnapshotIdentity & { readonly settings: AcpRegistrySettings }) {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    return baseSnapshot({
      ...input,
      checkedAt,
      installed: false,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: input.settings.enabled
        ? "Checking ACP Registry agent readiness..."
        : "ACP Registry is disabled in Nodex settings.",
    });
  },
);

export function buildCheckedAcpRegistrySnapshot(
  input: SnapshotIdentity & {
    readonly settings: AcpRegistrySettings;
    readonly checkedAt: string;
    readonly inspection:
      | AcpRegistrySupport.AcpRegistryInspection
      | { readonly status: "failed"; readonly message: string };
    readonly probe?: AcpRegistryConfigurationProbeResult;
    readonly probeError?: AcpRegistryOperationError;
  },
): ServerProvider {
  const readiness = acpRegistrySnapshotReadiness(input.inspection);
  const probeFailed = input.probeError !== undefined;
  const advertisedAuthMethod =
    input.probeError?.reason === "authentication_failed"
      ? (input.probeError.authMethods?.find(
          (method) => method.id === input.settings.authMethodId,
        ) ?? input.probeError.authMethods?.[0])
      : undefined;
  const authenticationMessage = advertisedAuthMethod
    ? advertisedAuthMethod.type === "terminal" && advertisedAuthMethod.command
      ? `Sign in in provider settings using "${advertisedAuthMethod.name}". The login terminal runs on this environment.`
      : advertisedAuthMethod.type === "env_var" &&
          (advertisedAuthMethod.envVarNames?.length ?? 0) > 0
        ? `Set ${advertisedAuthMethod.envVarNames!.join(", ")} under this instance's environment variables in provider settings. Nodex will detect it on the next provider refresh.`
        : `Sign in in provider settings using "${advertisedAuthMethod.name}".`
    : undefined;
  return baseSnapshot({
    ...input,
    ...(input.inspection.status === "ready" && input.inspection.documentationUrl
      ? { documentationUrl: input.inspection.documentationUrl }
      : {}),
    installed: readiness.installed,
    version: readiness.version,
    // A failed discovery probe on a ready installation is a warning, not an
    // outage: the agent binary is present and a real turn may still work
    // (for example after the user completes authentication).
    status: probeFailed ? "warning" : readiness.status,
    auth: input.probe
      ? {
          // Discovery sessions and an empty auth-method list do not prove sign-in.
          status: input.probe.account?.limits.credentialFingerprint ? "authenticated" : "unknown",
          ...(input.probe.account?.name ? { label: input.probe.account.name } : {}),
          canLogout: input.probe.probe.sessionManagement.canLogout,
        }
      : input.probeError?.reason === "authentication_failed"
        ? {
            status: "unauthenticated",
            ...(advertisedAuthMethod
              ? { type: advertisedAuthMethod.type, label: advertisedAuthMethod.name }
              : {}),
            ...(input.probeError.authAction === undefined
              ? {}
              : { action: input.probeError.authAction }),
          }
        : { status: "unknown" },
    ...(input.probeError
      ? { message: authenticationMessage ?? input.probeError.message }
      : readiness.message
        ? { message: readiness.message }
        : {}),
  });
}

export const checkAcpRegistryProviderStatus = Effect.fn("AcpRegistryDriver.checkProviderStatus")(
  function* <Requirements>(
    input: SnapshotIdentity & {
      readonly settings: AcpRegistrySettings;
      readonly cwd: string;
      readonly environment: NodeJS.ProcessEnv;
    },
    probeConfiguration: AcpRegistryConfigurationProbe<Requirements>,
  ): Effect.fn.Return<ServerProvider, never, AcpRegistrySupport.AcpRegistryCatalog | Requirements> {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    if (!input.settings.enabled) {
      return yield* buildInitialAcpRegistrySnapshot(input);
    }
    const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
    const inspected = yield* Effect.result(catalog.inspect(input.settings, input.environment));
    if (Result.isFailure(inspected)) {
      return buildCheckedAcpRegistrySnapshot({
        ...input,
        checkedAt,
        inspection: {
          status: "failed",
          message: `Could not inspect ACP Registry agent: ${inspected.failure.message}`,
        },
      });
    }
    if (inspected.success.status !== "ready") {
      return buildCheckedAcpRegistrySnapshot({
        ...input,
        checkedAt,
        inspection: inspected.success,
      });
    }
    const probed = yield* Effect.result(
      probeConfiguration({
        instanceId: input.instanceId,
        settings: input.settings,
        cwd: input.cwd,
        environment: input.environment,
      }),
    );
    return Result.isFailure(probed)
      ? buildCheckedAcpRegistrySnapshot({
          ...input,
          checkedAt,
          inspection: inspected.success,
          probeError: probed.failure,
        })
      : buildCheckedAcpRegistrySnapshot({
          ...input,
          checkedAt,
          inspection: inspected.success,
          probe: probed.success,
        });
  },
);

/** Publishes local executable readiness without starting an ACP process. */
export const checkAcpRegistryProviderReadiness = Effect.fn(
  "AcpRegistryDriver.checkProviderReadiness",
)(function* (
  input: SnapshotIdentity & {
    readonly settings: AcpRegistrySettings;
    readonly environment: NodeJS.ProcessEnv;
  },
): Effect.fn.Return<ServerProvider, never, AcpRegistrySupport.AcpRegistryCatalog> {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  if (!input.settings.enabled) {
    return yield* buildInitialAcpRegistrySnapshot(input);
  }
  const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
  const inspected = yield* Effect.result(catalog.inspect(input.settings, input.environment));
  const snapshot = buildCheckedAcpRegistrySnapshot({
    ...input,
    checkedAt,
    inspection: Result.isFailure(inspected)
      ? {
          status: "failed",
          message: `Could not inspect ACP Registry agent: ${inspected.failure.message}`,
        }
      : inspected.success,
  });
  return inspected._tag === "Success" &&
    inspected.success.status === "ready" &&
    input.settings.discovery !== "explicit"
    ? {
        ...snapshot,
        message: "Checking ACP authentication, models, and commands in the background...",
      }
    : snapshot;
});

export type AcpRegistryDriverEnv = AcpRegistryAdapterV2DriverEnv | ProviderHost.ProviderHost;

/** Canonical provider-instance wrapper for ACP Registry orchestration adapters. */
const managedAcpDriver = (
  driverKind: ProviderDriverKind,
): ProviderDriver<AcpRegistrySettings, AcpRegistryDriverEnv> => ({
  driverKind,
  metadata: {
    displayName: driverKind === workbuddyKind ? "WorkBuddy" : "ACP Registry",
    supportsMultipleInstances: driverKind !== workbuddyKind,
    hasDefaultInstance: false,
  },
  configSchema: AcpRegistrySettings,
  defaultConfig: () => decodeSettings({}),
  create: ({ instanceId, displayName, accentColor, environment, enabled, config }) =>
    Effect.gen(function* () {
      const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
      const runtimeCoordinator = yield* Effect.serviceOption(
        AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator,
      );
      if (Option.isSome(runtimeCoordinator)) {
        yield* runtimeCoordinator.value.clearAvailableCommands(instanceId);
        yield* runtimeCoordinator.value.clearLiveConfiguration(instanceId);
        yield* Effect.addFinalizer(() =>
          runtimeCoordinator.value
            .clearAvailableCommands(instanceId)
            .pipe(Effect.andThen(runtimeCoordinator.value.clearLiveConfiguration(instanceId))),
        );
      }
      const crypto = yield* Crypto.Crypto;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const hostEnvironment = yield* HostProcess.Environment;
      const host = yield* ProviderHost.ProviderHost;
      // Both drivers continue native CodeBuddy sessions in their original instance namespace.
      const continuationIdentity = defaultProviderContinuationIdentity({
        driverKind: registryKind,
        instanceId,
      });
      const identity = {
        instanceId,
        displayName,
        accentColor,
        continuationKey: continuationIdentity.continuationKey,
      };
      const { preset: _legacyPreset, ...launchConfig } = config;
      const isWorkbuddy = driverKind === workbuddyKind;
      const effectiveConfig: AcpRegistrySettings = {
        ...launchConfig,
        ...(isWorkbuddy ? { preset: "workbuddy" } : {}),
        enabled,
      };
      const catalogTtl = isWorkbuddy ? WORKBUDDY_CATALOG_TTL_MS : PROBE_SUCCESS_TTL_MS;
      const processEnvironment = yield* mergeProviderInstanceEnvironment(environment, {
        host: config.inheritEnvironment === false ? {} : hostEnvironment,
      });
      const orchestrationAdapter = yield* AcpRegistryAdapterV2Driver.create({
        instanceId,
        displayName,
        accentColor,
        environment,
        enabled,
        config: effectiveConfig,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: driverKind,
              instanceId,
              detail: "Failed to build ACP Registry orchestration adapter.",
              cause,
            }),
        ),
      );
      const readinessInput = {
        ...identity,
        settings: effectiveConfig,
        environment: processEnvironment,
      };
      const initialInspection = yield* catalog
        .inspect(effectiveConfig, processEnvironment)
        .pipe(Effect.orElseSucceed(() => undefined));
      const connectionState = yield* AcpRegistryConnectionState.makeAcpRegistryConnectionState({
        cacheDir: host.paths.providerStatusCacheDir,
        instanceId,
        settings: effectiveConfig,
        environment,
        processEnvironment,
        cwd: host.paths.cwd,
        version: initialInspection?.status === "ready" ? initialInspection.version : null,
      });
      const restoreDiscovery = (base: ServerProvider) =>
        Effect.gen(function* () {
          const saved = yield* connectionState.getDiscovery;
          if (
            !saved?.discovery ||
            !base.enabled ||
            !base.installed ||
            base.version !== saved.version
          )
            return base;
          const { message: _message, ...withoutMessage } = base;
          return {
            ...withoutMessage,
            discovery: saved.discovery,
            auth: saved.auth,
            ...(saved.usageLimits ? { usageLimits: saved.usageLimits } : {}),
            status: saved.discovery?.status === "failed" ? ("warning" as const) : base.status,
            models: providerModelsFromSettings(
              saved.models.filter((model) => !model.isCustom),
              !isWorkbuddy && saved.discovery?.supportsModelSelection === true
                ? effectiveConfig.customModels
                : [],
              saved.models[0]?.capabilities ?? createModelCapabilities({ optionDescriptors: [] }),
            ),
            slashCommands: saved.slashCommands,
            skills: saved.skills,
            ...(saved.nativeSessions ? { nativeSessions: saved.nativeSessions } : {}),
            ...(saved.configurableProviders === undefined
              ? {}
              : { configurableProviders: saved.configurableProviders }),
            ...(saved.setup ? { setup: saved.setup } : {}),
            ...(saved.message ? { message: saved.message } : {}),
          } satisfies ServerProvider;
        });
      const withLiveRuntimeState = (input: ServerProvider) =>
        Effect.gen(function* () {
          const provider =
            input.enabled &&
            input.installed &&
            input.auth.status === "unknown" &&
            (yield* connectionState.get)
              ? { ...input, auth: { ...input.auth, status: "authenticated" as const } }
              : input;
          return yield* Option.isNone(runtimeCoordinator)
            ? Effect.succeed(connectionState.redactSnapshot(provider))
            : Effect.all({
                commands: runtimeCoordinator.value.getAvailableCommands(instanceId),
                configuration: runtimeCoordinator.value.getLiveConfiguration(instanceId),
                authAction: runtimeCoordinator.value.getUrlAuthAction(instanceId),
              }).pipe(
                Effect.map(({ commands, configuration, authAction }) => {
                  const withCommands = applyAcpRegistryAvailableCommands(provider, commands);
                  const withConfiguration = Option.match(configuration, {
                    onNone: () => withCommands,
                    onSome: (liveConfiguration) =>
                      // WorkBuddy rates come from the latest disposable probe, which is also
                      // persisted by the live watcher instead of overlaying subsequent probes.
                      isWorkbuddy
                        ? withCommands
                        : applyAcpRegistryLiveConfiguration(
                            withCommands,
                            liveConfiguration,
                            effectiveConfig.customModels,
                          ),
                  });
                  return applyAcpRegistryUrlAuthAction(
                    connectionState.redactSnapshot(withConfiguration),
                    authAction,
                  );
                }),
              );
        });
      const checkLocalProvider = checkAcpRegistryProviderReadiness(readinessInput).pipe(
        Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
        Effect.flatMap(restoreDiscovery),
      );
      const enrichProvider = checkAcpRegistryProviderStatus(
        {
          ...readinessInput,
          cwd: host.paths.cwd,
        },
        probeAcpRegistryConfiguration,
      ).pipe(
        Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(Crypto.Crypto, crypto),
      );
      const enrichmentCache = yield* Ref.make<{
        readonly generation: number;
        readonly entry: {
          readonly provider: ServerProvider;
          readonly expiresAt: number;
        } | null;
      }>({ generation: 0, entry: null });
      const liveSnapshotSemaphore = yield* Semaphore.make(1);
      const invalidateEnrichmentCache = Ref.update(enrichmentCache, (current) => ({
        generation: current.generation + 1,
        entry: null,
      }));
      const enrichProviderCached = (baseSnapshot: ServerProvider) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const cacheState = yield* Ref.get(enrichmentCache);
          const cached = cacheState.entry;
          if (
            cached !== null &&
            cached.expiresAt > now &&
            cached.provider.version === baseSnapshot.version
          ) {
            return {
              provider: { ...cached.provider, checkedAt: baseSnapshot.checkedAt },
              generation: cacheState.generation,
            };
          }
          const latest = yield* enrichProvider;
          const prior = baseSnapshot.usageLimits;
          const limits = latest.usageLimits;
          const enriched =
            limits?.unavailable &&
            prior?.creditBalance &&
            prior.credentialFingerprint &&
            prior.credentialFingerprint === limits.credentialFingerprint
              ? { ...latest, usageLimits: { ...prior, unavailable: limits.unavailable } }
              : latest;
          yield* connectionState.setDiscovery(enriched);
          if (enriched.status === "ready") {
            yield* Ref.update(enrichmentCache, (current) =>
              current.generation === cacheState.generation
                ? {
                    ...current,
                    entry: {
                      provider: enriched,
                      expiresAt: now + catalogTtl,
                    },
                  }
                : current,
            );
          }
          return { provider: enriched, generation: cacheState.generation };
        });
      const checkProvider = checkLocalProvider.pipe(
        Effect.flatMap((base) =>
          isWorkbuddy &&
          base.enabled &&
          base.installed &&
          base.auth.status !== "unauthenticated" &&
          (base.discovery?.status === "ready" || base.discovery?.status === "failed")
            ? liveSnapshotSemaphore
                .withPermit(enrichProviderCached(base))
                .pipe(Effect.map(({ provider }) => provider))
            : Effect.succeed(base),
        ),
        Effect.flatMap(withLiveRuntimeState),
      );
      const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
      const snapshot = yield* makeManagedServerProvider<
        ProviderSnapshotSettings<AcpRegistrySettings>
      >({
        resolveMaintenance: () => Effect.succeed(MAINTENANCE),
        getSettings: snapshotSettings.getSettings,
        streamSettings: snapshotSettings.streamSettings,
        haveSettingsChanged: haveProviderSnapshotSettingsChanged,
        initialSnapshot: () => checkLocalProvider.pipe(Effect.flatMap(withLiveRuntimeState)),
        initialSnapshotIsChecked: true,
        checkProvider,
        enrichSnapshot: ({ snapshot, getSnapshot, publishSnapshot }) => {
          if (!snapshot.installed) return Effect.void;
          const publishEnrichment =
            effectiveConfig.discovery === "explicit" || isWorkbuddy
              ? Effect.void
              : (Option.isSome(runtimeCoordinator)
                  ? runtimeCoordinator.value.runBackgroundProbe(
                      effectiveConfig.source === "local"
                        ? `local:${instanceId}`
                        : effectiveConfig.agentId,
                      enrichProviderCached(snapshot),
                    )
                  : enrichProviderCached(snapshot).pipe(Effect.map(Option.some))
                ).pipe(
                  Effect.flatMap(
                    Option.match({
                      onNone: () => Effect.void,
                      onSome: ({ provider, generation }) =>
                        liveSnapshotSemaphore.withPermit(
                          Ref.get(enrichmentCache).pipe(
                            Effect.flatMap((current) =>
                              current.generation === generation
                                ? withLiveRuntimeState(provider).pipe(
                                    Effect.flatMap(publishSnapshot),
                                  )
                                : Effect.void,
                            ),
                          ),
                        ),
                    }),
                  ),
                );
          if (Option.isNone(runtimeCoordinator)) return publishEnrichment;

          // A connect can finish before the visible snapshot refreshes. Apply model/command
          // events to the checked account so they cannot erase the balance or sign-in identity.
          const discoveryBase = isWorkbuddy
            ? connectionState.getDiscovery.pipe(
                Effect.flatMap((saved) => saved ? Effect.succeed(saved) : getSnapshot),
              )
            : getSnapshot;
          const publishLiveCommands = runtimeCoordinator.value.watchAvailableCommands(
            instanceId,
            ({ slashCommands, skills }) =>
              liveSnapshotSemaphore.withPermit(
                discoveryBase.pipe(
                  Effect.flatMap((current) => {
                    const next = {
                      ...current,
                      slashCommands,
                      skills,
                    };
                    return (
                      current.discovery?.status === "ready"
                        ? connectionState.setDiscovery(next)
                        : Effect.void
                    ).pipe(Effect.andThen(publishSnapshot(connectionState.redactSnapshot(next))));
                  }),
                ),
              ),
          );
          const publishLiveConfiguration = runtimeCoordinator.value.watchLiveConfiguration(
            instanceId,
            (configuration) =>
              liveSnapshotSemaphore.withPermit(
                discoveryBase.pipe(
                  Effect.flatMap((current) =>
                    Effect.gen(function* () {
                      const next = applyAcpRegistryLiveConfiguration(
                        { ...current, checkedAt: DateTime.formatIso(yield* DateTime.now) },
                        configuration,
                        effectiveConfig.customModels,
                      );
                      yield* connectionState.setDiscovery(next);
                      if (isWorkbuddy) {
                        // A rates-only read must not renew the account balance's lifetime.
                        yield* Ref.update(enrichmentCache, (current) => ({
                          ...current,
                          entry: current.entry ? { ...current.entry, provider: next } : null,
                        }));
                      }
                      const safe = yield* connectionState.getDiscovery;
                      yield* publishSnapshot(safe ?? next);
                    }),
                  ),
                ),
              ),
          );
          const publishUrlAuthAction = runtimeCoordinator.value.watchUrlAuthAction(
            instanceId,
            (action) =>
              liveSnapshotSemaphore.withPermit(
                getSnapshot.pipe(
                  Effect.flatMap((current) =>
                    publishSnapshot(
                      applyAcpRegistryUrlAuthAction(current, Option.fromNullishOr(action)),
                    ),
                  ),
                ),
              ),
          );
          return Effect.all(
            [
              publishEnrichment,
              publishLiveCommands,
              publishLiveConfiguration,
              publishUrlAuthAction,
            ],
            {
              concurrency: "unbounded",
              discard: true,
            },
          );
        },
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: driverKind,
              instanceId,
              detail: "Failed to build the ACP Registry provider snapshot.",
              cause,
            }),
        ),
      );

      // The management probes read the coordinator via serviceOption, so it is
      // provided only when this driver instance actually has one.
      const provideAcpManagementServices = <A, E>(
        effect: Effect.Effect<
          A,
          E,
          | AcpRegistrySupport.AcpRegistryCatalog
          | ChildProcessSpawner.ChildProcessSpawner
          | Crypto.Crypto
        >,
      ): Effect.Effect<A, E> => {
        const provided = effect.pipe(
          Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(Crypto.Crypto, crypto),
        );
        return Option.isSome(runtimeCoordinator)
          ? provided.pipe(
              Effect.provideService(
                AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator,
                runtimeCoordinator.value,
              ),
            )
          : provided;
      };

      const clearLiveState = Option.isSome(runtimeCoordinator)
        ? runtimeCoordinator.value
            .clearLiveConfiguration(instanceId)
            .pipe(Effect.andThen(runtimeCoordinator.value.clearAvailableCommands(instanceId)))
        : Effect.void;
      const controller = yield* AcpRegistryAuth.makeAcpRegistryAuth({
        instanceId,
        settings: effectiveConfig,
        cwd: host.paths.cwd,
        environment: processEnvironment,
        knownMethods: connectionState.getMethods,
        secretValues: (environment ?? [])
          .filter((entry) => entry.sensitive)
          .map((entry) => entry.value),
        onChanged: (authenticated) =>
          connectionState
            .set(authenticated)
            .pipe(
              Effect.andThen(authenticated ? Effect.void : clearLiveState),
              Effect.andThen(liveSnapshotSemaphore.withPermit(invalidateEnrichmentCache)),
              Effect.andThen(snapshot.refresh),
              Effect.asVoid,
            ),
      }).pipe(
        Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(Crypto.Crypto, crypto),
      );
      const auth = {
        ...controller,
        invalidate: (controller.invalidate ?? Effect.void).pipe(
          Effect.andThen(connectionState.set(false)),
          Effect.andThen(clearLiveState),
          Effect.andThen(liveSnapshotSemaphore.withPermit(invalidateEnrichmentCache)),
          Effect.andThen(snapshot.refresh),
          Effect.asVoid,
        ),
      };

      return {
        instanceId,
        driverKind,
        continuationIdentity,
        displayName,
        accentColor,
        enabled,
        auth,
        snapshot: {
          ...snapshot,
          refresh: snapshot.refresh.pipe(
            Effect.tap(() =>
              effectiveConfig.discovery === "explicit"
                ? Effect.void
                : (controller.refreshMethods ?? Effect.void),
            ),
          ),
        },
        orchestrationAdapter,
        ...(isWorkbuddy
          ? { invalidateCaches: liveSnapshotSemaphore.withPermit(invalidateEnrichmentCache) }
          : {}),
        textGeneration: makeUnsupportedTextGeneration(),
        acpSessionManagement: {
          connect: (cwd) =>
            provideAcpManagementServices(
              probeAcpRegistryConfiguration({
                instanceId,
                settings: effectiveConfig,
                cwd,
                environment: processEnvironment,
              }),
            ).pipe(
              Effect.tap((result) =>
                liveSnapshotSemaphore.withPermit(
                  Effect.gen(function* () {
                    const checkedAt = DateTime.formatIso(yield* DateTime.now);
                    const inspection = yield* catalog
                      .inspect(effectiveConfig, processEnvironment)
                      .pipe(Effect.mapError(AcpRegistrySupport.toAcpRegistryOperationError));
                    const provider = buildCheckedAcpRegistrySnapshot({
                      ...readinessInput,
                      checkedAt,
                      inspection,
                      probe: result,
                    });
                    yield* connectionState.setDiscovery(provider, result.probe.authMethods);
                    yield* controller.refreshMethods ?? Effect.void;
                    if (Option.isSome(runtimeCoordinator)) {
                      yield* runtimeCoordinator.value.publishLiveConfiguration(
                        instanceId,
                        result.probe,
                      );
                      yield* runtimeCoordinator.value.publishAvailableCommands(instanceId, result);
                    }
                    yield* Ref.update(enrichmentCache, (current) => ({
                      ...current,
                      entry: {
                        provider,
                        expiresAt: isWorkbuddy
                          ? Date.parse(checkedAt) + catalogTtl
                          : Number.MAX_SAFE_INTEGER,
                      },
                    }));
                  }),
                ).pipe(Effect.andThen(snapshot.refresh)),
              ),
              Effect.tapError((error) =>
                liveSnapshotSemaphore.withPermit(
                  Effect.gen(function* () {
                    yield* clearLiveState;
                    yield* invalidateEnrichmentCache;
                    const inspection = yield* catalog
                      .inspect(effectiveConfig, processEnvironment)
                      .pipe(
                        Effect.orElseSucceed(() => ({
                          status: "failed" as const,
                          message: "Could not inspect this Agent.",
                        })),
                      );
                    const failed = buildCheckedAcpRegistrySnapshot({
                      ...readinessInput,
                      checkedAt: DateTime.formatIso(yield* DateTime.now),
                      inspection,
                      probeError: new AcpRegistryOperationError({
                        ...error,
                        message:
                          error.reason === "authentication_failed"
                            ? "Sign in to this Agent, then check the connection again."
                            : "The Agent could not connect. Check its configuration and retry.",
                      }),
                    });
                    yield* connectionState.setDiscovery(failed, error.authMethods);
                    yield* controller.refreshMethods ?? Effect.void;
                  }),
                ).pipe(Effect.andThen(snapshot.refresh)),
              ),
              Effect.map((result) => connectionState.redactProbe(result.probe)),
            ),
          listSessions: ({ cwd, cursor }) =>
            provideAcpManagementServices(
              listAcpRegistrySessions({
                instanceId,
                settings: effectiveConfig,
                cwd,
                environment: processEnvironment,
                ...(cursor === undefined ? {} : { cursor }),
              }),
            ),
          deleteSession: ({ cwd, sessionId }) =>
            provideAcpManagementServices(
              deleteAcpRegistrySession({
                instanceId,
                settings: effectiveConfig,
                cwd,
                environment: processEnvironment,
                sessionId,
              }),
            ),
          listProviders: (cwd) =>
            provideAcpManagementServices(
              listAcpRegistryProviders({
                instanceId,
                settings: effectiveConfig,
                cwd,
                environment: processEnvironment,
              }),
            ),
          setProvider: ({ cwd, providerId, apiType, baseUrl, headers }) =>
            provideAcpManagementServices(
              setAcpRegistryProvider({
                instanceId,
                settings: effectiveConfig,
                cwd,
                environment: processEnvironment,
                providerId,
                apiType,
                baseUrl,
                ...(headers === undefined ? {} : { headers }),
              }),
            ).pipe(Effect.tap(() => liveSnapshotSemaphore.withPermit(invalidateEnrichmentCache))),
          disableProvider: ({ cwd, providerId }) =>
            provideAcpManagementServices(
              disableAcpRegistryProvider({
                instanceId,
                settings: effectiveConfig,
                cwd,
                environment: processEnvironment,
                providerId,
              }),
            ).pipe(Effect.tap(() => liveSnapshotSemaphore.withPermit(invalidateEnrichmentCache))),
          logout: (cwd) => {
            const logout = logoutAcpRegistry({
              instanceId,
              settings: effectiveConfig,
              cwd,
              environment: processEnvironment,
            }).pipe(
              Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
              Effect.provideService(Crypto.Crypto, crypto),
              Effect.tap(() => connectionState.set(false)),
              Effect.tap(() =>
                liveSnapshotSemaphore.withPermit(
                  invalidateEnrichmentCache.pipe(
                    Effect.andThen(
                      Option.isSome(runtimeCoordinator)
                        ? Effect.all(
                            [
                              runtimeCoordinator.value.clearAvailableCommands(instanceId),
                              runtimeCoordinator.value.clearLiveConfiguration(instanceId),
                            ],
                            { concurrency: "unbounded", discard: true },
                          )
                        : Effect.void,
                    ),
                  ),
                ),
              ),
            );
            return Option.isSome(runtimeCoordinator)
              ? logout.pipe(
                  Effect.provideService(
                    AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator,
                    runtimeCoordinator.value,
                  ),
                )
              : logout;
          },
        },
      } satisfies ProviderInstance;
    }),
});

export const AcpRegistryDriver = managedAcpDriver(registryKind);
export const WorkBuddyDriver = managedAcpDriver(workbuddyKind);
