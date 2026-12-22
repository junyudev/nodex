import { discoverClaudeSkills } from "./ClaudeSkills.ts";
/**
 * ClaudeDriver — `ProviderDriver` for the Claude Agent SDK runtime.
 *
 * Mirrors `CodexDriver`: a plain value whose `create()` returns one
 * `ProviderInstance` bundling `snapshot` / `adapter` / `textGeneration`
 * closures captured over the per-instance `ClaudeSettings`.
 *
 * Unlike Codex, the Claude snapshot probe may invoke a secondary probe
 * (`probeClaudeCapabilities`) to read Anthropic account + slash-command
 * metadata. That probe is per-instance and keyed by binary + resolved HOME so
 * two concurrent Claude instances don't cross-contaminate account metadata.
 *
 * @module provider/Drivers/ClaudeDriver
 */
import { ClaudeSettings, ProviderDriverKind } from "@nodex/runtime-contracts";
import * as Cache from "effect/Cache";
import * as Duration from "effect/Duration";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { HttpClient } from "effect/http";
import { ChildProcessSpawner } from "effect/process";

import { makeClaudeTextGeneration } from "../../textGeneration/ClaudeTextGeneration.ts";
import * as ProviderLatestVersions from "@nodex/provider-core/server/ProviderLatestVersions";
import * as ProviderHost from "@nodex/provider-core/server/ProviderHost";
import * as ServerConfig from "../../config.ts";
import { expandHomePath } from "@nodex/provider-core/server/pathExpansion";
import * as ProviderEventLoggers from "@nodex/provider-core/server/ProviderEventLoggers";
import {
  createClaudeAdapterV2,
  type ClaudeAdapterV2DriverEnv,
} from "../../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { ProviderDriverError } from "../Errors.ts";
import { claudeUsageReader } from "./claudeUsage.ts";
import { makeClaudeScopedLimitNames } from "../claudeUsageLimits.ts";
import { claudeAccountConfigPath, readClaudeAccountState } from "../claudeAccountConfig.ts";
import { claudeUsageTakenAt } from "../claudeUsageLimits.ts";
import {
  checkClaudeProviderStatus,
  makePendingClaudeProvider,
  probeClaudeCapabilities,
  probeClaudeWorkspaceSnapshot,
  signOutClaudeCli,
} from "../ClaudeProvider.ts";
import { makeManagedServerProvider } from "@nodex/provider-core/server/managedProvider";
import * as ModelCatalog from "@nodex/provider-core/server/ModelCatalog";
import {
  applyClaudeModelLineup,
  resolveClaudeModelCatalog,
  type ClaudeModelLineupEntry,
} from "../ClaudeModelCatalog.ts";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@nodex/provider-core/server/driver";
import { withInstanceIdentity } from "@nodex/provider-core/server/instanceIdentity";
import { mergeProviderInstanceEnvironment } from "@nodex/provider-core/server/instanceEnvironment";
import {
  enrichProviderSnapshotWithVersionAdvisory,
  makeCachedProviderMaintenanceResolution,
  makeManualOnlyProviderMaintenanceCapabilities,
  makePackageManagedProviderMaintenanceResolver,
  normalizeCommandPath,
  resolveProviderMaintenanceCapabilitiesEffect,
} from "@nodex/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@nodex/provider-core/server/snapshotSettings";
import {
  makeClaudeCapabilitiesCacheKey,
  makeClaudeContinuationGroupKey,
  makeClaudeEnvironment,
  resolveClaudeHomePath,
} from "./ClaudeHome.ts";
import * as HostProcess from "@nodex/runtime-shared/HostProcess";
const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);

const DRIVER_KIND = ProviderDriverKind.make("claudeAgent");
const CAPABILITIES_PROBE_TTL = Duration.minutes(5);

function isClaudeNativeCommandPath(commandPath: string): boolean {
  const normalized = normalizeCommandPath(commandPath);
  return (
    normalized.endsWith("/.local/bin/claude") ||
    normalized.endsWith("/.local/bin/claude.exe") ||
    normalized.includes("/.local/share/claude/")
  );
}

const NATIVE_UPDATE_ARGS = ["update"];

const decodeUpdateChannel = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ autoUpdatesChannel: Schema.optional(Schema.String) })),
);

/**
 * How this instance's Claude Code is updated. `claude update` follows the release channel in the
 * person's own settings, so a stable-channel install is compared with the stable release and never
 * told about one its updater would not install.
 */
const resolveClaudeMaintenance = Effect.fn("resolveClaudeMaintenance")(function* (input: {
  readonly config: ClaudeSettings;
  readonly configDir: string;
  readonly environment: NodeJS.ProcessEnv;
}) {
  // Nodex pins and updates its own Claude Code; the person's installation is not this instance's.
  if (input.config.isolated)
    return makeManualOnlyProviderMaintenanceCapabilities({
      provider: DRIVER_KIND,
      packageName: null,
    });
  const capabilities = yield* resolveProviderMaintenanceCapabilitiesEffect(
    makePackageManagedProviderMaintenanceResolver({
      provider: DRIVER_KIND,
      npmPackageName: "@anthropic-ai/claude-code",
      nativeUpdate: {
        args: NATIVE_UPDATE_ARGS,
        isCommandPath: isClaudeNativeCommandPath,
        env: input.environment,
      },
    }),
    { binaryPath: input.config.binaryPath, env: input.environment },
  );
  if (capabilities.update?.args !== NATIVE_UPDATE_ARGS) return capabilities;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const channel = yield* fileSystem
    .readFileString(path.join(input.configDir, "settings.json"))
    .pipe(
      Effect.flatMap(decodeUpdateChannel),
      Effect.map(({ autoUpdatesChannel }) => autoUpdatesChannel),
      Effect.orElseSucceed(() => undefined),
    );
  return channel === "stable" ? { ...capabilities, distTag: "stable" } : capabilities;
});

export type ClaudeDriverEnv =
  | ClaudeAdapterV2DriverEnv
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | Crypto.Crypto
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | ProviderLatestVersions.ProviderLatestVersions
  | ModelCatalog.ModelCatalog
  | Path.Path
  | ProviderEventLoggers.ProviderEventLoggers
  | ServerConfig.ServerConfig;

export const ClaudeDriver: ProviderDriver<ClaudeSettings, ClaudeDriverEnv, Path.Path> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "Claude",
    supportsMultipleInstances: true,
  },
  configSchema: ClaudeSettings,
  defaultConfig: (): ClaudeSettings => decodeClaudeSettings({}),
  usage: claudeUsageReader,
  create: ({ instanceId, displayName, accentColor, environment, enabled, config }) =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { cwd } = yield* ServerConfig.ServerConfig;
      const httpClient = yield* HttpClient.HttpClient;
      const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
      const catalogService = yield* ModelCatalog.ModelCatalog;
      const processEnv = yield* mergeProviderInstanceEnvironment(environment, {
        isolated: config.isolated,
      });
      const fallbackContinuationIdentity = defaultProviderContinuationIdentity({
        driverKind: DRIVER_KIND,
        instanceId,
      });
      const effectiveConfig = {
        ...config,
        enabled,
        binaryPath: expandHomePath(config.binaryPath, yield* HostProcess.HomeDirectory),
      } satisfies ClaudeSettings;
      const configDir = yield* resolveClaudeHomePath(effectiveConfig, processEnv);
      const resolveMaintenance = yield* makeCachedProviderMaintenanceResolution(
        resolveClaudeMaintenance({
          config: effectiveConfig,
          configDir,
          environment: yield* makeClaudeEnvironment(effectiveConfig, processEnv),
        }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      );
      const continuationGroupKey = yield* makeClaudeContinuationGroupKey(
        effectiveConfig,
        processEnv,
      );
      const accountConfigPath = yield* claudeAccountConfigPath(
        effectiveConfig.homePath.trim() || processEnv.CLAUDE_CONFIG_DIR?.trim()
          ? configDir
          : undefined,
      );
      const stampIdentity = withInstanceIdentity({
        instanceId,
        driverKind: DRIVER_KIND,
        displayName,
        accentColor,
        continuationGroupKey,
      });

      // Model identity outlives the account/usage probe's freshness window.
      const lastModelLineup = yield* Ref.make<ReadonlyArray<ClaudeModelLineupEntry>>([]);

      // Per-instance capabilities cache: keyed on binary + resolved HOME so
      // account-specific probes never share auth metadata across instances.
      // What the CLI had stored is read before asking it, because it answers
      // from that reading without saying so and stores a new one only after.
      const capabilitiesProbeCache = yield* Cache.make({
        capacity: 1,
        timeToLive: CAPABILITIES_PROBE_TTL,
        lookup: () =>
          Effect.gen(function* () {
            const before = yield* readClaudeAccountState(accountConfigPath);
            const capabilities = yield* probeClaudeCapabilities(effectiveConfig, processEnv, cwd);
            if (capabilities?.modelLineup?.length) {
              yield* Ref.set(lastModelLineup, capabilities.modelLineup);
            }
            if (!capabilities) return capabilities;
            const usageReadAt =
              capabilities.usage && capabilities.usageReadAt
                ? new Date(
                    claudeUsageTakenAt({
                      answer: capabilities.usage.rate_limits,
                      stored: before.storedUsage,
                      answeredAtMs: Date.parse(capabilities.usageReadAt),
                    }),
                  ).toISOString()
                : undefined;
            return {
              ...capabilities,
              ...(usageReadAt ? { usageReadAt } : {}),
              ...(before.organizationId ? { workspaceId: before.organizationId } : {}),
            };
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
          ),
      });
      const capabilitiesCacheKey = yield* makeClaudeCapabilitiesCacheKey(
        effectiveConfig,
        cwd,
        processEnv,
      );

      // Reading the catalog never launches or waits for a capability probe.
      const modelCatalog = Effect.gen(function* () {
        const catalog = resolveClaudeModelCatalog(yield* catalogService.current(DRIVER_KIND));
        if (!enabled || config.isolated) return catalog;
        return applyClaudeModelLineup(catalog, yield* Ref.get(lastModelLineup));
      });

      const scopedLimitNames = yield* makeClaudeScopedLimitNames;
      const orchestrationAdapter = yield* createClaudeAdapterV2(
        {
          instanceId,
          displayName,
          accentColor,
          environment,
          enabled,
          config,
        },
        {
          modelCatalog,
          scopedLimitNames,
          onUsageLimits: (update) => snapshot.applyUsageLimits(update),
        },
      ).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER_KIND,
              instanceId,
              detail: "Failed to build Claude orchestration adapter.",
              cause,
            }),
        ),
      );
      const textGeneration = yield* makeClaudeTextGeneration(
        effectiveConfig,
        processEnv,
        modelCatalog,
      );

      // Start the TTL-gated refresh without delaying provider readiness. The
      // next check observes a remote manifest after the background fetch lands.
      const checkProvider = catalogService.refreshInBackground.pipe(
        Effect.andThen(
          checkClaudeProviderStatus(
            effectiveConfig,
            () => Cache.get(capabilitiesProbeCache, capabilitiesCacheKey),
            processEnv,
            cwd,
            modelCatalog,
            scopedLimitNames,
          ).pipe(Effect.map(stampIdentity)),
        ),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );

      const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
      const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<ClaudeSettings>>({
        resolveMaintenance,
        getSettings: snapshotSettings.getSettings,
        streamSettings: snapshotSettings.streamSettings,
        haveSettingsChanged: haveProviderSnapshotSettingsChanged,
        initialSnapshot: (settings) =>
          makePendingClaudeProvider(settings.provider, modelCatalog).pipe(
            Effect.map(stampIdentity),
          ),
        checkProvider,
        enrichSnapshot: ({ settings, snapshot, publishSnapshot }) =>
          resolveMaintenance().pipe(
            Effect.flatMap((maintenanceCapabilities) =>
              enrichProviderSnapshotWithVersionAdvisory(snapshot, maintenanceCapabilities, {
                enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
              }),
            ),
            Effect.provideService(HttpClient.HttpClient, httpClient),
            Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
            Effect.flatMap((enrichedSnapshot) => publishSnapshot(enrichedSnapshot)),
          ),
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER_KIND,
              instanceId,
              detail: `Failed to build Claude snapshot: ${cause.message ?? String(cause)}`,
              cause,
            }),
        ),
      );

      // Claude Code keeps its own sign-in, so signing out runs its CLI, then re-checks from
      // scratch. A profile that still reads as signed in (an API key or token in its
      // environment) reports why instead of pretending to be signed out.
      const signOut: NonNullable<ProviderInstance["signOut"]> = Effect.gen(function* () {
        const explanation = yield* signOutClaudeCli(effectiveConfig, processEnv).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.mapError(
            (cause) =>
              new ProviderDriverError({
                driver: DRIVER_KIND,
                instanceId,
                detail: "Claude Code could not be started to sign out.",
                cause,
              }),
          ),
        );
        yield* Cache.invalidateAll(capabilitiesProbeCache);
        const refreshed = yield* snapshot.refresh;
        if (refreshed.auth.status === "authenticated") {
          return yield* new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail:
              explanation ??
              "Claude Code is still signed in, possibly through an API key or token in this profile's environment.",
          });
        }
      });

      return {
        instanceId,
        driverKind: DRIVER_KIND,
        continuationIdentity: {
          ...fallbackContinuationIdentity,
          continuationKey: continuationGroupKey,
        },
        displayName,
        accentColor,
        enabled,
        snapshot,
        invalidateCaches: Cache.invalidateAll(capabilitiesProbeCache),
        skillsForCwd: (cwd: string) =>
          discoverClaudeSkills(effectiveConfig, cwd, processEnv).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
          ),
        snapshotForCwd: (cwd: string) =>
          snapshot.getSnapshot.pipe(
            Effect.flatMap((machineSnapshot) =>
              probeClaudeWorkspaceSnapshot(effectiveConfig, machineSnapshot, cwd, processEnv),
            ),
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
          ),
        orchestrationAdapter,
        textGeneration,
        signOut,
      } satisfies ProviderInstance;
    }),
};
