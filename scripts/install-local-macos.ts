import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  findProcesses,
  finishScheduledInstall,
  macInstallGate,
  scheduleInstallAfterQuit,
  waitForQuit,
  waitForUpdater,
} from "./local-macos-handoff";
import { parsePreparedElectronManifest } from "./prepared-electron-build";
import { assertSameBuildIdentity, resolveMainlineBuildIdentity } from "./release/candidate";
import type { BuildIdentity } from "./release/model";
import { NODEX_MACOS_TEAM_IDENTIFIER } from "./release/sparkle-manifest";
import { releaseBuildEnvironment } from "./release/targets";
import { verifyPackagedBuildProvenance } from "./package-provenance.mjs";
import type { NativeRuntimeArchitecture } from "./native-runtime-manifest";
import { verifyPackagedNativeRuntimeStructure } from "./verify-native-runtime";
import { installCliCommand } from "../src/main/cli-command-installer";

/**
 * - `install`: replace the app now; Nodex must not be running.
 * - `build`: package and verify, then keep the app for a trial or a later install.
 * - `after-quit`: package and verify now, and install once the person quits Nodex.
 * - `quit-worker`: the launchd side of `after-quit`.
 */
export type LocalMacInstallMode = "install" | "build" | "after-quit" | "quit-worker";

export interface LocalMacInstallOptions {
  readonly mode: LocalMacInstallMode;
  readonly allowProductionDestination: boolean;
  readonly disableUpdates?: boolean;
  readonly cliTargetPath: string;
  readonly destination: string;
  readonly installCli: boolean;
  readonly source:
    | {
        readonly kind: "fresh";
        readonly repositoryRoot: string;
      }
    | {
        readonly appPath: string;
        readonly kind: "artifact";
      };
  /** Sign with the full release pipeline (Apple timestamps) instead of the fast local mode. */
  readonly strictSign: boolean;
  readonly targetArch: NativeRuntimeArchitecture;
}

export interface LocalMacBuildInstallOptions {
  readonly allowProductionDestination: boolean;
  readonly disableUpdates?: boolean;
  readonly appPath: string;
  readonly cliTargetPath: string;
  readonly destination: string;
  readonly repositoryRoot?: string;
  readonly expectedPreparedManifestPath?: string;
  readonly installCli: boolean;
  readonly targetArch: NativeRuntimeArchitecture;
}

export interface FreshLocalMacPackagePlan {
  readonly identity: BuildIdentity | null;
  readonly appPath: string;
  readonly commands: readonly {
    readonly arguments: readonly string[];
    readonly command: string;
    readonly environment?: Readonly<Record<string, string>>;
  }[];
  readonly outputRoot: string;
  readonly preparedManifestPath: string;
}

const DEFAULT_DESTINATION = "/Applications/Nodex Dev.app";
const DEFAULT_CLI_TARGET = join(homedir(), ".local", "bin", "nodex");
const PRODUCTION_DESTINATION = "/Applications/Nodex.app";

const readRequiredValue = (
  arguments_: readonly string[],
  index: number,
  option: string,
): string => {
  const value = arguments_[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${option}.`);
  }
  return value;
};

export function parseLocalMacInstallOptions(
  arguments_: readonly string[],
  architecture: string = process.arch,
  workingDirectory: string = process.cwd(),
): LocalMacInstallOptions {
  let appPath: string | null = null;
  let destination = DEFAULT_DESTINATION;
  let cliTargetPath = DEFAULT_CLI_TARGET;
  let targetArch: NativeRuntimeArchitecture | null = architecture === "arm64" ? "arm64" : null;
  let installCli = false;
  let allowProductionDestination = false;
  let strictSign = false;
  let disableUpdates = false;
  const modes: LocalMacInstallMode[] = [];

  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (argument === "--") {
      continue;
    }
    if (argument === "--app-path") {
      appPath = readRequiredValue(arguments_, index, argument);
      index += 1;
      continue;
    }
    if (argument === "--destination") {
      destination = readRequiredValue(arguments_, index, argument);
      index += 1;
      continue;
    }
    if (argument === "--cli-target") {
      cliTargetPath = readRequiredValue(arguments_, index, argument);
      installCli = true;
      index += 1;
      continue;
    }
    if (argument === "--target-arch") {
      const value = readRequiredValue(arguments_, index, argument);
      if (value !== "arm64") {
        throw new Error("--target-arch must be arm64.");
      }
      targetArch = value;
      index += 1;
      continue;
    }
    if (argument === "--install-cli") {
      installCli = true;
      continue;
    }
    if (argument === "--allow-production-destination") {
      allowProductionDestination = true;
      continue;
    }
    if (argument === "--disable-updates") {
      disableUpdates = true;
      continue;
    }
    if (argument === "--build-only") {
      modes.push("build");
      continue;
    }
    if (argument === "--after-quit") {
      modes.push("after-quit");
      continue;
    }
    if (argument === "--quit-worker") {
      modes.push("quit-worker");
      continue;
    }
    if (argument === "--strict-sign") {
      strictSign = true;
      continue;
    }
    throw new Error(`Unknown argument: ${argument ?? "<missing>"}`);
  }

  if (!targetArch) {
    throw new Error("Could not infer the current Mac architecture; pass --target-arch.");
  }
  const [mode = "install", ...otherModes] = modes;
  if (otherModes.length > 0) throw new Error("Choose one of --build-only and --after-quit.");
  if (appPath && mode === "build") {
    throw new Error("--build-only packages this checkout and cannot be combined with --app-path.");
  }
  if (!appPath && mode === "quit-worker") {
    throw new Error("--quit-worker requires --app-path.");
  }
  return {
    allowProductionDestination,
    disableUpdates,
    mode,
    cliTargetPath: resolve(cliTargetPath),
    destination: resolve(destination),
    installCli,
    source: appPath
      ? { appPath: resolve(appPath), kind: "artifact" }
      : { kind: "fresh", repositoryRoot: resolve(workingDirectory) },
    strictSign,
    targetArch,
  };
}

const assertAppBundle = (appPath: string, label: string): void => {
  if (!isAbsolute(appPath) || !appPath.endsWith(".app")) {
    throw new Error(`${label} must be an absolute .app path.`);
  }
  if (!existsSync(appPath)) {
    throw new Error(
      `${label} does not exist: ${appPath}\n` +
        "Run pnpm run package:mac first, or pass --app-path.",
    );
  }
  const metadata = lstatSync(appPath);
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw new Error(`${label} must be a regular app bundle directory.`);
  }
};

export function assertLocalInstallDestination(
  options: Pick<LocalMacBuildInstallOptions, "destination" | "allowProductionDestination"> & {
    readonly appPath?: string;
  },
): void {
  if (!isAbsolute(options.destination) || !options.destination.endsWith(".app")) {
    throw new Error("The local install destination must be an absolute .app path.");
  }
  if (
    resolve(options.destination) === PRODUCTION_DESTINATION &&
    !options.allowProductionDestination
  ) {
    throw new Error(
      "Refusing to replace /Applications/Nodex.app without --allow-production-destination.",
    );
  }
  if (options.destination === "/" || dirname(options.destination) === "/") {
    throw new Error("Refusing a broad local install destination.");
  }
  if (options.destination === options.appPath) {
    throw new Error("The source and destination app paths must be different.");
  }
}

const assertNodexIsNotRunning = (): void => {
  if (findProcesses("-x", "Nodex").length === 0) return;
  throw new Error(
    "Quit every running copy of Nodex before installing a local build, or pass --after-quit to install once it quits.",
  );
};

const syncDirectory = (directory: string): void => {
  const descriptor = openSync(directory, "r");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
};

export const usesOfficialUpdates = (
  options: Pick<LocalMacInstallOptions, "destination" | "disableUpdates">,
): boolean => resolve(options.destination) === PRODUCTION_DESTINATION && !options.disableUpdates;

export function localUpdateIdentity(root: string): BuildIdentity {
  if (
    execFileSync("git", ["status", "--porcelain", "--untracked-files=normal"], {
      cwd: root,
      encoding: "utf8",
    }).trim()
  ) {
    throw new Error(
      "Updates require a clean checkout. Commit pending changes or use --disable-updates.",
    );
  }
  return resolveMainlineBuildIdentity(root, "HEAD");
}

function verifyUpdateIdentity(appPath: string, root: string): BuildIdentity {
  const prepared = parsePreparedElectronManifest(
    JSON.parse(
      readFileSync(join(appPath, "Contents/Resources/prepared-electron-build.json"), "utf8"),
    ) as unknown,
  );
  const identity = prepared.buildIdentity;
  if (
    !identity ||
    prepared.source.state !== "clean" ||
    prepared.source.baseCommit !== identity.sourceSha ||
    prepared.source.baseTree !== identity.sourceTree ||
    prepared.product.version !== identity.version
  ) {
    throw new Error(
      "Production updates require a clean main build with a release build number. Rebuild or use --disable-updates for a local package.",
    );
  }
  assertSameBuildIdentity(resolveMainlineBuildIdentity(root, identity.sourceSha), identity);
  execFileSync("/usr/bin/codesign", [
    "--verify",
    "--strict",
    `-R=anchor apple generic and identifier "app.jyu.nodex" and certificate leaf[subject.OU] = "${NODEX_MACOS_TEAM_IDENTIFIER}" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists`,
    appPath,
  ]);
  return identity;
}

export const verifyLocalMacPackage = (
  appPath: string,
  options: LocalMacBuildInstallOptions,
): string => {
  const { targetArch, expectedPreparedManifestPath } = options;
  const identity = usesOfficialUpdates(options)
    ? verifyUpdateIdentity(appPath, options.repositoryRoot ?? process.cwd())
    : null;
  const provenance = verifyPackagedBuildProvenance(appPath, {
    expectedArch: targetArch,
    expectedPreparedManifestPath,
  });
  verifyPackagedNativeRuntimeStructure({
    appPath,
    expectedBuildVersion: identity?.buildVersion ?? provenance.product.version,
    expectedVersion: provenance.product.version,
    expectedUpdates: identity ? "enabled" : "disabled",
    requireDeveloperId: !!identity,
    targetArch,
    verifyNotarization: false,
    verifySignatures: !!identity,
  });
  return provenance.provenanceId;
};

export async function installLocalMacBuild(options: LocalMacBuildInstallOptions): Promise<void> {
  if (process.platform !== "darwin") {
    throw new Error("Local Nodex app deployment is supported only on macOS.");
  }
  assertAppBundle(options.appPath, "The source app");
  assertLocalInstallDestination(options);
  assertNodexIsNotRunning();
  await waitForUpdater(macInstallGate(options.destination));
  const sourceProvenanceId = verifyLocalMacPackage(options.appPath, options);

  const destinationParent = dirname(options.destination);
  mkdirSync(destinationParent, { recursive: true, mode: 0o755 });
  const parentMetadata = lstatSync(destinationParent);
  if (parentMetadata.isSymbolicLink() || !parentMetadata.isDirectory()) {
    throw new Error("The destination parent must be a regular directory.");
  }
  if (existsSync(options.destination)) {
    assertAppBundle(options.destination, "The existing destination app");
  }

  const operationId = randomUUID();
  const stagingPath = join(
    destinationParent,
    `.${basename(options.destination, ".app")}-install-${operationId}.app`,
  );
  const rollbackPath = join(
    destinationParent,
    `.${basename(options.destination, ".app")}-rollback-${operationId}.app`,
  );
  const failedPath = join(
    destinationParent,
    `.${basename(options.destination, ".app")}-failed-${operationId}.app`,
  );
  let installed = false;
  let previousMoved = false;

  try {
    execFileSync("/usr/bin/ditto", [options.appPath, stagingPath], {
      stdio: "inherit",
    });
    const stagingProvenanceId = verifyLocalMacPackage(stagingPath, options);
    if (stagingProvenanceId !== sourceProvenanceId) {
      throw new Error("The staged app does not match the selected build generation.");
    }
    if (existsSync(options.destination)) {
      renameSync(options.destination, rollbackPath);
      previousMoved = true;
    }
    try {
      renameSync(stagingPath, options.destination);
      syncDirectory(destinationParent);
      const installedProvenanceId = verifyLocalMacPackage(options.destination, options);
      if (installedProvenanceId !== sourceProvenanceId) {
        throw new Error("The installed app does not match the selected build generation.");
      }
      installed = true;
    } catch (error) {
      if (existsSync(options.destination)) {
        renameSync(options.destination, failedPath);
      }
      if (previousMoved) {
        renameSync(rollbackPath, options.destination);
        previousMoved = false;
      }
      syncDirectory(destinationParent);
      if (existsSync(failedPath)) {
        rmSync(failedPath, { recursive: true, force: true });
      }
      throw error;
    }

    if (options.installCli) {
      const cliResult = installCliCommand({
        environmentPath: process.env.PATH,
        sourcePath: join(options.destination, "Contents/Resources/bin/nodex"),
        targetPath: options.cliTargetPath,
      });
      process.stdout.write(`CLI ${cliResult.status}: ${cliResult.targetPath}\n`);
      if (!cliResult.pathConfigured) {
        process.stdout.write(
          `Add ${dirname(cliResult.targetPath)} to PATH before invoking nodex by name.\n`,
        );
      }
    }
  } finally {
    if (existsSync(stagingPath)) {
      rmSync(stagingPath, { recursive: true, force: true });
    }
    if (installed && previousMoved && existsSync(rollbackPath)) {
      // macOS can briefly retain directory entries after the old bundle is removed.
      rmSync(rollbackPath, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
      syncDirectory(destinationParent);
    }
  }

  process.stdout.write(`Installed local Nodex build: ${options.destination}\n`);
}

export function createFreshLocalMacPackagePlan(
  repositoryRoot: string,
  targetArch: NativeRuntimeArchitecture,
  operationId: string = randomUUID(),
  strictSign = false,
  identity: BuildIdentity | null = null,
): FreshLocalMacPackagePlan {
  const root = resolve(repositoryRoot);
  const outputRoot = join(root, ".generated", "local-install", operationId);
  const architectureDirectory = "mac-arm64";
  return {
    identity,
    appPath: join(outputRoot, architectureDirectory, "Nodex.app"),
    commands: [
      {
        command: "pnpm",
        arguments: ["run", "build"],
      },
      {
        command: "pnpm",
        arguments: ["run", `stage:native-runtime:mac:${targetArch}`],
      },
      {
        command: "pnpm",
        arguments: ["exec", "tsx", "scripts/prepared-electron-build.ts", "verify"],
      },
      {
        command: "pnpm",
        arguments: [
          "exec",
          "electron-builder",
          "--config",
          "config/electron-builder.yml",
          "--mac",
          "dir",
          `--${targetArch}`,
          "--publish",
          "never",
          "--config.mac.notarize=false",
          ...(identity ? [`--config.buildVersion=${identity.buildVersion}`] : []),
          `--config.directories.output=${outputRoot}`,
        ],
        ...(strictSign ? {} : { environment: { NODEX_MAC_SIGN_MODE: "local" } }),
      },
      {
        command: "pnpm",
        arguments: ["exec", "tsx", "scripts/prepared-electron-build.ts", "verify"],
      },
    ],
    outputRoot,
    preparedManifestPath: join(root, ".generated", "prepared-electron-build.json"),
  };
}

export function prepareLocalMacEnvironment(plan: FreshLocalMacPackagePlan): NodeJS.ProcessEnv {
  const { identity } = plan;
  const identityPath = join(plan.outputRoot, "build-identity.json");
  const environment: NodeJS.ProcessEnv = identity
    ? releaseBuildEnvironment(identity, identityPath)
    : { ...process.env, NODEX_APP_UPDATES: "disabled" };
  if (identity) {
    // Keep release instrumentation local even in a shell configured for publishing.
    delete environment.SENTRY_AUTH_TOKEN;
    writeFileSync(identityPath, JSON.stringify(identity));
  } else {
    delete environment.NODEX_BUILD_IDENTITY_PATH;
    delete environment.NODEX_BUILD_VERSION;
  }
  return environment;
}

function buildLocalMacPackage(root: string, plan: FreshLocalMacPackagePlan): void {
  const environment = prepareLocalMacEnvironment(plan);
  for (const command of plan.commands) {
    execFileSync(command.command, command.arguments, {
      cwd: root,
      env: { ...environment, ...command.environment },
      stdio: "inherit",
    });
  }
}

const localPackagesRoot = (repositoryRoot: string): string =>
  join(resolve(repositoryRoot), ".generated", "local-install");

/** Packages and verifies this checkout, and keeps the app so a later failure never costs a rebuild. */
const buildFreshLocalMacPackage = (options: LocalMacInstallOptions, root: string): string => {
  const identity = usesOfficialUpdates(options) ? localUpdateIdentity(root) : null;
  const plan = createFreshLocalMacPackagePlan(
    root,
    options.targetArch,
    randomUUID(),
    options.strictSign,
    identity,
  );
  mkdirSync(dirname(plan.outputRoot), { recursive: true, mode: 0o700 });
  mkdirSync(plan.outputRoot, { mode: 0o700 });
  try {
    buildLocalMacPackage(root, plan);
    if (identity) assertSameBuildIdentity(identity, localUpdateIdentity(root));
    verifyLocalMacPackage(plan.appPath, {
      ...options,
      appPath: plan.appPath,
      expectedPreparedManifestPath: plan.preparedManifestPath,
      repositoryRoot: root,
    });
  } catch (error) {
    rmSync(plan.outputRoot, { recursive: true, force: true });
    throw error;
  }
  process.stdout.write(`Built and verified ${plan.appPath}\n`);
  return plan.appPath;
};

/** Removes an installed package this command built, and never an app from anywhere else. */
export const localPackageDirectory = (repositoryRoot: string, appPath: string): string | null => {
  const packages = localPackagesRoot(repositoryRoot) + sep;
  const app = resolve(appPath);
  if (!app.startsWith(packages)) return null;
  return packages + app.slice(packages.length).split(sep)[0];
};

const installerArguments = (options: LocalMacInstallOptions, appPath: string): string[] => [
  "--app-path",
  resolve(appPath),
  "--destination",
  options.destination,
  "--target-arch",
  options.targetArch,
  ...(options.allowProductionDestination ? ["--allow-production-destination"] : []),
  ...(options.disableUpdates ? ["--disable-updates"] : []),
  ...(options.installCli ? ["--cli-target", options.cliTargetPath] : []),
];

export async function installLocalMac(options: LocalMacInstallOptions): Promise<void> {
  const root = options.source.kind === "fresh" ? options.source.repositoryRoot : process.cwd();
  const install = async (appPath: string): Promise<void> => {
    await installLocalMacBuild({ ...options, appPath, repositoryRoot: root });
    const built = localPackageDirectory(root, appPath);
    if (built) rmSync(built, { recursive: true, force: true });
  };

  assertLocalInstallDestination({
    ...options,
    appPath: options.source.kind === "artifact" ? options.source.appPath : undefined,
  });
  if (options.mode === "quit-worker") {
    if (options.source.kind !== "artifact") throw new Error("--quit-worker requires --app-path.");
    process.stdout.write(`${new Date().toISOString()} Waiting for Nodex to quit\n`);
    await waitForQuit(macInstallGate(options.destination));
    let message = "The new build is installed.";
    try {
      await install(options.source.appPath);
    } catch (error) {
      message = `Not installed: ${error instanceof Error ? error.message : String(error)}`;
    }
    process.stdout.write(`${new Date().toISOString()} ${message}\n`);
    finishScheduledInstall(options.destination, message);
    return;
  }

  // A build takes minutes, so refuse before it rather than after.
  if (options.mode === "install") assertNodexIsNotRunning();
  const appPath =
    options.source.kind === "fresh"
      ? buildFreshLocalMacPackage(options, root)
      : options.source.appPath;
  if (options.mode === "build") return;
  if (options.mode === "after-quit") {
    // The person has walked away by the time the worker runs; show them a bad package now.
    if (options.source.kind === "artifact") {
      verifyLocalMacPackage(appPath, { ...options, appPath, repositoryRoot: root });
    }
    await scheduleInstallAfterQuit({
      installerArguments: ["--quit-worker", ...installerArguments(options, appPath)],
      repositoryRoot: root,
    });
    return;
  }
  await install(appPath);
}

const main = async (): Promise<void> => {
  const options = parseLocalMacInstallOptions(process.argv.slice(2));
  await installLocalMac(options);
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
