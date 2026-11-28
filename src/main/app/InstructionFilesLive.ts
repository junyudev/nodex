import path from "node:path";
import { resolveAntigravityInstanceDirectories } from "@nodex/agent-runtime/antigravity-instance-directories";
import * as Crypto from "effect/Crypto";
import * as Path from "effect/Path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { antigravityAgent } from "../../shared/agents/antigravity";
import { claudeAgent } from "../../shared/agents/claude";
import { CODEX_BINDING, codexAgent } from "../../shared/agents/codex";
import { openCodeAgent } from "../../shared/agents/opencode";
import { agentSettingsSections } from "../../shared/agents/registry";
import type { InstructionFilesContext } from "../../shared/instruction-files";
import { isProviderOn } from "../../shared/model-policy";
import { localProjectSourceRoots } from "../../shared/project-sources";
import { providerKeyRuntimeInstanceId } from "../../shared/provider-keys";
import { CodexLocalLaunch, CodexPlatform } from "../../host/ProviderPlatform";
import { antigravityHistoryHome } from "../agent-backend/antigravity/AntigravityHistoryHome";
import { openCodeInstructionHome } from "../agent-backend/opencode/OpenCodeInstructionFiles";
import { openCodeProfileDirectory } from "../agent-backend/opencode/OpenCodeProfileProvider";
import { providerKeyHome } from "../agent-runtime/provider-key-providers";
import { CodexGateway } from "../codex-runtime/CodexGateway";
import { HostShellEnvironment } from "../host-runtime/HostShellEnvironment";
import { InstructionFiles, makeInstructionFiles } from "../host-runtime/InstructionFiles";
import { ProjectRuntimeLifecycleRuntime } from "../host-runtime/ProjectRuntimeLifecycleRuntime";
import { managedNodexProviders } from "../nodex-account/managed-providers";
import { NodexAccount } from "../nodex-account/NodexAccount";
import { ClaudeSdk } from "../platform/node/ClaudeSdk";
import { mergeProcessEnvironments } from "../platform/node/child-process-environment";
import type { InstructionFilesScope } from "../platform/node/InstructionFileDiscovery";
import { InstructionFileError } from "../platform/node/InstructionFilesNode";
import { ProjectWorkspace } from "../project-application/ProjectWorkspace";
import { ApplicationSettings } from "../settings/ApplicationSettings";
import { MainConfig } from "./MainConfig";

type Provider = InstructionFilesScope["providers"][number];

export const live = Layer.effect(
  InstructionFiles,
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto;
    const pathService = yield* Path.Path;
    const settings = yield* ApplicationSettings;
    const workspace = yield* ProjectWorkspace;
    const codex = yield* CodexPlatform;
    const codexLaunch = yield* CodexLocalLaunch;
    const gateway = yield* CodexGateway;
    const claude = yield* ClaudeSdk;
    const account = yield* NodexAccount;
    const config = yield* MainConfig;
    const shell = yield* HostShellEnvironment;
    const lifecycle = yield* ProjectRuntimeLifecycleRuntime;

    const resolve = Effect.fn("InstructionFiles.resolve")(function* (
      input: InstructionFilesContext,
    ) {
      if (input.hostId !== gateway.localHostId)
        return yield* Effect.fail(
          new InstructionFileError("unavailable", "Instructions are available on the local host."),
        );
      const project =
        input.projectId === null
          ? null
          : yield* workspace.getProject(input.projectId).pipe(Effect.orElseSucceed(() => null));
      if (input.projectId !== null && project?.lifecycle !== "active")
        return yield* Effect.fail(
          new InstructionFileError("unavailable", "The Project is unavailable."),
        );

      const snapshot = yield* settings
        .snapshot()
        .pipe(
          Effect.mapError(
            () => new InstructionFileError("unavailable", "Agent settings are unavailable."),
          ),
        );
      const hostEnvironment = mergeProcessEnvironments(
        config.platform,
        config.environment,
        yield* shell.load,
      );
      const geminiHome = antigravityHistoryHome({ ...config, environment: hostEnvironment });
      const codexHome =
        config.platform === "win32" && codex.accountHome.mode === "overlay"
          ? yield* codexLaunch.prepareAccount.pipe(
              Effect.mapError(
                () => new InstructionFileError("unavailable", "The Codex account is unavailable."),
              ),
            )
          : codex.accountHome;
      const codexProviders: Provider[] = [
        {
          agent: codexAgent.driver,
          instanceId: CODEX_BINDING.instanceId,
          home: codexHome.effectiveHome,
          sharedHome: codexHome.sharedHome,
          ...(codexHome.linkSharedInstructions
            ? { linkSharedFile: codexHome.linkSharedInstructions }
            : {}),
        },
      ];

      for (const connection of snapshot.providerKeys.connections) {
        // Isolated Claude Code runs with settingSources: [], including for API keys.
        if (!connection.enabled || connection.agent !== codexAgent.driver) continue;
        codexProviders.push({
          agent: codexAgent.driver,
          instanceId: providerKeyRuntimeInstanceId(connection),
          home: providerKeyHome(config.nodexHome, connection),
        });
      }
      if (
        isProviderOn(snapshot.modelPolicy, {
          instanceId: "nodex",
          driver: codexAgent.driver,
          source: "nodex",
        })
      ) {
        const managed = managedNodexProviders({
          home: config.nodexHome,
          managed: yield* account.managed,
        });
        for (const [instanceId, provider] of Object.entries(managed)) {
          if (provider.driver !== codexAgent.driver || !provider.enabled) continue;
          const home = (provider.config as { readonly homePath: string }).homePath;
          codexProviders.push({ agent: codexAgent.driver, instanceId, home });
        }
      }

      const profiles = yield* Effect.forEach(
        snapshot.agentProfiles.filter(({ enabled }) => enabled),
        (profile): Effect.Effect<Provider | null> => {
          switch (profile.driver) {
            case claudeAgent.driver:
              return Effect.gen(function* () {
                const launch = yield* settings
                  .agentProfileLaunchConfiguration(profile.driver, profile.id)
                  .pipe(Effect.orElseSucceed(() => null));
                const home = launch
                  ? yield* claude
                      .nativeHome({
                        instance: launch.profile,
                        environment: mergeProcessEnvironments(
                          config.platform,
                          hostEnvironment,
                          launch.environment,
                        ),
                      })
                      .pipe(
                        Effect.timeout("3 seconds"),
                        Effect.orElseSucceed(() => null),
                      )
                  : null;
                return { agent: claudeAgent.driver, instanceId: profile.id, home };
              });
            case antigravityAgent.driver:
              return resolveAntigravityInstanceDirectories(
                path.join(config.nodexHome, "agent-runtime", "userdata"),
                profile.id,
                { authMethod: profile.settings.authMethod, userHome: path.dirname(geminiHome) },
              ).pipe(
                Effect.provideService(Crypto.Crypto, crypto),
                Effect.provideService(Path.Path, pathService),
                Effect.map(({ profile: home }) => ({
                  agent: antigravityAgent.driver,
                  instanceId: profile.id,
                  home,
                  sharedHome: geminiHome,
                })),
                Effect.orElseSucceed(() => null),
              );
            case openCodeAgent.driver:
              if (profile.settings.serverUrl) return Effect.succeed(null);
              return Effect.gen(function* () {
                const launch = yield* settings
                  .agentProfileLaunchConfiguration(profile.driver, profile.id)
                  .pipe(Effect.orElseSucceed(() => null));
                if (!launch) return null;
                return {
                  agent: openCodeAgent.driver,
                  instanceId: profile.id,
                  ...openCodeInstructionHome({
                    profileDirectory: openCodeProfileDirectory(
                      launch.profile,
                      config.profileSettingsPath,
                    ),
                    environment: mergeProcessEnvironments(
                      config.platform,
                      hostEnvironment,
                      launch.environment,
                    ),
                    platform: config.platform,
                  }),
                };
              });
          }
        },
        { concurrency: 4 },
      );

      const providers = agentSettingsSections.flatMap((section) => {
        if (!("driver" in section)) return [];
        if (section.driver === codexAgent.driver) return codexProviders;
        return profiles.filter((profile): profile is Provider => profile?.agent === section.driver);
      });
      return {
        binding: JSON.stringify([project?.bindingRevision, providers]),
        home: config.homeDirectory,
        providers,
        projectRoots: localProjectSourceRoots(
          (project?.sources ?? []).toSorted((a, b) => a.order - b.order),
        ),
      } satisfies InstructionFilesScope;
    });

    return yield* makeInstructionFiles({
      resolve,
      runInProject: lifecycle.runExclusive,
    });
  }),
);
