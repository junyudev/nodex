import path from "node:path";
import { resolveAntigravityInstanceDirectories } from "@nodex/agent-runtime/antigravity-instance-directories";
import * as Crypto from "effect/Crypto";
import * as Path from "effect/Path";
import * as Effect from "effect/Effect";
import { antigravityAgent } from "../../shared/agents/antigravity";
import { claudeAgent } from "../../shared/agents/claude";
import { CODEX_BINDING, codexAgent } from "../../shared/agents/codex";
import { openCodeAgent } from "../../shared/agents/opencode";
import { agentDefinitions } from "../../shared/agents/registry";
import { isProviderOn } from "../../shared/model-policy";
import { providerKeyRuntimeInstanceId } from "../../shared/provider-keys";
import { CodexLocalLaunch, CodexPlatform } from "../../host/ProviderPlatform";
import type { AgentInstanceHome } from "../agent-instance-home";
import { antigravityHistoryHome } from "../agent-backend/antigravity/AntigravityHistoryHome";
import { openCodeInstanceHome } from "../agent-backend/opencode/OpenCodeInstructionFiles";
import { openCodeProfileDirectory } from "../agent-backend/opencode/OpenCodeProfileProvider";
import { providerKeyHome } from "../agent-runtime/provider-key-providers";
import { HostShellEnvironment } from "../host-runtime/HostShellEnvironment";
import { managedNodexProviders } from "../nodex-account/managed-providers";
import { NodexAccount } from "../nodex-account/NodexAccount";
import { ClaudeSdk, type ClaudeNativeScopeInput } from "../platform/node/ClaudeSdk";
import { mergeProcessEnvironments } from "../platform/node/child-process-environment";
import {
  ApplicationSettings,
  type ApplicationSettingsSnapshot,
} from "../settings/ApplicationSettings";
import { MainConfig } from "./MainConfig";

const noCompatibility = { instructions: false, skills: false };

interface ProfileHome {
  readonly instance: AgentInstanceHome;
  readonly claudeScope?: ClaudeNativeScopeInput;
}

/** Resolves the local Agents in Settings order for both Customize inventories. */
export const makeAgentInstanceHomes = Effect.gen(function* () {
  const crypto = yield* Crypto.Crypto;
  const pathService = yield* Path.Path;
  const settings = yield* ApplicationSettings;
  const codex = yield* CodexPlatform;
  const codexLaunch = yield* CodexLocalLaunch;
  const claude = yield* ClaudeSdk;
  const account = yield* NodexAccount;
  const config = yield* MainConfig;
  const shell = yield* HostShellEnvironment;
  const userHome = config.homeDirectory;

  return Effect.fn("AgentInstanceHomes.resolve")(function* (snapshot: ApplicationSettingsSnapshot) {
    const hostEnvironment = mergeProcessEnvironments(
      config.platform,
      config.environment,
      yield* shell.load,
    );
    const geminiHome = antigravityHistoryHome({ ...config, environment: hostEnvironment });
    const antigravityUserHome = path.dirname(geminiHome);
    const codexHome =
      config.platform === "win32" && codex.accountHome.mode === "overlay"
        ? yield* codexLaunch.prepareAccount
        : codex.accountHome;
    const codexInstances: AgentInstanceHome[] = [
      {
        agent: codexAgent.driver,
        instanceId: CODEX_BINDING.instanceId,
        userHome,
        home: codexHome.effectiveHome,
        sharedHome: codexHome.sharedHome,
        compatibility: noCompatibility,
        ...(codexHome.linkSharedInstructions
          ? { linkSharedFile: codexHome.linkSharedInstructions }
          : {}),
      },
    ];
    const codexConnection = (instanceId: string, home: string): AgentInstanceHome => ({
      agent: codexAgent.driver,
      instanceId,
      userHome,
      home,
      compatibility: noCompatibility,
      connection: true,
    });

    for (const connection of snapshot.providerKeys.connections) {
      // Isolated Claude Code runs with settingSources: [], including for API keys.
      if (!connection.enabled || connection.agent !== codexAgent.driver) continue;
      codexInstances.push(
        codexConnection(
          providerKeyRuntimeInstanceId(connection),
          providerKeyHome(config.nodexHome, connection),
        ),
      );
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
        const { homePath } = provider.config as { readonly homePath: string };
        codexInstances.push(codexConnection(instanceId, homePath));
      }
    }

    const profiles = yield* Effect.forEach(
      snapshot.agentProfiles.filter(({ enabled }) => enabled),
      (profile): Effect.Effect<ProfileHome | null> => {
        const base = {
          agent: profile.driver,
          instanceId: profile.id,
          userHome,
          compatibility: noCompatibility,
        };
        switch (profile.driver) {
          case claudeAgent.driver:
            return Effect.gen(function* () {
              const launch = yield* settings
                .agentProfileLaunchConfiguration(profile.driver, profile.id)
                .pipe(Effect.orElseSucceed(() => null));
              if (!launch) return { instance: { ...base, home: null } };
              const claudeScope = {
                instance: launch.profile,
                environment: mergeProcessEnvironments(
                  config.platform,
                  hostEnvironment,
                  launch.environment,
                ),
              };
              const home = yield* claude.nativeHome(claudeScope).pipe(
                Effect.timeout("3 seconds"),
                Effect.orElseSucceed(() => null),
              );
              return { instance: { ...base, home }, claudeScope };
            });
          case antigravityAgent.driver:
            return resolveAntigravityInstanceDirectories(
              path.join(config.nodexHome, "agent-runtime", "userdata"),
              profile.id,
              { authMethod: profile.settings.authMethod, userHome: antigravityUserHome },
            ).pipe(
              Effect.provideService(Crypto.Crypto, crypto),
              Effect.provideService(Path.Path, pathService),
              Effect.map(({ profile: home }) => home),
              Effect.orElseSucceed(() => null),
              Effect.map((home) => ({
                instance: { ...base, home, userHome: antigravityUserHome, sharedHome: geminiHome },
              })),
            );
          case openCodeAgent.driver:
            // A remote server controls its own files and launch environment.
            if (profile.settings.serverUrl) return Effect.succeed(null);
            return Effect.gen(function* () {
              const launch = yield* settings
                .agentProfileLaunchConfiguration(profile.driver, profile.id)
                .pipe(Effect.orElseSucceed(() => null));
              if (!launch) return null;
              return {
                instance: {
                  ...base,
                  ...openCodeInstanceHome({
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
                },
              };
            });
        }
      },
      { concurrency: 4 },
    );
    const instances = agentDefinitions.flatMap(({ driver }) =>
      driver === codexAgent.driver
        ? codexInstances
        : profiles.flatMap((home) => (home?.instance.agent === driver ? [home.instance] : [])),
    );
    const claudeScopes = new Map(
      profiles.flatMap((home) =>
        home?.claudeScope ? [[home.instance.instanceId, home.claudeScope] as const] : [],
      ),
    );
    return { instances, claudeScopes };
  });
});
