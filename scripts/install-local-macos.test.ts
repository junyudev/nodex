import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createBuildIdentity } from "./release/candidate";
import { describe, expect, test } from "vite-plus/test";

import {
  assertLocalInstallDestination,
  createFreshLocalMacPackagePlan,
  localPackageDirectory,
  parseLocalMacInstallOptions,
  usesOfficialUpdates,
  prepareLocalMacEnvironment,
  type LocalMacBuildInstallOptions,
} from "./install-local-macos";
import {
  findProcesses,
  waitForQuit,
  waitForUpdater,
  type InstallGate,
} from "./local-macos-handoff";

const options = (
  overrides: Partial<LocalMacBuildInstallOptions> = {},
): LocalMacBuildInstallOptions => ({
  allowProductionDestination: false,
  appPath: "/tmp/Nodex.app",
  cliTargetPath: "/tmp/bin/nodex",
  destination: "/tmp/Nodex Dev.app",
  installCli: false,
  targetArch: "arm64",
  ...overrides,
});

describe.skipIf(process.platform === "win32")("local macOS app installer", () => {
  test("defaults to a fresh repository build and away from production", () => {
    const parsed = parseLocalMacInstallOptions(["--", "--install-cli"], "arm64", "/tmp/repository");

    expect(parsed.source).toEqual({
      kind: "fresh",
      repositoryRoot: "/tmp/repository",
    });
    expect(parsed.destination).toBe("/Applications/Nodex Dev.app");
    expect(parsed.installCli).toBe(true);
    expect(parsed.targetArch).toBe("arm64");
    expect(parsed.strictSign).toBe(false);
  });

  test("selects official updates by destination and honors opt-out for fresh and prebuilt apps", () => {
    const production = [
      "--destination",
      "/Applications/Nodex.app",
      "--allow-production-destination",
    ];
    for (const source of [[], ["--app-path", "/tmp/Nodex.app"]]) {
      const enabled = (...args: string[]) =>
        usesOfficialUpdates(parseLocalMacInstallOptions([...source, ...args], "arm64"));
      expect(enabled()).toBe(false);
      expect(enabled("--destination", "/tmp/Nodex.app")).toBe(false);
      expect(enabled(...production)).toBe(true);
      expect(enabled(...production, "--disable-updates")).toBe(false);
    }
  });

  test("uses the same release identity for Sparkle, the prepared build and the app bundle", () => {
    const root = mkdtempSync(join(tmpdir(), "nodex-local-install-"));
    try {
      const identity = createBuildIdentity({
        mainlineOrdinal: 842,
        sourceDate: "2026-10-29",
        sourceSha: "a".repeat(40),
        sourceTree: "b".repeat(40),
        version: "0.6.2",
      });
      const plan = createFreshLocalMacPackagePlan(root, "arm64", "test", false, identity);
      mkdirSync(plan.outputRoot, { recursive: true });
      const environment = prepareLocalMacEnvironment(plan);
      expect(environment.NODEX_APP_UPDATES).toBe("enabled");
      expect(environment.NODEX_BUILD_VERSION).toBe("1.8.42");
      expect(JSON.parse(readFileSync(environment.NODEX_BUILD_IDENTITY_PATH ?? "", "utf8"))).toEqual(
        identity,
      );
      expect(plan.commands.flatMap((command) => command.arguments)).toContain(
        "--config.buildVersion=1.8.42",
      );
      const development = prepareLocalMacEnvironment(createFreshLocalMacPackagePlan(root, "arm64"));
      expect(development.NODEX_APP_UPDATES).toBe("disabled");
      expect(development.NODEX_BUILD_IDENTITY_PATH).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("accepts an explicit strict-sign override for release-equivalent signing", () => {
    expect(
      parseLocalMacInstallOptions(["--strict-sign"], "arm64", "/tmp/repository").strictSign,
    ).toBe(true);
  });

  test("accepts an explicit artifact without treating dist as an implicit source", () => {
    expect(
      parseLocalMacInstallOptions(
        ["--app-path", "/tmp/build/Nodex.app"],
        "arm64",
        "/tmp/repository",
      ).source,
    ).toEqual({
      appPath: "/tmp/build/Nodex.app",
      kind: "artifact",
    });
  });

  test("packages a fresh app in one unique generated directory for the selected architecture", () => {
    const first = createFreshLocalMacPackagePlan("/tmp/repository", "arm64", "operation-a");
    const second = createFreshLocalMacPackagePlan("/tmp/repository", "arm64", "operation-b");

    expect(first.outputRoot).toBe("/tmp/repository/.generated/local-install/operation-a");
    expect(first.appPath).toBe(
      "/tmp/repository/.generated/local-install/operation-a/mac-arm64/Nodex.app",
    );
    expect(second.outputRoot).not.toBe(first.outputRoot);
    expect(first.commands.map(({ arguments: arguments_ }) => arguments_)).toEqual([
      ["run", "build"],
      ["run", "stage:native-runtime:mac:arm64"],
      ["exec", "tsx", "scripts/prepared-electron-build.ts", "verify"],
      [
        "exec",
        "electron-builder",
        "--config",
        "config/electron-builder.yml",
        "--mac",
        "dir",
        "--arm64",
        "--publish",
        "never",
        "--config.mac.notarize=false",
        "--config.directories.output=/tmp/repository/.generated/local-install/operation-a",
      ],
      ["exec", "tsx", "scripts/prepared-electron-build.ts", "verify"],
    ]);
  });

  test("signs local packages in fast local mode unless strict signing is requested", () => {
    const fast = createFreshLocalMacPackagePlan("/tmp/repository", "arm64", "operation-a");
    const strict = createFreshLocalMacPackagePlan("/tmp/repository", "arm64", "operation-b", true);

    const electronBuilderCommand = (plan: typeof fast) =>
      plan.commands.find(({ arguments: arguments_ }) => arguments_.includes("electron-builder"));
    expect(electronBuilderCommand(fast)?.environment).toEqual({
      NODEX_MAC_SIGN_MODE: "local",
    });
    expect(electronBuilderCommand(strict)?.environment).toBeUndefined();
    for (const plan of [fast, strict]) {
      for (const command of plan.commands) {
        if (command !== electronBuilderCommand(plan)) {
          expect(command.environment).toBeUndefined();
        }
      }
    }
  });

  test("requires an explicit override for the production Applications path", () => {
    expect(() =>
      assertLocalInstallDestination(
        options({
          destination: "/Applications/Nodex.app",
        }),
      ),
    ).toThrow("--allow-production-destination");

    expect(() =>
      assertLocalInstallDestination(
        options({
          allowProductionDestination: true,
          destination: "/Applications/Nodex.app",
        }),
      ),
    ).not.toThrow();
  });

  test("rejects a source/destination collision and broad paths", () => {
    expect(() =>
      assertLocalInstallDestination(
        options({
          destination: "/tmp/Nodex.app",
        }),
      ),
    ).toThrow("must be different");
    expect(() =>
      assertLocalInstallDestination(
        options({
          destination: "/Nodex.app",
        }),
      ),
    ).toThrow("broad");
  });

  test("keeps the build, handoff and immediate installs apart", () => {
    const mode = (...args: string[]) => parseLocalMacInstallOptions(args, "arm64").mode;
    expect(mode()).toBe("install");
    expect(mode("--build-only")).toBe("build");
    expect(mode("--after-quit", "--app-path", "/tmp/Nodex.app")).toBe("after-quit");
    expect(() => mode("--build-only", "--after-quit")).toThrow("Choose one");
    expect(() => mode("--build-only", "--app-path", "/tmp/Nodex.app")).toThrow("--app-path");
  });

  test("cleans up only packages built by this command", () => {
    const packages = "/tmp/repository/.generated/local-install";
    expect(localPackageDirectory("/tmp/repository", `${packages}/one/mac-arm64/Nodex.app`)).toBe(
      `${packages}/one`,
    );
    for (const elsewhere of [
      "/Users/me/Downloads/Nodex.app",
      `${packages}-other/one/Nodex.app`,
      `${packages}/../../kept/Nodex.app`,
    ]) {
      expect(localPackageDirectory("/tmp/repository", elsewhere)).toBeNull();
    }
  });

  test.runIf(process.platform === "darwin")("sees the app this command runs inside", () => {
    const name = execFileSync("/bin/ps", ["-o", "ucomm=", "-p", String(process.pid)], {
      encoding: "utf8",
    });
    expect(findProcesses("-x", basename(name.trim()))).toContain(process.pid);
  });

  describe("waiting for Nodex to quit", () => {
    /** Each timeline entry is what is running during one second. */
    const gate = (timeline: readonly string[]) => {
      let second = 0;
      const running = (kind: string) => () => (timeline[second] ?? "").includes(kind);
      return {
        now: () => second,
        port: {
          appRunning: running("app"),
          helpersRunning: running("core"),
          pause: async (milliseconds) => {
            second += milliseconds / 1_000;
          },
          updaterRunning: running("updater"),
        } satisfies InstallGate,
      };
    };

    test("lets a downloaded update and Core finish first", async () => {
      const { now, port } = gate(["app updater core", "updater core", "updater core", "core", ""]);
      await waitForQuit(port);
      expect(now()).toBe(6);
    });

    test("starts over when Restart to update reopens the app", async () => {
      const { now, port } = gate(["app", "updater", "app", "app", "app", ""]);
      await waitForQuit(port);
      expect(now()).toBe(7);
    });

    test("never replaces the app beside an updater that does not finish", async () => {
      const { port } = gate(Array.from({ length: 1_000 }, () => "updater"));
      await expect(waitForUpdater(port)).rejects.toThrow("still installing an update");
    });
  });
});
