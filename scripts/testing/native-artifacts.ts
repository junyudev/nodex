import { runTimedCommand } from "../ci/run-timed.ts";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  isNativeExecutable,
  type NativeArtifactId,
  type NativeExecutableId,
} from "../../config/test-suites.ts";
import { acquireMachineBudget, MACHINE_BUDGET_HELD_ENV } from "../tooling/machine-budget.ts";
import { runCommand, type Command } from "../tooling/process.ts";
import { nativeTestBuildIdentity, recordNativeTestPreparation } from "./native-test-readiness.ts";

const targets = {
  "windows-maintenance": {
    package: "nodex-platform",
    name: "nodex-maintenance",
    kind: "bin",
    source: "crates/nodex-platform/src/bin/nodex-maintenance/main.rs",
    environment: "NODEX_TEST_WINDOWS_MAINTENANCE_EXECUTABLE",
  },
  cli: {
    package: "nodex-cli",
    name: "nodex",
    kind: "bin",
    source: "crates/nodex-cli/src/main.rs",
    environment: "NODEX_TEST_CLI_EXECUTABLE",
  },
  "core-server": {
    package: "nodex-core-server",
    name: "nodex-core",
    kind: "bin",
    source: "crates/nodex-core-server/src/main.rs",
    environment: "NODEX_CORE_EXECUTABLE",
  },
  "yjs-yrs-bridge": {
    package: "nodex-core",
    name: "yjs_yrs_bridge",
    kind: "example",
    source: "crates/nodex-core/examples/yjs_yrs_bridge.rs",
    environment: "NODEX_YJS_YRS_BRIDGE_EXECUTABLE",
  },
} as const;

export const nativeArtifactPackage = (artifact: NativeExecutableId) => targets[artifact].package;

export interface PreparedNativeArtifacts {
  readonly executables: Readonly<Partial<Record<NativeExecutableId, string>>>;
}

export type NativeBuildProfile = "dev" | "release";

export function cargoBuildArguments(
  artifacts: readonly NativeExecutableId[],
  profile: NativeBuildProfile = "dev",
): readonly string[] {
  const selected = [...new Set(artifacts)].map((id) => targets[id]);
  if (selected.length === 0) return [];
  return [
    "build",
    ...(profile === "release" ? ["--release"] : []),
    ...[...new Set(selected.map((target) => target.package))].flatMap((name) => ["-p", name]),
    ...selected.flatMap((target) => ["--" + target.kind, target.name]),
    "--message-format=json-render-diagnostics",
  ];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Cargo owns freshness; the selected target's source and kind identify its executable. */
export function readCargoExecutables(
  output: string,
  artifacts: readonly NativeExecutableId[],
  repositoryRoot: string,
): PreparedNativeArtifacts {
  const messages: unknown[] = output
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
  const executables: Partial<Record<NativeExecutableId, string>> = {};
  for (const id of new Set(artifacts)) {
    const expected = targets[id];
    const matches = messages.filter((message) => {
      if (!isRecord(message) || message.reason !== "compiler-artifact" || !isRecord(message.target))
        return false;
      const target = message.target;
      return (
        typeof message.package_id === "string" &&
        message.package_id.split("#")[0] ===
          "path+" + pathToFileURL(path.resolve(repositoryRoot, "crates", expected.package)).href &&
        target.name === expected.name &&
        Array.isArray(target.kind) &&
        target.kind.includes(expected.kind) &&
        typeof target.src_path === "string" &&
        path.resolve(target.src_path) === path.resolve(repositoryRoot, expected.source) &&
        typeof message.executable === "string" &&
        path.isAbsolute(message.executable)
      );
    });
    if (matches.length !== 1) {
      throw new Error("Cargo did not report exactly one executable for " + id + ".");
    }
    const match = matches[0] as { executable: string };
    executables[id] = match.executable;
  }
  return { executables };
}

export async function prepareNativeArtifacts(
  artifacts: readonly NativeArtifactId[],
  context: {
    readonly repositoryRoot: string;
    readonly profile?: NativeBuildProfile;
    readonly env?: NodeJS.ProcessEnv;
    readonly signal?: AbortSignal;
    readonly execute?: typeof runCommand;
  },
): Promise<PreparedNativeArtifacts> {
  const preparationScripts = {
    "agent-runtime": "stage:codex-runtime:mac:cached",
    "dictation-helper": "dictation-helper:build:dev",
    "native-bridges": "native-bridges:build",
  } as const;
  for (const artifact of new Set(artifacts)) {
    if (isNativeExecutable(artifact)) continue;
    const staged = await (context.execute ?? runCommand)({
      command: "vp",
      args: ["run", preparationScripts[artifact]],
      cwd: context.repositoryRoot,
      env: context.env,
      signal: context.signal,
    });
    if (staged.exitCode !== 0)
      throw new Error(artifact + " test preparation failed (exit " + staged.exitCode + ").");
  }
  const executables = artifacts.filter(isNativeExecutable);
  const args = cargoBuildArguments(executables, context.profile);
  if (args.length === 0) return { executables: {} };
  let output = "";
  process.stdout.write(
    "Preparing native test artifacts: " + [...new Set(executables)].join(", ") + "\n",
  );
  const env = context.env ?? process.env;
  const jobs = 4;
  // Cargo prepares the binaries before Vitest can claim its own budget.
  const lease = context.execute
    ? undefined
    : await acquireMachineBudget(
        { weight: jobs, memoryGiB: 6, label: "native test preparation" },
        { cwd: context.repositoryRoot, env, signal: context.signal },
      );
  try {
    const command: Command = {
      command: "cargo",
      args,
      cwd: context.repositoryRoot,
      env: lease?.env[MACHINE_BUDGET_HELD_ENV]
        ? { ...env, ...lease.env, CARGO_BUILD_JOBS: String(jobs) }
        : context.env,
      signal: context.signal,
      onStdout: (chunk) => {
        output += chunk;
      },
    };
    const buildStarted = Date.now();
    const buildIdentity =
      !env.CI && !context.execute && context.profile !== "release"
        ? nativeTestBuildIdentity({ repositoryRoot: context.repositoryRoot, env })
        : undefined;
    const result =
      context.execute || !env.NODEX_TEST_TIMINGS
        ? await (context.execute ?? runCommand)(command)
        : await runTimedCommand({
            ...command,
            commandArguments: command.args,
            name: "native-prepare",
            timingDirectory: env.NODEX_TEST_TIMINGS,
          });
    if (result.exitCode !== 0)
      throw new Error("Native test preparation failed (exit " + result.exitCode + ").");
    process.stdout.write("Native preparation: " + (result.durationMs / 1000).toFixed(2) + "s\n");
    const prepared = readCargoExecutables(output, executables, context.repositoryRoot);
    if (buildIdentity)
      for (const id of executables) {
        const executable = prepared.executables[id];
        if (executable)
          recordNativeTestPreparation(
            context.repositoryRoot,
            id,
            executable,
            buildIdentity,
            buildStarted,
          );
      }
    return prepared;
  } finally {
    lease?.release();
  }
}

export function preparedNativeEnvironment(artifacts: PreparedNativeArtifacts): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(artifacts.executables).map(([id, executable]) => [
      targets[id as NativeExecutableId].environment,
      executable,
    ]),
  );
}

export function requiredNativeExecutable(
  artifact: NativeExecutableId,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const value = environment[targets[artifact].environment];
  if (value && path.isAbsolute(value)) return value;
  throw new Error(
    "Missing prepared " +
      artifact +
      "; run vp run test:unit, test:core-client, test:main, or test:integration.",
  );
}
