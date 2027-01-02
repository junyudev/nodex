import { withoutAgentShell } from "../src/main/platform/node/agent-shell-environment";
import { FLEET_SCENARIO_ID } from "./scenarios/scenarios/agents-fleet";
import type { ScenarioManifest } from "./scenarios/contracts";
import { SKILLS_PAGES_SCENARIO_ID } from "./scenarios/scenarios/skills-pages";
import { nativeExecutableName } from "./desktop-build-target";
import { vitePlusCommand } from "./vite-plus-command";
import { parseProfileExecutionSnapshot } from "./profile-execution-snapshot";
import {
  resolveDevelopmentRendererPort,
  requireDevelopmentRendererPort,
} from "./development-renderer-origin";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import {
  developmentFeatureEnvironment,
  NODEX_DEVELOPMENT_FEATURES_ENV,
  resolveDevelopmentFeatureOverrides,
  type DevelopmentFeatureSlug,
} from "../src/shared/development-features";
import {
  NODEX_BROWSER_PROFILE_HELPER_EXECUTABLE_ENV,
  NODEX_PICTURE_READER_EXECUTABLE_ENV,
  NODEX_CORE_EXECUTABLE_ENV,
} from "../src/shared/native-runtime-environment";
import { runProcessMain } from "../src/main/app/EffectProcessEntry";
import {
  cleanupDevelopmentEnvironmentHome,
  ensureDevelopmentProfileDirectories,
  markDevelopmentEnvironmentInitialized,
  openDevelopmentEnvironmentHome,
  refreshDevelopmentEnvironmentHome,
  updateDevelopmentAgentFiles,
  type DevelopmentEnvironmentHome,
  type DevelopmentHomeManifest,
  type DevelopmentProfileSnapshotProvenance,
  type DevelopmentSeedProvenance,
} from "./development-environment-home";
import { superviseIsolatedRun, type SupervisedCommandPlan } from "./isolated-run-supervisor";
import type { IsolatedRunFailure } from "./isolated-run/IsolatedRun";
import { getScenario } from "./scenarios/registry";
import { INBOX_TRIAGE_SCENARIO_ID } from "./scenarios/scenarios/inbox-triage";
import { materializeDevelopmentSeed } from "./scenarios/harness/development-seed";
import { AUTOMATIONS_RUN_HISTORY_SCENARIO_ID } from "./scenarios/scenarios/automations-run-history";
import { RELEASE_CAPTURE_SCENARIO_ID } from "./scenarios/scenarios/nodex-coordination";
import { CLAUDE_WORKFLOW_SCENARIO_ID } from "./scenarios/scenarios/agent-claude-workflow-run";
import { CROSS_PROVIDER_SCENARIO_ID } from "./scenarios/scenarios/agent-cross-provider-delegation";
import { assertSeededSourceFolder } from "./scenarios/seed/source-folder";
import { isolatedElectronArguments } from "./isolated-run/electron-arguments";
import { electronApplicationEnvironment } from "./isolated-run/electron-environment";
import {
  rustDevCargoOutputDirectory,
  rustDevRuntimeExecutable,
  usesSharedRustDevRuntime,
} from "./rust-dev-runtime";

export interface DevLauncherArguments {
  readonly home?: string;
  readonly seed?: string;
  readonly fromProfile?: string;
  readonly backup: string;
  readonly build: boolean;
  readonly app?: string;
  readonly authJson?: string;
  readonly agentConfigToml?: string;
  readonly claudeConfigDir?: string;
  readonly remoteDebuggingPort?: string;
  readonly rendererPort?: string;
  readonly enabledFeatures: readonly string[];
  readonly deleteHome: boolean;
  readonly registerBrowserHost?: boolean;
  readonly appComponents?: boolean;
  readonly help: boolean;
}

export interface DevLaunchPlan {
  readonly preparation: readonly SupervisedCommandPlan[];
  readonly application: SupervisedCommandPlan;
  readonly environment: NodeJS.ProcessEnv;
  /** The CLI of the build under test, which clones and checks the home's Store. */
  readonly nativeCli: string;
  readonly enabledFeatures: readonly DevelopmentFeatureSlug[];
  readonly mode: "hmr" | "built" | "packaged";
}

export class DevLauncherError extends Data.TaggedError("DevLauncherError")<{
  readonly cause: unknown;
}> {}

const devLauncherError = (cause: unknown): DevLauncherError => new DevLauncherError({ cause });

const USAGE = `Usage: pnpm run dev [options]

Options:
  --home <dir>               Environment root (default: runs.local/default)
  --seed <seed-id>           Initialize a new environment from the seed catalog
  --from-profile <dir>       Clone a Store backup and current local conversations
  --backup <id|latest>       Backup to clone (default: latest assets-inclusive backup)
  --renderer-port <port>     Explicitly choose and persist this home’s renderer cache origin
  --build                    Build optimized Rust binaries and run without HMR
  --app <Nodex.app>          Run a packaged macOS app instead of building this checkout
  --auth-json <file>         Copy an auth.json into the environment
  --agent-config-toml <file> Copy a sanitized agent config.toml
  --claude-config-dir <dir>  Point this environment's Claude Code at a signed-in config directory
  --remote-debugging-port <port>, --cdp <port>
                             Expose DevTools on port 0-65535 (default: 0)
  --enable <feature-slug>    Enable a development feature for this invocation
  --register-browser-host    Temporarily register Chrome control with your real browsers
  --app-components          Download Desktop Tools into this development Profile
  --delete                   Delete the environment after a proven clean stop
  --help                     Show this help
`;

const readOptionValue = (args: readonly string[], index: number, option: string): string => {
  const value = args[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${option} requires a value`);
  }
  return value;
};

const parseRemoteDebuggingPort = (value: string, option: string): string => {
  const normalized = value.trim();
  if (!/^\d+$/u.test(normalized)) {
    throw new Error(`${option} must be an integer from 0 to 65535`);
  }
  const port = Number(normalized);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) {
    throw new Error(`${option} must be an integer from 0 to 65535`);
  }
  return String(port);
};

export const parseDevLauncherArguments = (args: readonly string[]): DevLauncherArguments => {
  let home: string | undefined;
  let seed: string | undefined;
  let fromProfile: string | undefined;
  let backup = "latest";
  let backupWasSet = false;
  let authJson: string | undefined;
  let agentConfigToml: string | undefined;
  let claudeConfigDir: string | undefined;
  let remoteDebuggingPort: string | undefined;
  let build = false;
  let app: string | undefined;
  let deleteHome = false;
  let registerBrowserHost = false;
  let appComponents = false;
  let help = false;
  let rendererPort: string | undefined;
  const enabledFeatures: string[] = [];
  const setOnce = (option: string, current: string | undefined, value: string): string => {
    if (current !== undefined) throw new Error(`${option} may be specified only once`);
    return value;
  };

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--") continue;
    if (argument === "--build") {
      build = true;
      continue;
    }
    if (argument === "--app") {
      app = setOnce(argument, app, path.resolve(readOptionValue(args, index, argument)));
      index += 1;
      continue;
    }
    if (argument === "--register-browser-host") {
      registerBrowserHost = true;
      continue;
    }
    if (argument === "--app-components") {
      appComponents = true;
      continue;
    }
    if (argument === "--delete") {
      deleteHome = true;
      continue;
    }
    if (argument === "--help" || argument === "-h") {
      help = true;
      continue;
    }
    if (argument === "--renderer-port") {
      rendererPort = setOnce(
        argument,
        rendererPort,
        String(requireDevelopmentRendererPort(readOptionValue(args, index, argument))),
      );
      index += 1;
      continue;
    }
    if (argument === "--home") {
      const value = readOptionValue(args, index, argument);
      home = setOnce(argument, home, value);
      index += 1;
      continue;
    }
    if (argument === "--seed") {
      const value = readOptionValue(args, index, argument);
      seed = setOnce(argument, seed, value === "inbox-triage" ? INBOX_TRIAGE_SCENARIO_ID : value);
      index += 1;
      continue;
    }
    if (argument === "--from-profile") {
      const value = readOptionValue(args, index, argument);
      fromProfile = setOnce(argument, fromProfile, value);
      index += 1;
      continue;
    }
    if (argument === "--backup") {
      if (backupWasSet) throw new Error("--backup may be specified only once");
      backup = readOptionValue(args, index, argument);
      backupWasSet = true;
      index += 1;
      continue;
    }
    if (argument === "--auth-json") {
      const value = readOptionValue(args, index, argument);
      authJson = setOnce(argument, authJson, value);
      index += 1;
      continue;
    }
    if (argument === "--claude-config-dir") {
      const value = readOptionValue(args, index, argument);
      claudeConfigDir = setOnce(argument, claudeConfigDir, value);
      index += 1;
      continue;
    }
    if (argument === "--agent-config-toml") {
      const value = readOptionValue(args, index, argument);
      agentConfigToml = setOnce(argument, agentConfigToml, value);
      index += 1;
      continue;
    }
    if (argument === "--remote-debugging-port" || argument === "--cdp") {
      const value = parseRemoteDebuggingPort(readOptionValue(args, index, argument), argument);
      remoteDebuggingPort = setOnce("--remote-debugging-port/--cdp", remoteDebuggingPort, value);
      index += 1;
      continue;
    }
    if (argument === "--enable") {
      enabledFeatures.push(readOptionValue(args, index, argument));
      index += 1;
      continue;
    }
    throw new Error(`Unknown dev option: ${argument ?? "<missing>"}\n${USAGE}`);
  }
  if (seed && fromProfile) {
    throw new Error("--seed and --from-profile are mutually exclusive");
  }
  if (backupWasSet && !fromProfile) {
    throw new Error("--backup requires --from-profile");
  }
  if (
    app &&
    (build || registerBrowserHost || appComponents || rendererPort || enabledFeatures.length > 0)
  ) {
    throw new Error(
      "--app runs the package as shipped and cannot be combined with --build, --renderer-port, --enable, --register-browser-host or --app-components",
    );
  }
  return {
    ...(home === undefined ? {} : { home }),
    ...(seed === undefined ? {} : { seed }),
    ...(fromProfile === undefined ? {} : { fromProfile }),
    backup,
    build,
    ...(app === undefined ? {} : { app }),
    ...(authJson === undefined ? {} : { authJson }),
    ...(agentConfigToml === undefined ? {} : { agentConfigToml }),
    ...(claudeConfigDir === undefined ? {} : { claudeConfigDir }),
    ...(remoteDebuggingPort === undefined ? {} : { remoteDebuggingPort }),
    ...(rendererPort === undefined ? {} : { rendererPort }),
    enabledFeatures,
    deleteHome,
    ...(registerBrowserHost ? { registerBrowserHost } : {}),
    ...(appComponents ? { appComponents } : {}),
    help,
  };
};

const pnpmScript = (script: string, ...arguments_: readonly string[]): SupervisedCommandPlan => ({
  ...vitePlusCommand(["run", script, ...arguments_]),
});

// electron-vite reads path.txt directly, bypassing Electron's lazy runtime download.
const prepareElectronRuntime: SupervisedCommandPlan = pnpmScript("electron:prepare");

export const createDevLaunchPlan = (input: {
  readonly arguments: DevLauncherArguments;
  readonly environment: NodeJS.ProcessEnv;
  readonly home: DevelopmentEnvironmentHome;
  readonly platform: NodeJS.Platform;
  readonly architecture?: string;
}): DevLaunchPlan => {
  const packagedApp = input.arguments.app;
  if (packagedApp && input.platform !== "darwin") {
    throw new Error("--app is supported only on macOS");
  }
  const enabledFeatures = resolveDevelopmentFeatureOverrides(input.arguments.enabledFeatures);
  const remoteDebuggingPort =
    input.arguments.remoteDebuggingPort ??
    parseRemoteDebuggingPort(
      input.environment.NODEX_REMOTE_DEBUGGING_PORT?.trim() || "0",
      "NODEX_REMOTE_DEBUGGING_PORT",
    );
  const electronArguments = [
    `--remote-debugging-port=${remoteDebuggingPort}`,
    ...isolatedElectronArguments(input.platform),
  ];
  const usesProfileSnapshot =
    input.arguments.fromProfile !== undefined || input.home.manifest.profileSnapshot !== undefined;
  const usesSharedNativeRuntime =
    !input.arguments.build &&
    usesSharedRustDevRuntime({
      environment: input.environment,
      platform: input.platform,
      architecture: input.architecture ?? process.arch,
      projectRoot: input.home.repositoryRealpath,
    });
  const cargoDevOutput = input.arguments.build
    ? path.join(input.home.repositoryRealpath, "target/debug")
    : rustDevCargoOutputDirectory(input.home.repositoryRealpath, input.environment);
  const usesCustomCargoOutput =
    input.platform === "win32" ||
    cargoDevOutput !== path.join(input.home.repositoryRealpath, "target/debug");
  const customDevExecutables = usesCustomCargoOutput
    ? {
        [NODEX_BROWSER_PROFILE_HELPER_EXECUTABLE_ENV]:
          input.environment[NODEX_BROWSER_PROFILE_HELPER_EXECUTABLE_ENV] ??
          path.join(
            cargoDevOutput,
            nativeExecutableName("nodex-browser-profile-helper", input.platform),
          ),
        [NODEX_CORE_EXECUTABLE_ENV]:
          input.environment[NODEX_CORE_EXECUTABLE_ENV] ??
          path.join(cargoDevOutput, nativeExecutableName("nodex-core", input.platform)),
      }
    : {};
  const managedDevFallbacks =
    input.arguments.build || usesSharedNativeRuntime
      ? {}
      : Object.fromEntries(
          (
            [
              [NODEX_CORE_EXECUTABLE_ENV, "nodex-core"],
              [NODEX_BROWSER_PROFILE_HELPER_EXECUTABLE_ENV, "nodex-browser-profile-helper"],
            ] as const
          )
            .filter(
              ([name, binary]) =>
                input.environment[name] ===
                rustDevRuntimeExecutable(input.home.repositoryRealpath, binary),
            )
            .map(([name, binary]) => [
              name,
              usesCustomCargoOutput
                ? path.join(cargoDevOutput, nativeExecutableName(binary, input.platform))
                : undefined,
            ]),
        );
  const scenarioId = input.arguments.seed ?? input.home.manifest.seed?.id;
  const disableTelemetry = usesProfileSnapshot || scenarioId === FLEET_SCENARIO_ID;
  const usesSkillsSeed = scenarioId === SKILLS_PAGES_SCENARIO_ID;
  const usesScriptedRuntime =
    scenarioId === FLEET_SCENARIO_ID ||
    scenarioId === CROSS_PROVIDER_SCENARIO_ID ||
    scenarioId === CLAUDE_WORKFLOW_SCENARIO_ID ||
    scenarioId === AUTOMATIONS_RUN_HISTORY_SCENARIO_ID ||
    scenarioId === RELEASE_CAPTURE_SCENARIO_ID;
  const environment: NodeJS.ProcessEnv = {
    ...electronApplicationEnvironment(withoutAgentShell(input.environment)),
    ...developmentFeatureEnvironment(enabledFeatures),
    ...(input.arguments.build
      ? {
          [NODEX_BROWSER_PROFILE_HELPER_EXECUTABLE_ENV]: path.join(
            input.home.repositoryRealpath,
            `target/release/${nativeExecutableName("nodex-browser-profile-helper", input.platform)}`,
          ),
          [NODEX_CORE_EXECUTABLE_ENV]: path.join(
            input.home.repositoryRealpath,
            `target/release/${nativeExecutableName("nodex-core", input.platform)}`,
          ),
        }
      : usesSharedNativeRuntime
        ? {
            [NODEX_BROWSER_PROFILE_HELPER_EXECUTABLE_ENV]: rustDevRuntimeExecutable(
              input.home.repositoryRealpath,
              "nodex-browser-profile-helper",
            ),
            [NODEX_CORE_EXECUTABLE_ENV]: rustDevRuntimeExecutable(
              input.home.repositoryRealpath,
              "nodex-core",
            ),
          }
        : customDevExecutables),
    ...managedDevFallbacks,
    ...(input.platform === "darwin"
      ? {
          // Core looks for it beside its own executable, which only an installed app has.
          [NODEX_PICTURE_READER_EXECUTABLE_ENV]:
            input.environment[NODEX_PICTURE_READER_EXECUTABLE_ENV] ??
            path.join(
              input.home.repositoryRealpath,
              ".generated/dev-runtime/bin/nodex-picture-reader",
            ),
        }
      : {}),
    NODEX_HOME: input.home.nodexHome,
    CODEX_HOME: input.home.codexHome,
    ...(input.arguments.appComponents ? { NODEX_DEV_APP_COMPONENTS: "1" } : {}),
    NODEX_INTERNAL_BROWSER_HOST_MODE: input.arguments.registerBrowserHost
      ? "development"
      : undefined,
    ...(usesSkillsSeed
      ? {
          NODEX_INTERNAL_SCENARIO_HOME: path.join(input.home.root, "home"),
          CLAUDE_CONFIG_DIR: path.join(input.home.root, "home", ".claude"),
        }
      : {}),
    ...(usesScriptedRuntime
      ? {
          NODEX_DEV_AGENT_RUNTIME_PROJECT_ROOT: path.join(
            input.home.root,
            "scripted-agent-runtime",
          ),
          NODEX_DEV_AGENT_RUNTIME_NODE_EXECUTABLE: process.execPath,
        }
      : {
          NODEX_DEV_AGENT_RUNTIME_PROJECT_ROOT: undefined,
          NODEX_DEV_AGENT_RUNTIME_NODE_EXECUTABLE: undefined,
        }),
    NODEX_PROJECTS_DIR: input.home.workspace,
    NODEX_REMOTE_DEBUGGING_PORT: remoteDebuggingPort,
    // electron-vite would append this inherited override after the forwarded Electron arguments.
    REMOTE_DEBUGGING_PORT: undefined,
    NODEX_SENTRY_ENABLED: disableTelemetry ? "false" : "true",
    ...(disableTelemetry
      ? {
          NODEX_SENTRY_REPLAY_ENABLED: "false",
          NODEX_SENTRY_REPLAYS_SESSION_SAMPLE_RATE: "0",
          NODEX_SENTRY_REPLAYS_ON_ERROR_SAMPLE_RATE: "0",
          NODEX_TELEMETRY_ENABLED: "false",
        }
      : {}),
    SENTRY_ENVIRONMENT: "development",
    SENTRY_RELEASE: "nodex-dev",
    // A package under test must run its own binaries, even from a shell configured for development.
    ...(packagedApp
      ? {
          [NODEX_BROWSER_PROFILE_HELPER_EXECUTABLE_ENV]: undefined,
          [NODEX_CORE_EXECUTABLE_ENV]: undefined,
        }
      : {}),
  };
  if (enabledFeatures.length === 0) {
    delete environment[NODEX_DEVELOPMENT_FEATURES_ENV];
  }
  if (packagedApp) {
    return {
      preparation: [],
      application: {
        command: path.join(packagedApp, "Contents/MacOS/Nodex"),
        args: electronArguments,
      },
      environment,
      nativeCli: path.join(packagedApp, "Contents/Resources/bin/nodex"),
      enabledFeatures,
      mode: "packaged",
    };
  }
  const nativeCli = nativeCliExecutable(input.home, input.arguments.build, environment);
  if (input.arguments.build) {
    return {
      preparation: [
        prepareElectronRuntime,
        pnpmScript("core:binaries:build:release"),
        pnpmScript("build"),
        pnpmScript("stage:codex-runtime:cached"),
      ],
      application: {
        command: vitePlusCommand([]).command,
        args: [...vitePlusCommand([]).args, "exec", "electron", ".", ...electronArguments],
      },
      environment,
      nativeCli,
      enabledFeatures,
      mode: "built",
    };
  }
  return {
    preparation: [
      prepareElectronRuntime,
      pnpmScript("build-resources:prepare"),
      vitePlusCommand(["exec", "tsx", "packages/insights/scripts/build.ts"]),
      pnpmScript("core:build:dev"),
      pnpmScript("stage:codex-runtime:cached"),
      pnpmScript("sync:icons"),
      pnpmScript("build:agent-runtime", "--development"),
    ],
    application: {
      command: vitePlusCommand([]).command,
      args: [
        ...vitePlusCommand([]).args,
        "exec",
        "electron-vite",
        "dev",
        "--config",
        "config/electron.vite.config.ts",
        "--logLevel",
        "warn",
        // Forward the native switch because electron-vite's port option drops numeric 0.
        "--",
        ...electronArguments,
      ],
    },
    environment,
    nativeCli,
    enabledFeatures,
    mode: "hmr",
  };
};

const runCommand = (
  command: SupervisedCommandPlan,
  repositoryRoot: string,
  environment: NodeJS.ProcessEnv,
): Effect.Effect<void, DevLauncherError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const child = yield* Effect.acquireRelease(
        Effect.try({
          try: () =>
            spawn(command.command, [...command.args], {
              cwd: repositoryRoot,
              env: environment,
              shell: false,
              stdio: "inherit",
            }),
          catch: devLauncherError,
        }),
        (child) =>
          Effect.sync(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
          }),
      );
      const exitCode = yield* Effect.callback<number, DevLauncherError>((resume) => {
        const onError = (error: Error) => resume(Effect.fail(devLauncherError(error)));
        const onClose = (code: number | null, signal: NodeJS.Signals | null) =>
          signal === null
            ? resume(Effect.succeed(code ?? 1))
            : resume(
                Effect.fail(devLauncherError(new Error(`${command.command} stopped by ${signal}`))),
              );
        child.once("error", onError);
        child.once("close", onClose);
        return Effect.sync(() => {
          child.off("error", onError);
          child.off("close", onClose);
        });
      });
      if (exitCode !== 0) {
        return yield* Effect.fail(
          devLauncherError(
            new Error(`${command.command} ${command.args.join(" ")} exited with ${exitCode}`),
          ),
        );
      }
    }),
  );

const attemptPromise = <A>(operation: () => Promise<A>): Effect.Effect<A, DevLauncherError> =>
  Effect.tryPromise({ try: operation, catch: devLauncherError });

export type DevelopmentSeedInitialization =
  | { readonly kind: "none" }
  | { readonly kind: "apply"; readonly seed: DevelopmentSeedProvenance }
  | { readonly kind: "reuse"; readonly seed: DevelopmentSeedProvenance };

export const resolveDevelopmentSeedInitialization = (input: {
  readonly manifest: DevelopmentHomeManifest;
  readonly requestedSeed?: DevelopmentSeedProvenance;
}): DevelopmentSeedInitialization => {
  if (!input.requestedSeed) return { kind: "none" };
  const existing = input.manifest.seed;
  if (existing) {
    if (
      existing.id !== input.requestedSeed.id ||
      existing.revision !== input.requestedSeed.revision
    ) {
      throw new Error(
        `Development home was initialized with ${existing.id}@${existing.revision}; refusing ${input.requestedSeed.id}@${input.requestedSeed.revision}`,
      );
    }
    return { kind: "reuse", seed: existing };
  }
  if (input.manifest.initializedAt) {
    throw new Error("Development home was already initialized without a seed");
  }
  return { kind: "apply", seed: input.requestedSeed };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nativeCliExecutable = (
  home: DevelopmentEnvironmentHome,
  build: boolean,
  environment: NodeJS.ProcessEnv,
): string => {
  if (
    !build &&
    environment[NODEX_CORE_EXECUTABLE_ENV] ===
      rustDevRuntimeExecutable(home.repositoryRealpath, "nodex-core")
  )
    return rustDevRuntimeExecutable(home.repositoryRealpath, "nodex");
  if (build)
    return path.join(home.repositoryRealpath, "target/release", nativeExecutableName("nodex"));
  return path.join(
    rustDevCargoOutputDirectory(home.repositoryRealpath, environment),
    nativeExecutableName("nodex"),
  );
};

/** Core's read-only verdict on whether this build can open a home's Store. */
export interface DevelopmentStoreCheck {
  readonly status: "new" | "current" | "upgradable" | "incompatible";
  readonly storeRevision?: number;
  readonly reason?: string;
}

const STORE_CHECK_STATUSES = new Set<unknown>(["new", "current", "upgradable", "incompatible"]);

export const parseDevelopmentStoreCheck = (output: string): DevelopmentStoreCheck => {
  const envelope: unknown = JSON.parse(output);
  const result = isRecord(envelope) && envelope.ok === true ? envelope.result : undefined;
  if (
    !isRecord(result) ||
    !STORE_CHECK_STATUSES.has(result.status) ||
    (result.storeRevision !== undefined && !Number.isInteger(result.storeRevision)) ||
    (result.reason !== undefined && typeof result.reason !== "string")
  ) {
    throw new Error("Profile Store check result is invalid");
  }
  return result as unknown as DevelopmentStoreCheck;
};

/**
 * A home keeps the Store it was created with, so a home written by an earlier build of an
 * unreleased Store revision fails here, with its way out, instead of opening a window that
 * cannot finish opening.
 */
export const developmentStoreRejection = (
  root: string,
  check: DevelopmentStoreCheck,
): string | null =>
  check.status === "incompatible"
    ? `${root} holds a ${check.storeRevision === undefined ? "" : `v${check.storeRevision} `}Store this build cannot open: ${check.reason ?? "unknown reason"}\n` +
      "A build whose unreleased Store revision has since changed probably created it. " +
      "Start a new --home, or rerun with --delete to remove this one."
    : null;

const checkDevelopmentStore = (input: {
  readonly nativeCli: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly home: DevelopmentEnvironmentHome;
}): Effect.Effect<DevelopmentStoreCheck, DevLauncherError> =>
  attemptPromise(async () => {
    const { stdout } = await promisify(execFile)(
      input.nativeCli,
      ["--json", "profile", "check", "--home", input.home.nodexHome],
      { cwd: input.home.repositoryRealpath, env: input.environment },
    );
    return parseDevelopmentStoreCheck(stdout);
  });

const readProfileSnapshotReceipt = async (
  nodexHome: string,
  sourceProfileHome: string,
): Promise<DevelopmentProfileSnapshotProvenance> => {
  const value: unknown = JSON.parse(
    await readFile(path.join(nodexHome, "profile-snapshot.json"), "utf8"),
  );
  if (
    !isRecord(value) ||
    value.version !== 6 ||
    typeof value.sourceProfileFingerprint !== "string" ||
    !/^[0-9a-f]{64}$/u.test(value.sourceProfileFingerprint) ||
    value.backupIntegrityEvidenceVersion !== 1 ||
    typeof value.missingManagedAssetCount !== "number" ||
    !Number.isInteger(value.missingManagedAssetCount) ||
    value.missingManagedAssetCount < 0 ||
    typeof value.backupId !== "string" ||
    typeof value.backupCreatedAt !== "string" ||
    typeof value.clonedAt !== "string" ||
    typeof value.storeSchemaVersion !== "number" ||
    !Number.isInteger(value.storeSchemaVersion) ||
    typeof value.sourceStoreEpoch !== "string" ||
    value.sourceStoreEpoch.length === 0 ||
    typeof value.storeEpoch !== "string" ||
    value.storeEpoch !== value.sourceStoreEpoch ||
    typeof value.profileId !== "string" ||
    typeof value.libraryId !== "string"
  ) {
    throw new Error("Profile clone receipt is invalid or unsupported");
  }
  return {
    sourceProfileHome,
    execution: parseProfileExecutionSnapshot(value.execution),
    sourceProfileFingerprint: value.sourceProfileFingerprint,
    backupIntegrityEvidenceVersion: value.backupIntegrityEvidenceVersion,
    missingManagedAssetCount: value.missingManagedAssetCount,
    backupId: value.backupId,
    backupCreatedAt: value.backupCreatedAt,
    clonedAt: value.clonedAt,
    storeSchemaVersion: value.storeSchemaVersion,
    sourceStoreEpoch: value.sourceStoreEpoch,
    storeEpoch: value.storeEpoch,
    profileId: value.profileId,
    libraryId: value.libraryId,
  };
};

const prepareProfileSnapshot = (input: {
  readonly arguments: DevLauncherArguments;
  readonly environment: NodeJS.ProcessEnv;
  readonly home: DevelopmentEnvironmentHome;
  readonly nativeCli: string;
}): Effect.Effect<void, DevLauncherError> =>
  Effect.gen(function* () {
    if (!input.arguments.fromProfile) return;
    const sourceProfileHome = yield* attemptPromise(() =>
      realpath(path.resolve(input.arguments.fromProfile!)),
    );
    const sourceProfileFingerprint = createHash("sha256").update(sourceProfileHome).digest("hex");
    const current = yield* attemptPromise(() => refreshDevelopmentEnvironmentHome(input.home));
    const existing = current.manifest.profileSnapshot;
    if (existing) {
      const sameBackup =
        input.arguments.backup === "latest" || existing.backupId === input.arguments.backup;
      if (existing.sourceProfileHome !== sourceProfileHome || !sameBackup) {
        return yield* Effect.fail(
          devLauncherError(
            new Error(
              `Development home already contains backup ${existing.backupId} from ${existing.sourceProfileHome}`,
            ),
          ),
        );
      }
      yield* attemptPromise(() => ensureDevelopmentProfileDirectories(current));
      yield* Effect.sync(() =>
        process.stdout.write(`Reusing Profile snapshot ${existing.backupId} in ${current.root}\n`),
      );
      return;
    }
    if (current.manifest.initializedAt) {
      return yield* Effect.fail(
        devLauncherError(
          new Error("Development home was already initialized without a Profile snapshot"),
        ),
      );
    }

    const publishedResult = yield* Effect.result(
      attemptPromise(() => readProfileSnapshotReceipt(current.nodexHome, sourceProfileHome)),
    );
    if (Result.isSuccess(publishedResult)) {
      const published = publishedResult.success;
      const sameBackup =
        input.arguments.backup === "latest" || published.backupId === input.arguments.backup;
      if (published.sourceProfileFingerprint !== sourceProfileFingerprint || !sameBackup) {
        return yield* Effect.fail(
          devLauncherError(
            new Error("Existing Profile snapshot does not match the requested source backup"),
          ),
        );
      }
      yield* attemptPromise(() => ensureDevelopmentProfileDirectories(current));
      yield* attemptPromise(() =>
        markDevelopmentEnvironmentInitialized(current, {
          kind: "profileSnapshot",
          profileSnapshot: published,
        }),
      );
      yield* Effect.sync(() =>
        process.stdout.write(`Adopted Profile snapshot ${published.backupId} in ${current.root}\n`),
      );
      return;
    }
    const receiptError = publishedResult.failure.cause;
    if (!(
      receiptError instanceof Error &&
      "code" in receiptError &&
      receiptError.code === "ENOENT"
    )) {
      return yield* Effect.fail(publishedResult.failure);
    }

    yield* runCommand(
      {
        command: input.nativeCli,
        args: [
          "--json",
          "profile",
          "clone",
          "--from",
          sourceProfileHome,
          "--to",
          current.nodexHome,
          "--backup",
          input.arguments.backup,
        ],
      },
      current.repositoryRealpath,
      input.environment,
    );
    const profileSnapshot = yield* attemptPromise(() =>
      readProfileSnapshotReceipt(current.nodexHome, sourceProfileHome),
    );
    yield* attemptPromise(() => ensureDevelopmentProfileDirectories(current));
    yield* attemptPromise(() =>
      markDevelopmentEnvironmentInitialized(current, {
        kind: "profileSnapshot",
        profileSnapshot,
      }),
    );
    if (profileSnapshot.execution) {
      const { capturedAt, databaseBytes, attachmentFiles, attachmentBytes } =
        profileSnapshot.execution;
      yield* Effect.sync(() =>
        process.stdout.write(
          `Execution captured ${capturedAt}: ${databaseBytes} database bytes, ${attachmentFiles} attachments (${attachmentBytes} bytes)\n`,
        ),
      );
    }
    if (profileSnapshot.missingManagedAssetCount > 0) {
      yield* Effect.sync(() =>
        process.stderr.write(
          `Profile snapshot preserved ${profileSnapshot.missingManagedAssetCount} missing managed asset reference(s) from the source backup.\n`,
        ),
      );
    }
    yield* Effect.sync(() =>
      process.stdout.write(
        `Initialized ${current.root} from Profile backup ${profileSnapshot.backupId}\n`,
      ),
    );
  });

const prepareEnvironment = async (input: {
  readonly arguments: DevLauncherArguments;
  readonly environment: NodeJS.ProcessEnv;
  readonly home: DevelopmentEnvironmentHome;
  readonly seedRevision?: number;
}): Promise<ScenarioManifest | undefined> => {
  const current = await refreshDevelopmentEnvironmentHome(input.home);
  if (current.manifest.seed) {
    await assertSeededSourceFolder(current.root, current.manifest.seed.id);
  }
  if (input.arguments.fromProfile) {
    if (!current.manifest.profileSnapshot) {
      throw new Error("Development Profile snapshot was not materialized");
    }
    await updateDevelopmentAgentFiles(current, {
      authJson: input.arguments.authJson,
      agentConfigToml: input.arguments.agentConfigToml,
      claudeConfigDir: input.arguments.claudeConfigDir,
    });
    return;
  }
  const requestedSeed = input.arguments.seed
    ? { id: input.arguments.seed, revision: input.seedRevision ?? -1 }
    : undefined;
  const seedInitialization = resolveDevelopmentSeedInitialization({
    manifest: current.manifest,
    requestedSeed,
  });
  await updateDevelopmentAgentFiles(current, {
    authJson: input.arguments.authJson,
    agentConfigToml: input.arguments.agentConfigToml,
    claudeConfigDir: input.arguments.claudeConfigDir,
  });
  if (seedInitialization.kind === "none") {
    if (!current.manifest.initializedAt) {
      await markDevelopmentEnvironmentInitialized(current);
    }
    return;
  }
  if (seedInitialization.kind === "reuse") {
    process.stdout.write(
      `Reusing seed ${seedInitialization.seed.id}@${seedInitialization.seed.revision} in ${current.root}\n`,
    );
    return;
  }
  const manifest = await materializeDevelopmentSeed({
    environment: input.environment,
    scenarioId: seedInitialization.seed.id,
    nodexHome: current.nodexHome,
  });
  if (manifest.scenarioRevision !== seedInitialization.seed.revision) {
    throw new Error(
      `Seed revision changed during initialization: expected ${seedInitialization.seed.revision}, received ${manifest.scenarioRevision}`,
    );
  }
  await markDevelopmentEnvironmentInitialized(current, {
    kind: "seed",
    seed: seedInitialization.seed,
  });
  process.stdout.write(
    `Initialized ${current.root} with seed ${seedInitialization.seed.id}@${seedInitialization.seed.revision}\n`,
  );
  return manifest;
};

export const runDevLauncher = (input: {
  readonly args: readonly string[];
  readonly environment?: NodeJS.ProcessEnv;
  readonly repositoryRoot: string;
}): Effect.Effect<number, DevLauncherError | IsolatedRunFailure> =>
  Effect.gen(function* () {
    const arguments_ = yield* Effect.try({
      try: () => parseDevLauncherArguments(input.args),
      catch: devLauncherError,
    });
    if (arguments_.help) {
      yield* Effect.sync(() => process.stdout.write(USAGE));
      return 0;
    }
    const environment = { ...(input.environment ?? process.env) };
    const recipe = yield* Effect.try({
      try: () => (arguments_.seed ? getScenario(arguments_.seed) : null),
      catch: devLauncherError,
    });
    const home = yield* attemptPromise(() =>
      openDevelopmentEnvironmentHome({
        repositoryRoot: input.repositoryRoot,
        home: arguments_.home,
        initializeProfileHome: arguments_.fromProfile === undefined,
      }),
    );
    if (!arguments_.build && !arguments_.app) {
      const port = yield* attemptPromise(() =>
        resolveDevelopmentRendererPort({
          root: home.root,
          nodexHome: home.nodexHome,
          requestedPort: arguments_.rendererPort,
        }),
      );
      environment.NODEX_DEV_RENDERER_PORT = String(port);
    }
    const planResult = yield* Effect.result(
      Effect.try({
        try: () =>
          createDevLaunchPlan({
            arguments: arguments_,
            environment,
            home,
            platform: process.platform,
          }),
        catch: devLauncherError,
      }),
    );
    if (Result.isFailure(planResult)) {
      if (home.wasCreated) {
        yield* attemptPromise(() => cleanupDevelopmentEnvironmentHome(home));
      }
      return yield* Effect.fail(planResult.failure);
    }
    const plan = planResult.success;
    yield* Effect.sync(() =>
      process.stdout.write(`Nodex ${plan.mode} environment: ${home.root}\n`),
    );
    if (plan.enabledFeatures.length > 0) {
      yield* Effect.sync(() =>
        process.stdout.write(`Enabled features: ${plan.enabledFeatures.join(", ")}\n`),
      );
    }

    const preparation = yield* Effect.result(
      Effect.gen(function* () {
        yield* Effect.forEach(
          plan.preparation,
          (command) => runCommand(command, home.repositoryRealpath, plan.environment),
          { discard: true },
        );
        yield* prepareProfileSnapshot({
          arguments: arguments_,
          environment: plan.environment,
          home,
          nativeCli: plan.nativeCli,
        });
      }),
    );
    if (Result.isFailure(preparation)) {
      if (home.wasCreated) {
        yield* attemptPromise(() => cleanupDevelopmentEnvironmentHome(home));
      }
      return yield* Effect.fail(preparation.failure);
    }

    const storeRejection = developmentStoreRejection(
      home.root,
      yield* checkDevelopmentStore({
        nativeCli: plan.nativeCli,
        environment: plan.environment,
        home,
      }),
    );
    if (storeRejection !== null) {
      if (!arguments_.deleteHome) {
        return yield* Effect.fail(devLauncherError(new Error(storeRejection)));
      }
      const cleanup = yield* attemptPromise(() => cleanupDevelopmentEnvironmentHome(home));
      if (cleanup.status === "unsafe") {
        return yield* Effect.fail(
          devLauncherError(
            new Error(`Preserved unsafe development home ${home.root}: ${cleanup.reason}`),
          ),
        );
      }
      yield* Effect.sync(() => process.stdout.write(`Deleted development home ${home.root}\n`));
      return 0;
    }

    let startFleet: ((manifest: ScenarioManifest) => void) | undefined;
    if (recipe?.id === FLEET_SCENARIO_ID && !home.manifest.initializedAt) {
      const prepared = new Promise<ScenarioManifest>((resolve) => {
        startFleet = resolve;
      });
      yield* Effect.tryPromise(async (signal) => {
        const manifest = await prepared;
        const { launchFleet } = await import("./scenarios/runtime/agents-fleet");
        await launchFleet(home.root, manifest, signal);
      }).pipe(
        Effect.catch((error) =>
          Effect.sync(() => console.error("Fleet launch failed", error.cause)),
        ),
        Effect.forkChild,
      );
    }
    let environmentPreparationFailed = false;
    const result = yield* superviseIsolatedRun({
      command: plan.application,
      environment: plan.environment,
      nodexHome: home.nodexHome,
      repositoryRoot: home.repositoryRealpath,
      prepare: async () => {
        try {
          const seeded = await prepareEnvironment({
            arguments: arguments_,
            environment: plan.environment,
            home,
            seedRevision: recipe?.revision,
          });
          if (seeded) startFleet?.(seeded);
        } catch (error) {
          environmentPreparationFailed = true;
          throw error;
        }
      },
    });

    const shouldDelete = arguments_.deleteHome || (home.wasCreated && environmentPreparationFailed);
    if (shouldDelete) {
      if (!result.safeToDeleteRunRoot) {
        yield* Effect.sync(() =>
          process.stderr.write(
            `Preserved unsafe development home ${home.root}; clean shutdown was not proven.\n`,
          ),
        );
        return result.childExitCode === 0 ? 1 : result.childExitCode;
      }
      const cleanup = yield* attemptPromise(() => cleanupDevelopmentEnvironmentHome(home));
      if (cleanup.status === "unsafe") {
        yield* Effect.sync(() =>
          process.stderr.write(
            `Preserved unsafe development home ${home.root}: ${cleanup.reason}\n`,
          ),
        );
        return result.childExitCode === 0 ? 1 : result.childExitCode;
      }
      yield* Effect.sync(() => process.stdout.write(`Deleted development home ${home.root}\n`));
    }
    return result.childExitCode;
  });

const scriptPath = fileURLToPath(import.meta.url);

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const repositoryRoot = path.resolve(path.dirname(scriptPath), "..");
  runProcessMain(
    runDevLauncher({
      args: process.argv.slice(2),
      repositoryRoot,
    }).pipe(
      Effect.tap((exitCode) => Effect.sync(() => (process.exitCode = exitCode))),
      Effect.catch((error) =>
        Effect.sync(() => {
          const cause = error.cause;
          process.stderr.write(
            `Error: ${cause instanceof Error ? cause.message : String(cause)}\n`,
          );
          process.exitCode = 1;
        }),
      ),
    ),
    { disableErrorReporting: true },
  );
}
