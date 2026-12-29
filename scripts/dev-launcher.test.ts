import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, test } from "vite-plus/test";

import { nativeExecutableName } from "./desktop-build-target";
import { vitePlusCommand } from "./vite-plus-command";
import type { DevelopmentEnvironmentHome } from "./development-environment-home";
import {
  createDevLaunchPlan,
  developmentStoreRejection,
  parseDevelopmentStoreCheck,
  parseDevLauncherArguments,
  resolveDevelopmentSeedInitialization,
} from "./dev-launcher";

const homeRoot = path.resolve("/tmp/nodex-dev");
// Cargo reads the settings of every directory above a checkout, so a plan for the real one would
// follow the personal settings of whoever runs these tests.
const repository = path.join(homeRoot, "repository");
const HOME: DevelopmentEnvironmentHome = {
  root: homeRoot,
  nodexHome: path.join(homeRoot, ".nodex"),
  codexHome: path.join(homeRoot, ".nodex/agent"),
  workspace: path.join(homeRoot, "workspace"),
  artifacts: path.join(homeRoot, "artifacts"),
  manifestPath: path.join(homeRoot, "dev-home.json"),
  repositoryRealpath: repository,
  wasCreated: true,
  manifest: {
    version: 1,
    environmentId: "11111111-1111-4111-8111-111111111111",
    repositoryRealpath: repository,
    createdAt: "2026-08-16T00:00:00.000Z",
  },
};

describe("dev launcher", () => {
  test.each(["agents/fleet", "agent/cross-provider-delegation", "agent/claude-workflow-run"])(
    "selects scripted execution for %s, including a reopened home",
    (id) => {
      const seed = { id, revision: 1 };
      for (const [arguments_, home] of [
        [parseDevLauncherArguments(["--seed", seed.id]), HOME],
        [parseDevLauncherArguments([]), { ...HOME, manifest: { ...HOME.manifest, seed } }],
      ] as const) {
        const plan = createDevLaunchPlan({
          arguments: arguments_,
          environment: {},
          home,
          platform: "darwin",
        });
        expect(plan.environment.NODEX_DEV_AGENT_RUNTIME_PROJECT_ROOT).toBe(
          path.join(HOME.root, "scripted-agent-runtime"),
        );
        expect(plan.environment.NODEX_DEV_AGENT_RUNTIME_NODE_EXECUTABLE).toBe(process.execPath);
        const ordinary = createDevLaunchPlan({
          arguments: parseDevLauncherArguments([]),
          environment: plan.environment,
          home: HOME,
          platform: "darwin",
        });
        expect(ordinary.environment.NODEX_DEV_AGENT_RUNTIME_PROJECT_ROOT).toBeUndefined();
        expect(ordinary.environment.NODEX_DEV_AGENT_RUNTIME_NODE_EXECUTABLE).toBeUndefined();
      }
    },
  );
  test("resolves the Inbox triage seed alias", () => {
    expect(parseDevLauncherArguments(["--seed", "inbox-triage"]).seed).toBe("inbox/triage");
  });

  test("parses the public command contract without requiring a separator", () => {
    expect(
      parseDevLauncherArguments([
        "--home",
        "runs.local/perf",
        "--seed",
        "board/dense",
        "--build",
        "--auth-json",
        "/tmp/auth.json",
        "--agent-config-toml",
        "/tmp/config.toml",
        "--claude-config-dir",
        "~/.claude-nodex-dev",
        "--remote-debugging-port",
        "9229",
        "--enable",
        "runtime-metrics",
        "--enable",
        "runtime-metrics",
        "--delete",
      ]),
    ).toEqual({
      home: "runs.local/perf",
      seed: "board/dense",
      backup: "latest",
      build: true,
      authJson: "/tmp/auth.json",
      agentConfigToml: "/tmp/config.toml",
      claudeConfigDir: "~/.claude-nodex-dev",
      remoteDebuggingPort: "9229",
      enabledFeatures: ["runtime-metrics", "runtime-metrics"],
      deleteHome: true,
      help: false,
    });
  });

  test("rejects missing values and unknown options", () => {
    expect(() => parseDevLauncherArguments(["--home"])).toThrow("--home requires a value");
    expect(() => parseDevLauncherArguments(["--resume", "old-session"])).toThrow(
      "Unknown dev option",
    );
    expect(() =>
      parseDevLauncherArguments(["--seed", "board/dense", "--from-profile", "/tmp/live"]),
    ).toThrow("mutually exclusive");
    expect(() => parseDevLauncherArguments(["--backup", "backup-1"])).toThrow(
      "requires --from-profile",
    );
    expect(() => parseDevLauncherArguments(["--allow-missing-conversations"])).toThrow(
      "Unknown dev option",
    );
  });

  test("parses a real Profile snapshot source and disables remote observability", () => {
    const arguments_ = parseDevLauncherArguments([
      "--from-profile",
      "/tmp/live-profile",
      "--backup",
      "backup-1",
    ]);
    expect(arguments_).toMatchObject({
      fromProfile: "/tmp/live-profile",
      backup: "backup-1",
    });
    const plan = createDevLaunchPlan({
      arguments: arguments_,
      environment: {},
      home: HOME,
      platform: "linux",
    });
    expect(plan.environment).toMatchObject({
      NODEX_SENTRY_ENABLED: "false",
      NODEX_SENTRY_REPLAY_ENABLED: "false",
      NODEX_TELEMETRY_ENABLED: "false",
    });
  });

  test("selects HMR by default and applies one invocation feature override", () => {
    const parsed = parseDevLauncherArguments([
      "--enable",
      "runtime-metrics",
      "--enable",
      "runtime-metrics",
    ]);
    const plan = createDevLaunchPlan({
      arguments: parsed,
      environment: {
        NODEX_AGENT_SHELL: "1",
        ELECTRON_RUN_AS_NODE: "1",
        NODEX_AGENT_PROFILE_HOME: "/outer",
        NODEX_CLI_TASK_ID: "outer",
        // The Host composes this with the machine's own separators.
        PATH: [path.join("/outer", "runtime", "agent-cli", "bin"), "/usr/bin"].join(path.delimiter),
        CARGO_HOME: path.join(homeRoot, "cargo"),
      },
      home: HOME,
      platform: "darwin",
      architecture: "arm64",
    });
    expect(plan.environment.NODEX_AGENT_SHELL).toBeUndefined();
    expect(plan.environment).not.toHaveProperty("ELECTRON_RUN_AS_NODE");
    expect(plan.environment.NODEX_CLI_TASK_ID).toBeUndefined();
    expect(plan.environment.PATH).toBe("/usr/bin");
    expect(plan.mode).toBe("hmr");
    expect(plan.preparation).toContainEqual(
      vitePlusCommand(["run", "build:agent-runtime", "--development"]),
    );
    expect(plan.preparation[0]).toEqual(vitePlusCommand(["run", "electron:prepare"]));
    expect(plan.enabledFeatures).toEqual(["runtime-metrics"]);
    expect(plan.application).toEqual(
      vitePlusCommand([
        "exec",
        "electron-vite",
        "dev",
        "--config",
        "config/electron.vite.config.ts",
        "--logLevel",
        "warn",
        "--",
        "--remote-debugging-port=0",
        "-ApplePersistenceIgnoreState",
        "YES",
      ]),
    );
    expect(plan.environment).toMatchObject({
      NODEX_HOME: HOME.nodexHome,
      CODEX_HOME: HOME.codexHome,
      NODEX_PROJECTS_DIR: HOME.workspace,
      NODEX_DEV_ENABLED_FEATURES: "runtime-metrics",
    });
    if (process.platform === "win32") return;
    expect(plan.environment.NODEX_BROWSER_PROFILE_HELPER_EXECUTABLE).toBe(
      path.join(
        HOME.repositoryRealpath,
        ".generated/rust-dev-runtime/bin/nodex-browser-profile-helper",
      ),
    );
    expect(plan.environment.NODEX_CORE_EXECUTABLE).toBe(
      path.join(HOME.repositoryRealpath, ".generated/rust-dev-runtime/bin/nodex-core"),
    );
    expect(plan.nativeCli).toBe(
      path.join(HOME.repositoryRealpath, ".generated/rust-dev-runtime/bin/nodex"),
    );
  });

  test("isolates user skill folders when opening the skills seed", () => {
    const plan = createDevLaunchPlan({
      arguments: parseDevLauncherArguments(["--seed", "skills-pages"]),
      environment: { CLAUDE_CONFIG_DIR: "/other/claude" },
      home: HOME,
      platform: "darwin",
    });
    expect(plan.environment).toMatchObject({
      CODEX_HOME: HOME.codexHome,
      NODEX_INTERNAL_SCENARIO_HOME: path.join(HOME.root, "home"),
      CLAUDE_CONFIG_DIR: path.join(HOME.root, "home", ".claude"),
    });
  });

  test("requires an explicit browser-host opt-in on every development launch", () => {
    const plan = (args: string[]) =>
      createDevLaunchPlan({
        arguments: parseDevLauncherArguments(args),
        environment: { NODEX_INTERNAL_BROWSER_HOST_MODE: "development" },
        home: HOME,
        platform: "darwin",
      });
    expect(plan([]).environment.NODEX_INTERNAL_BROWSER_HOST_MODE).toBeUndefined();
    expect(plan(["--register-browser-host"]).environment.NODEX_INTERNAL_BROWSER_HOST_MODE).toBe(
      "development",
    );
  });

  test("enables developer overlays only for the requested invocation", () => {
    const optedIn = createDevLaunchPlan({
      arguments: parseDevLauncherArguments([
        "--enable",
        "agentation",
        "--enable",
        "query-devtools",
      ]),
      environment: {},
      home: HOME,
      platform: "linux",
    });
    expect(optedIn.enabledFeatures).toEqual(["agentation", "query-devtools"]);
    expect(optedIn.environment.NODEX_DEV_ENABLED_FEATURES).toBe("agentation,query-devtools");

    const ordinaryLaunch = createDevLaunchPlan({
      arguments: parseDevLauncherArguments([]),
      environment: optedIn.environment,
      home: HOME,
      platform: "linux",
    });
    expect(ordinaryLaunch.enabledFeatures).toEqual([]);
    expect(ordinaryLaunch.environment.NODEX_DEV_ENABLED_FEATURES).toBeUndefined();
  });

  test.each([{ CARGO_PROFILE_DEV_DEBUG: "full" }, { RUSTFLAGS: "-C opt-level=1" }])(
    "keeps custom native development builds on their Cargo executables: %j",
    (environment) => {
      const plan = createDevLaunchPlan({
        arguments: parseDevLauncherArguments([]),
        environment,
        home: HOME,
        platform: "darwin",
        architecture: "arm64",
      });
      expect(plan.environment.NODEX_CORE_EXECUTABLE).toBeUndefined();
      expect(plan.environment.NODEX_BROWSER_PROFILE_HELPER_EXECUTABLE).toBeUndefined();
      expect(plan.nativeCli).toBe(
        path.join(HOME.repositoryRealpath, "target/debug", nativeExecutableName("nodex")),
      );
    },
  );

  test("launches uncached binaries from a custom Cargo target directory", () => {
    const plan = createDevLaunchPlan({
      arguments: parseDevLauncherArguments([]),
      environment: {
        CARGO_TARGET_DIR: "/tmp/custom-target",
        NODEX_BROWSER_PROFILE_HELPER_EXECUTABLE: "/tmp/custom-helper",
      },
      home: HOME,
      platform: "darwin",
      architecture: "arm64",
    });
    expect(plan.environment.NODEX_CORE_EXECUTABLE).toBe(
      path.resolve("/tmp/custom-target/debug/nodex-core"),
    );
    expect(plan.environment.NODEX_BROWSER_PROFILE_HELPER_EXECUTABLE).toBe("/tmp/custom-helper");
    expect(plan.nativeCli).toBe(
      path.resolve("/tmp/custom-target/debug", nativeExecutableName("nodex")),
    );
  });

  test.each([
    { CARGO_PROFILE_DEV_DEBUG: "full", output: path.join(HOME.repositoryRealpath, "target/debug") },
    { CARGO_TARGET_DIR: "/tmp/custom-target", output: path.resolve("/tmp/custom-target/debug") },
  ])(
    "reselects Cargo binaries when an inherited managed bundle is bypassed: %j",
    ({ output, ...custom }) => {
      const cachedPlan = createDevLaunchPlan({
        arguments: parseDevLauncherArguments([]),
        environment: {},
        home: HOME,
        platform: "darwin",
        architecture: "arm64",
      });
      const uncachedPlan = createDevLaunchPlan({
        arguments: parseDevLauncherArguments([]),
        environment: { ...cachedPlan.environment, ...custom },
        home: HOME,
        platform: "darwin",
        architecture: "arm64",
      });
      const usesDefaultOutput = output === path.join(HOME.repositoryRealpath, "target/debug");
      expect(uncachedPlan.environment.NODEX_CORE_EXECUTABLE).toBe(
        usesDefaultOutput ? undefined : path.join(output, "nodex-core"),
      );
      expect(uncachedPlan.environment.NODEX_BROWSER_PROFILE_HELPER_EXECUTABLE).toBe(
        usesDefaultOutput ? undefined : path.join(output, "nodex-browser-profile-helper"),
      );
      expect(uncachedPlan.nativeCli).toBe(path.join(output, nativeExecutableName("nodex")));
    },
  );

  test("keeps explicit native executable overrides when bypassing a managed bundle", () => {
    const plan = createDevLaunchPlan({
      arguments: parseDevLauncherArguments([]),
      environment: {
        CARGO_PROFILE_DEV_DEBUG: "full",
        NODEX_CORE_EXECUTABLE: "/tmp/explicit-core",
        NODEX_BROWSER_PROFILE_HELPER_EXECUTABLE: "/tmp/explicit-helper",
      },
      home: HOME,
      platform: "darwin",
      architecture: "arm64",
    });
    expect(plan.environment.NODEX_CORE_EXECUTABLE).toBe("/tmp/explicit-core");
    expect(plan.environment.NODEX_BROWSER_PROFILE_HELPER_EXECUTABLE).toBe("/tmp/explicit-helper");
  });

  test("accepts the CDP alias and lets the command line override the environment", () => {
    const plan = createDevLaunchPlan({
      arguments: parseDevLauncherArguments(["--cdp", "9333"]),
      environment: { NODEX_REMOTE_DEBUGGING_PORT: "9444", REMOTE_DEBUGGING_PORT: "9555" },
      home: HOME,
      platform: "linux",
    });
    expect(plan.application.args).toEqual([
      "exec",
      "electron-vite",
      "dev",
      "--config",
      "config/electron.vite.config.ts",
      "--logLevel",
      "warn",
      "--",
      "--remote-debugging-port=9333",
    ]);
    expect(plan.environment.NODEX_REMOTE_DEBUGGING_PORT).toBe("9333");
    expect(plan.environment.REMOTE_DEBUGGING_PORT).toBeUndefined();
  });

  test("runs a package as shipped, with its own binaries and none of the checkout's", () => {
    const plan = createDevLaunchPlan({
      arguments: parseDevLauncherArguments(["--app", "/tmp/build/Nodex.app"]),
      environment: { NODEX_CORE_EXECUTABLE: "/tmp/dev-core" },
      home: HOME,
      platform: "darwin",
      architecture: "arm64",
    });
    const app = path.resolve("/tmp/build/Nodex.app");
    expect(plan.preparation).toEqual([]);
    expect(plan.application.command).toBe(path.join(app, "Contents/MacOS/Nodex"));
    expect(plan.nativeCli).toBe(path.join(app, "Contents/Resources/bin/nodex"));
    expect(plan.environment.NODEX_CORE_EXECUTABLE).toBeUndefined();
    expect(plan.environment.NODEX_HOME).toBe(HOME.nodexHome);
    expect(() => parseDevLauncherArguments(["--app", "/tmp/Nodex.app", "--build"])).toThrow(
      "as shipped",
    );
  });

  test("selects a build-first built application plan", () => {
    const plan = createDevLaunchPlan({
      arguments: parseDevLauncherArguments(["--build"]),
      environment: { NODEX_REMOTE_DEBUGGING_PORT: "9333", ELECTRON_RUN_AS_NODE: "1" },
      home: HOME,
      platform: "darwin",
    });
    expect(plan.mode).toBe("built");
    expect(plan.environment).not.toHaveProperty("ELECTRON_RUN_AS_NODE");
    expect(plan.preparation.map((command) => command.args.at(-1))).toEqual([
      "electron:prepare",
      "core:binaries:build:release",
      "build",
      "stage:codex-runtime:cached",
    ]);
    expect(plan.environment).toMatchObject({
      NODEX_BROWSER_PROFILE_HELPER_EXECUTABLE: path.join(
        HOME.repositoryRealpath,
        "target/release/nodex-browser-profile-helper",
      ),
      NODEX_CORE_EXECUTABLE: path.join(HOME.repositoryRealpath, "target/release/nodex-core"),
    });
    expect(plan.application.args).toEqual([
      "exec",
      "electron",
      ".",
      "--remote-debugging-port=9333",
      "-ApplePersistenceIgnoreState",
      "YES",
    ]);
  });

  test.each(["linux", "win32"] as const)(
    "forwards the default DevTools port in both launch modes on %s",
    (platform) => {
      const plan = (build: boolean) =>
        createDevLaunchPlan({
          arguments: parseDevLauncherArguments(build ? ["--build"] : []),
          environment: {},
          home: HOME,
          platform,
        });
      expect(plan(false).application.args).toEqual([
        "exec",
        "electron-vite",
        "dev",
        "--config",
        "config/electron.vite.config.ts",
        "--logLevel",
        "warn",
        "--",
        "--remote-debugging-port=0",
      ]);
      expect(plan(true).application.args).toEqual([
        "exec",
        "electron",
        ".",
        "--remote-debugging-port=0",
      ]);
    },
  );

  test("applies a seed once, reuses matching provenance, and rejects drift", () => {
    const requestedSeed = { id: "board/dense", revision: 2 } as const;
    expect(
      resolveDevelopmentSeedInitialization({
        manifest: HOME.manifest,
        requestedSeed,
      }),
    ).toEqual({ kind: "apply", seed: requestedSeed });
    expect(
      resolveDevelopmentSeedInitialization({
        manifest: {
          ...HOME.manifest,
          initializedAt: "2026-08-17T00:00:00.000Z",
          seed: requestedSeed,
        },
        requestedSeed,
      }),
    ).toEqual({ kind: "reuse", seed: requestedSeed });
    expect(() =>
      resolveDevelopmentSeedInitialization({
        manifest: {
          ...HOME.manifest,
          initializedAt: "2026-08-17T00:00:00.000Z",
          seed: requestedSeed,
        },
        requestedSeed: { id: "board/dense", revision: 3 },
      }),
    ).toThrow(/refusing board\/dense@3/u);
    expect(() =>
      resolveDevelopmentSeedInitialization({
        manifest: {
          ...HOME.manifest,
          initializedAt: "2026-08-17T00:00:00.000Z",
        },
        requestedSeed,
      }),
    ).toThrow("already initialized without a seed");
  });

  test("opens Stores this build can open and refuses one it cannot, with the way out", () => {
    const check = (result: unknown) =>
      parseDevelopmentStoreCheck(JSON.stringify({ ok: true, result, version: 1 }));
    for (const openable of [
      { status: "new", currentRevision: 185 },
      { status: "current", storeRevision: 185, currentRevision: 185 },
      { status: "upgradable", storeRevision: 183, currentRevision: 185 },
    ]) {
      expect(developmentStoreRejection(HOME.root, check(openable))).toBeNull();
    }

    const rejection = developmentStoreRejection(
      HOME.root,
      check({
        status: "incompatible",
        storeRevision: 178,
        currentRevision: 185,
        reason: "v178 physical schema fingerprint is a; expected b",
      }),
    );
    expect(rejection).toContain(
      `${HOME.root} holds a v178 Store this build cannot open: v178 physical schema fingerprint is a; expected b`,
    );
    expect(rejection).toContain("Start a new --home, or rerun with --delete");

    expect(() => check({ status: "unknown", currentRevision: 185 })).toThrow(
      "Profile Store check result is invalid",
    );
    expect(() =>
      parseDevelopmentStoreCheck(JSON.stringify({ ok: false, error: { code: "INVALID_INPUT" } })),
    ).toThrow("Profile Store check result is invalid");
  });

  test("fails before launch for unknown feature slugs and invalid debug ports", () => {
    expect(() =>
      createDevLaunchPlan({
        arguments: parseDevLauncherArguments(["--enable", "missing"]),
        environment: {},
        home: HOME,
        platform: "linux",
      }),
    ).toThrow(/Unknown development feature missing\. Available features:/u);
    expect(() => parseDevLauncherArguments(["--remote-debugging-port", "70000"])).toThrow(
      "--remote-debugging-port",
    );
    expect(() => parseDevLauncherArguments(["--cdp", "9229", "--cdp", "9333"])).toThrow(
      "may be specified only once",
    );
    expect(() =>
      createDevLaunchPlan({
        arguments: parseDevLauncherArguments([]),
        environment: { NODEX_REMOTE_DEBUGGING_PORT: "70000" },
        home: HOME,
        platform: "linux",
      }),
    ).toThrow("NODEX_REMOTE_DEBUGGING_PORT");
  });
});

test("the launcher loads in plain Node, as `vp run dev` runs it", () => {
  // Vitest resolves stylesheets and editor modules; the launcher runs under tsx, which does not.
  const usage = execFileSync(
    process.execPath,
    ["--import", "tsx", path.join(import.meta.dirname, "dev-launcher.ts"), "--help"],
    { cwd: path.join(import.meta.dirname, ".."), encoding: "utf8", timeout: 60_000 },
  );
  expect(usage).toContain("--from-profile");
}, 90_000);

test.each([false, true])(
  "prepares verified Windows execution assets in development (built: %s)",
  (build) => {
    const plan = createDevLaunchPlan({
      arguments: parseDevLauncherArguments(build ? ["--build"] : []),
      environment: { NODEX_DEV_AGENT_RUNTIME_NODE_EXECUTABLE: process.execPath },
      home: HOME,
      platform: "win32",
      architecture: "x64",
    });
    expect(plan.environment.NODEX_CORE_EXECUTABLE).toBe(
      path.join(
        HOME.repositoryRealpath,
        build ? "target/release/nodex-core.exe" : "target/debug/nodex-core.exe",
      ),
    );
    expect(plan.preparation).toContainEqual(vitePlusCommand(["run", "stage:codex-runtime:cached"]));
    expect(plan.application.args).not.toContain("-ApplePersistenceIgnoreState");
    expect(plan.environment.NODEX_DEV_AGENT_RUNTIME_NODE_EXECUTABLE).toBeUndefined();
  },
);
