import { assertRipgrepRuntimePayload } from "./ripgrep-runtime-payload.mjs";
import {
  assertDetachedRuntimeResources,
  assertMacCodexDetached,
  assertMacDesktopToolsDetached,
} from "./desktop-runtime-payload.mjs";
import {
  assertMacNodeRuntime,
  assertMacNodeDeveloperId,
  macNodeRuntimeExecutable,
} from "./macos-node-runtime.mjs";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runPackagedPtyProbe } from "./packaged-pty-probe.mjs";
import { initializeNodeMarkdown } from "./node-markdown";
import { codexDefinition } from "../src/main/app-components/definitions/codex";
import {
  appComponentRoot,
  setAppComponentWanted,
} from "../src/main/app-components/AppComponentStore";
import { AGENT_RUNTIME_METADATA_FILENAME } from "../src/shared/codex-runtime-metadata";
import { macDesktopToolsComponentBundle } from "./materialize-browser-runtime";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import {
  readNativeRuntimeManifest,
  sha256File,
  type NativeRuntimeArchitecture,
  type NativeRuntimeManifest,
} from "./native-runtime-manifest";
import {
  compareMacosVersions,
  parseOtoolMinimumMacosVersion,
} from "./agent-runtime-macos-platform-contract";
import { cleanupIsolatedCore } from "./isolated-core-cleanup";
import { MAC_LANGUAGES, MAC_PRIVACY_RIGHTS } from "./macos-privacy-rights";
import { verifyPackagedAgentSkills } from "./verify-packaged-agent-skills";
import { layer as mainShutdownLive } from "../src/main/app/MainShutdown";
import { createOperationId } from "../src/main/core-runtime/operation-identity";
import {
  acquireIsolatedRunLease,
  ISOLATED_RUN_ID_ENV,
  readIsolatedRunClaim,
} from "../src/main/core-client/isolated-run-ownership";
import {
  CoreSessionAccess,
  live as coreAuthorityLive,
} from "../src/main/core-runtime/CoreAuthority";
import { CoreModules, live as coreModulesLive } from "../src/main/core-runtime/CoreModules";
import { live as coreTransportLive } from "../src/main/core-runtime/CoreTransport";
import { readCodexHomeReceipt } from "../src/main/platform/node/CodexHomeReceipt";
import {
  make as makeProjectWorkspace,
  ProjectWorkspace,
} from "../src/main/project-application/ProjectWorkspace";
import { NATIVE_BRIDGES, packagedNativeBridgePath } from "../src/shared/native-bridges.mjs";
import { decodeXmlCharacterReferences } from "../src/shared/xml-character-references";
import { MAC_DICTATION_HELPER_PROTOCOL_VERSION } from "../src/main/dictation/mac-dictation-native-helper-client";

initializeNodeMarkdown(resolve(dirname(fileURLToPath(import.meta.url)), ".."));

export class PackagedNativeRuntimeVerificationError extends Schema.TaggedError<PackagedNativeRuntimeVerificationError>()(
  "PackagedNativeRuntimeVerificationError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

const attempt = <A>(operation: string, evaluate: () => A) =>
  Effect.try({
    try: evaluate,
    catch: (cause) => new PackagedNativeRuntimeVerificationError({ operation, cause }),
  });

const attemptPromise = <A>(operation: string, evaluate: () => Promise<A>) =>
  Effect.tryPromise({
    try: evaluate,
    catch: (cause) => new PackagedNativeRuntimeVerificationError({ operation, cause }),
  });

export interface PackagedNativeRuntimeStructureOptions {
  readonly appPath: string;
  /** The human-facing CFBundleShortVersionString encoded in the app. */
  readonly expectedVersion: string;
  /** The monotonic Apple CFBundleVersion used for update ordering. */
  readonly expectedBuildVersion: string;
  readonly requireDeveloperId: boolean;
  readonly targetArch: NativeRuntimeArchitecture;
  readonly expectedUpdates?: "disabled" | "enabled";
  readonly verifyNotarization: boolean;
  readonly verifySignatures: boolean;
}

export interface PackagedNativeRuntimeSmokeOptions extends PackagedNativeRuntimeStructureOptions {
  readonly launchApp: boolean;
  readonly verifyCodexInstall?: boolean;
  readonly verifyDesktopToolsInstall?: boolean;
  readonly previousStoreFixturePath?: string;
}

export interface PackagedNativeRuntimeIdentity {
  readonly appPath: string;
  readonly coreSha256: string;
  readonly expectedVersion: string;
  readonly targetArch: NativeRuntimeArchitecture;
}

interface CommandResult {
  readonly stderr: string;
  readonly stdout: string;
}

export type PackagedMacCodeObjectRole =
  | "electron-helper"
  | "main-app"
  | "native-helper"
  | "sparkle";

export interface PackagedMacCodeObjectEntitlements {
  readonly artifactPath: string;
  readonly entitlements: Readonly<Record<string, boolean | "present">>;
  readonly role: PackagedMacCodeObjectRole;
}

const MAC_PRIVACY_ENTITLEMENTS: readonly string[] = Object.values(MAC_PRIVACY_RIGHTS).map(
  ({ entitlement }) => entitlement,
);
const MAC_SANDBOX_MICROPHONE_ENTITLEMENT = "com.apple.security.device.microphone";
const ELECTRON_RUNTIME_ENTITLEMENTS = [
  "com.apple.security.cs.allow-dyld-environment-variables",
  "com.apple.security.cs.allow-jit",
  "com.apple.security.cs.allow-unsigned-executable-memory",
  "com.apple.security.cs.disable-library-validation",
] as const;

/** Parses the boolean capability shape emitted by `codesign --entitlements :-`. */
export function parseMacCodeSigningEntitlements(
  output: string,
): Readonly<Record<string, boolean | "present">> {
  const entitlements: Record<string, boolean | "present"> = {};
  const entries = output.matchAll(/<key>\s*([^<]+?)\s*<\/key>\s*(?:<(true|false)\s*\/>|<[^>]+>)/gu);
  for (const [, rawKey, booleanValue] of entries) {
    if (!rawKey) continue;
    const key = decodeXmlCharacterReferences(rawKey.trim());
    if (!key || Object.hasOwn(entitlements, key)) {
      throw new Error("Code signing entitlements contain an invalid or duplicate key");
    }
    entitlements[key] = booleanValue ? booleanValue === "true" : "present";
  }
  return entitlements;
}

/** Enforces least privilege across the final signed macOS code-object closure. */
export function assertPackagedMacCodeObjectEntitlements(
  codeObjects: readonly PackagedMacCodeObjectEntitlements[],
): void {
  const mainApps = codeObjects.filter(({ role }) => role === "main-app");
  if (mainApps.length !== 1) {
    throw new Error(`Expected one main app entitlement record, found ${mainApps.length}`);
  }

  const seenPaths = new Set<string>();
  for (const codeObject of codeObjects) {
    if (seenPaths.has(codeObject.artifactPath)) {
      throw new Error(`Duplicate code object entitlement record: ${codeObject.artifactPath}`);
    }
    seenPaths.add(codeObject.artifactPath);

    if (Object.hasOwn(codeObject.entitlements, MAC_SANDBOX_MICROPHONE_ENTITLEMENT)) {
      throw new Error(
        `Hardened runtime code object carries the App Sandbox microphone entitlement: ${codeObject.artifactPath}`,
      );
    }

    if (codeObject.role === "main-app") {
      const missing = MAC_PRIVACY_ENTITLEMENTS.find((key) => codeObject.entitlements[key] !== true);
      if (missing) {
        throw new Error(`Packaged main app lacks ${missing}: ${codeObject.artifactPath}`);
      }
      continue;
    }

    const leaked = MAC_PRIVACY_ENTITLEMENTS.find((key) =>
      Object.hasOwn(codeObject.entitlements, key),
    );
    if (leaked) {
      throw new Error(`${leaked} leaked outside the main app: ${codeObject.artifactPath}`);
    }

    if (
      (codeObject.role === "native-helper" || codeObject.role === "sparkle") &&
      ELECTRON_RUNTIME_ENTITLEMENTS.some((key) => Object.hasOwn(codeObject.entitlements, key))
    ) {
      throw new Error(
        `Non-Electron code object carries Electron runtime entitlements: ${codeObject.artifactPath}`,
      );
    }
  }
}

const expectedFileArchitecture = (architecture: NativeRuntimeArchitecture): string => architecture;

const DEFAULT_PREVIOUS_STORE_FIXTURE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../crates/nodex-core/tests/fixtures/store-v130.db",
);

const STORE_MIGRATION_BACKUP_NAME = /^v([1-9]\d*)-to-v([1-9]\d*)-([a-f0-9]{64})\.db$/u;
const STORE_FIXTURE_NAME = /^store-v([1-9]\d*)\.db$/u;

export const assertContentAddressedStoreMigrationBackup = (
  backupPath: string,
  expected: { readonly sourceRevision: number; readonly targetRevision: number },
): void => {
  const metadata = lstatSync(backupPath);
  const match = STORE_MIGRATION_BACKUP_NAME.exec(basename(backupPath));
  if (!metadata.isFile() || metadata.isSymbolicLink() || !match) {
    throw new Error("Packaged Store migration did not retain one content-addressed backup");
  }
  if (
    Number(match[1]) !== expected.sourceRevision ||
    Number(match[2]) !== expected.targetRevision ||
    expected.targetRevision <= expected.sourceRevision
  ) {
    throw new Error("Packaged Store migration backup transition does not match the runtime");
  }
  if (sha256File(backupPath) !== match[3]) {
    throw new Error("Packaged Store migration backup digest does not match its filename");
  }
};

const storeFixtureRevision = (fixturePath: string): number => {
  const revision = Number(STORE_FIXTURE_NAME.exec(basename(fixturePath))?.[1]);
  if (!Number.isSafeInteger(revision) || revision <= 0) {
    throw new Error("Packaged Store migration fixture must use the canonical store-vN.db name");
  }
  return revision;
};

const currentStoreRevision = (descriptorPath: string): number => {
  const descriptor = JSON.parse(readFileSync(descriptorPath, "utf8")) as {
    readonly actual_store_format?: { readonly version?: unknown };
    readonly manifest?: { readonly store?: { readonly current?: { readonly version?: unknown } } };
  };
  const advertised = descriptor.manifest?.store?.current?.version;
  const actual = descriptor.actual_store_format?.version;
  if (!Number.isSafeInteger(advertised) || !Number.isSafeInteger(actual) || advertised !== actual) {
    throw new Error("Packaged Core published inconsistent Store revision evidence");
  }
  return actual as number;
};

const run = (command: string, arguments_: readonly string[], label: string): CommandResult => {
  const result = spawnSync(command, arguments_, { encoding: "utf8" });
  if (result.error) throw new Error(`${label} could not start: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(
      `${label} failed with status ${result.status}: ${(result.stderr || result.stdout).trim()}`,
    );
  }
  return { stderr: result.stderr, stdout: result.stdout };
};

export function readMacCodeObjectEntitlements(
  artifactPath: string,
): Readonly<Record<string, boolean | "present">> {
  const result = run(
    "codesign",
    ["-d", "--entitlements", ":-", artifactPath],
    `Inspect ${artifactPath} entitlements`,
  );
  return parseMacCodeSigningEntitlements(`${result.stdout}\n${result.stderr}`);
}

const assertRegularExecutable = (filePath: string): void => {
  const metadata = lstatSync(filePath);
  if (metadata.isSymbolicLink() || !metadata.isFile()) {
    throw new Error(`Native runtime entry must be a regular file: ${filePath}`);
  }
  if ((metadata.mode & 0o111) === 0) {
    throw new Error(`Native runtime entry is not executable: ${filePath}`);
  }
};

const readPlistMinimumMacos = (plistPath: string, label: string): string =>
  run(
    "/usr/bin/plutil",
    ["-extract", "LSMinimumSystemVersion", "raw", "-o", "-", plistPath],
    `Read ${label} minimum macOS`,
  ).stdout.trim();

const assertPlistMinimumMacos = (plistPath: string, expected: string, label: string): void => {
  const minimum = readPlistMinimumMacos(plistPath, label);
  const normalize = (value: string): string => {
    if (!/^\d+(?:\.\d+){0,2}$/u.test(value)) return value;
    const parts = value.split(".");
    return [parts[0], parts[1] ?? "0", parts[2] ?? "0"].join(".");
  };
  if (normalize(minimum) !== normalize(expected)) {
    throw new Error(`${label} minimum macOS is ${minimum}, expected ${expected}`);
  }
};

const assertPlistMinimumNotNewerThan = (
  plistPath: string,
  maximumMacOS: string,
  label: string,
): void => {
  const minimum = readPlistMinimumMacos(plistPath, label);
  if (compareMacosVersions(minimum, maximumMacOS) <= 0) return;
  throw new Error(
    `${label} requires macOS ${minimum}, newer than the product minimum ${maximumMacOS}`,
  );
};

const assertMachO = (
  filePath: string,
  architecture: NativeRuntimeArchitecture,
  minimumMacOS: string,
): void => {
  assertMachOArchitecture(filePath, architecture);
  const loadCommands = run("otool", ["-l", filePath], `Inspect ${filePath} load commands`).stdout;
  if (
    !new RegExp(`LC_BUILD_VERSION[\\s\\S]*?minos ${minimumMacOS.replace(".", "\\.")}\\b`).test(
      loadCommands,
    )
  ) {
    throw new Error(`Native runtime minimum macOS mismatch for ${filePath}`);
  }
};

const assertMachONotNewerThan = (
  filePath: string,
  architecture: NativeRuntimeArchitecture,
  maximumMacOS: string,
): void => {
  const minimumMacOS = parseOtoolMinimumMacosVersion(
    run(
      "otool",
      ["-arch", expectedFileArchitecture(architecture), "-l", filePath],
      `Inspect ${filePath} minimum macOS`,
    ).stdout,
  );
  if (compareMacosVersions(minimumMacOS, maximumMacOS) <= 0) return;
  throw new Error(
    `Packaged nested binary ${filePath} requires macOS ${minimumMacOS}, ` +
      `newer than the product minimum ${maximumMacOS}`,
  );
};

const assertMachOArchitecture = (
  filePath: string,
  architecture: NativeRuntimeArchitecture,
): void => {
  const description = run("file", ["-b", filePath], `Inspect ${filePath}`).stdout.trim();
  const expectedArchitecture = expectedFileArchitecture(architecture);
  if (!description.includes("Mach-O") || !description.includes(expectedArchitecture)) {
    throw new Error(`Native runtime architecture mismatch for ${filePath}: ${description}`);
  }
};

const signatureDetails = (
  artifactPath: string,
): { adhoc: boolean; teamIdentifier: string | null } => {
  run("codesign", ["--verify", "--strict", "--verbose=2", artifactPath], `Verify ${artifactPath}`);
  const display = run("codesign", ["-dv", "--verbose=4", artifactPath], `Inspect ${artifactPath}`);
  const output = `${display.stdout}\n${display.stderr}`;
  const team = /^TeamIdentifier=(.+)$/mu.exec(output)?.[1]?.trim();
  return {
    adhoc: /(?:^|,)adhoc(?:,|\))/mu.test(output) || /^Signature=adhoc$/mu.test(output),
    teamIdentifier: !team || team === "not set" ? null : team,
  };
};

const verifySignatures = (
  appPath: string,
  binaryPaths: readonly string[],
  requireDeveloperId: boolean,
): void => {
  const helperApp = join(appPath, "Contents/Helpers/Nodex Service.app");
  const appSignature = signatureDetails(appPath);
  const nestedSignatures = [...binaryPaths, helperApp].map((artifactPath) => ({
    artifactPath,
    ...signatureDetails(artifactPath),
  }));
  run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", appPath], "Verify app seal");
  if (!requireDeveloperId) return;
  if (appSignature.adhoc || !appSignature.teamIdentifier) {
    throw new Error("Packaged Nodex.app is not signed with a Developer ID identity");
  }
  for (const signature of nestedSignatures) {
    if (signature.adhoc || signature.teamIdentifier !== appSignature.teamIdentifier) {
      throw new Error(
        `Native runtime signature for ${signature.artifactPath} has team ${signature.teamIdentifier ?? "<none>"}, expected enclosing Nodex.app team ${appSignature.teamIdentifier}`,
      );
    }
  }
};

const verifyMacCodeObjectEntitlements = (input: {
  readonly appPath: string;
  readonly nativeCodeObjects: readonly string[];
  readonly sparkleCodeObjects: readonly string[];
}): void => {
  // The installer temporarily renames the outer bundle while staging it.
  const productName = run(
    "/usr/bin/plutil",
    [
      "-extract",
      "CFBundleExecutable",
      "raw",
      "-o",
      "-",
      join(input.appPath, "Contents/Info.plist"),
    ],
    "Read packaged executable name",
  ).stdout.trim();
  const electronCodeObjects = [
    join(input.appPath, "Contents/Frameworks/Electron Framework.framework"),
    join(input.appPath, `Contents/Frameworks/${productName} Helper.app`),
    join(input.appPath, `Contents/Frameworks/${productName} Helper (GPU).app`),
    join(input.appPath, `Contents/Frameworks/${productName} Helper (Plugin).app`),
    join(input.appPath, `Contents/Frameworks/${productName} Helper (Renderer).app`),
  ];
  for (const artifactPath of electronCodeObjects) {
    if (!existsSync(artifactPath)) {
      throw new Error(`Packaged Electron code-object closure is incomplete: ${artifactPath}`);
    }
  }

  const nativeHelperApp = join(input.appPath, "Contents/Helpers/Nodex Service.app");
  const records: PackagedMacCodeObjectEntitlements[] = [
    {
      artifactPath: input.appPath,
      entitlements: readMacCodeObjectEntitlements(input.appPath),
      role: "main-app",
    },
    ...electronCodeObjects.map((artifactPath) => ({
      artifactPath,
      entitlements: readMacCodeObjectEntitlements(artifactPath),
      role: "electron-helper" as const,
    })),
    ...[...input.nativeCodeObjects, nativeHelperApp].map((artifactPath) => ({
      artifactPath,
      entitlements: readMacCodeObjectEntitlements(artifactPath),
      role: "native-helper" as const,
    })),
    ...input.sparkleCodeObjects.map((artifactPath) => ({
      artifactPath,
      entitlements: readMacCodeObjectEntitlements(artifactPath),
      role: "sparkle" as const,
    })),
  ];
  assertPackagedMacCodeObjectEntitlements(records);
};

const assertSymlinksStayInside = (rootPath: string, currentPath = rootPath): void => {
  const canonicalRoot = realpathSync(rootPath);
  for (const entry of readdirSync(currentPath, { withFileTypes: true })) {
    const entryPath = join(currentPath, entry.name);
    const metadata = lstatSync(entryPath);
    if (metadata.isSymbolicLink()) {
      const target = readlinkSync(entryPath);
      const resolvedTarget = realpathSync(resolve(dirname(entryPath), target));
      const relativeTarget = relative(canonicalRoot, resolvedTarget);
      if (
        target.startsWith("/") ||
        relativeTarget === ".." ||
        relativeTarget.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
        resolve(canonicalRoot, relativeTarget) !== resolvedTarget
      ) {
        throw new Error(`Sparkle framework symlink escapes its root: ${entryPath}`);
      }
      continue;
    }
    if (metadata.isDirectory()) assertSymlinksStayInside(rootPath, entryPath);
  }
};

const verifySparkleRuntime = (
  appPath: string,
  options: PackagedNativeRuntimeStructureOptions,
): readonly string[] => {
  const contentsPath = join(appPath, "Contents");
  const resourcesPath = join(contentsPath, "Resources");
  const manifestPath = join(resourcesPath, "native/sparkle-runtime.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    readonly architecture?: unknown;
    readonly artifacts?: Record<
      string,
      { readonly path?: unknown; readonly sha256?: unknown; readonly size?: unknown }
    >;
    readonly updates?: unknown;
    readonly feedUrls?: Record<string, unknown> | null;
    readonly minimumMacOS?: unknown;
    readonly publicKey?: unknown;
    readonly schemaVersion?: unknown;
    readonly sparkleVersion?: unknown;
  };
  const expectedPaths = {
    autoupdate: "Frameworks/Sparkle.framework/Versions/B/Autoupdate",
    bridge: "Resources/native/nodex-sparkle.node",
    frameworkExecutable: "Frameworks/Sparkle.framework/Versions/B/Sparkle",
    frameworkInfoPlist: "Frameworks/Sparkle.framework/Versions/B/Resources/Info.plist",
    updater: "Frameworks/Sparkle.framework/Versions/B/Updater.app/Contents/MacOS/Updater",
  };
  if (
    manifest.schemaVersion !== 3 ||
    manifest.architecture !== options.targetArch ||
    (manifest.updates !== "disabled" && manifest.updates !== "enabled") ||
    (options.expectedUpdates && manifest.updates !== options.expectedUpdates) ||
    manifest.minimumMacOS !== "15.0" ||
    manifest.sparkleVersion !== "2.9.4" ||
    typeof manifest.publicKey !== "string" ||
    !manifest.artifacts
  ) {
    throw new Error("Packaged Sparkle runtime manifest is invalid.");
  }
  const expectedFeeds = {
    stable: `https://nodex.jyu.app/updates/stable/${options.targetArch}/appcast.xml`,
    nightly: `https://nodex.jyu.app/updates/nightly/${options.targetArch}/appcast.xml`,
  };
  if (
    (manifest.updates === "disabled" && manifest.feedUrls !== null) ||
    (manifest.updates !== "disabled" &&
      (manifest.feedUrls?.stable !== expectedFeeds.stable ||
        manifest.feedUrls?.nightly !== expectedFeeds.nightly))
  ) {
    throw new Error("Packaged Sparkle feeds do not match update availability.");
  }
  for (const [name, relativePath] of Object.entries(expectedPaths)) {
    const identity = manifest.artifacts?.[name];
    const filePath = join(contentsPath, ...relativePath.split("/"));
    const metadata = lstatSync(filePath);
    if (
      identity?.path !== relativePath ||
      identity.sha256 !== sha256File(filePath) ||
      identity.size !== metadata.size ||
      metadata.isSymbolicLink() ||
      !metadata.isFile()
    ) {
      throw new Error(`Packaged Sparkle artifact identity mismatch: ${name}.`);
    }
  }
  const frameworkPath = join(contentsPath, "Frameworks/Sparkle.framework");
  assertSymlinksStayInside(frameworkPath);
  if (
    existsSync(join(frameworkPath, "Versions/B/XPCServices")) ||
    existsSync(join(frameworkPath, "XPCServices"))
  ) {
    throw new Error("Packaged non-sandboxed Sparkle framework must not contain XPC services.");
  }
  const bridgePath = join(resourcesPath, "native/nodex-sparkle.node");
  assertRegularExecutable(bridgePath);
  assertMachO(bridgePath, options.targetArch, "15.0");
  const linkage = run("otool", ["-L", bridgePath], "Inspect Sparkle bridge linkage").stdout;
  const loadCommands = run("otool", ["-l", bridgePath], "Inspect Sparkle bridge rpath").stdout;
  if (
    !linkage.includes("@rpath/Sparkle.framework/Versions/B/Sparkle") ||
    !loadCommands.includes("@loader_path/../../Frameworks")
  ) {
    throw new Error("Packaged Sparkle bridge linkage is invalid.");
  }
  for (const relativePath of [
    expectedPaths.frameworkExecutable,
    expectedPaths.autoupdate,
    expectedPaths.updater,
  ]) {
    const architectures = run(
      "/usr/bin/lipo",
      ["-archs", join(contentsPath, ...relativePath.split("/"))],
      "Inspect Sparkle universal binary",
    )
      .stdout.trim()
      .split(/\s+/u)
      .sort();
    if (JSON.stringify(architectures) !== JSON.stringify(["arm64", "x86_64"])) {
      throw new Error(`Packaged Sparkle framework binary is not universal: ${relativePath}.`);
    }
    assertMachONotNewerThan(
      join(contentsPath, ...relativePath.split("/")),
      options.targetArch,
      "15.0",
    );
  }
  assertPlistMinimumNotNewerThan(
    join(frameworkPath, "Versions/B/Updater.app/Contents/Info.plist"),
    "15.0",
    "Packaged Sparkle updater",
  );
  const appInfoPlist = join(contentsPath, "Info.plist");
  const readAppPlist = (key: string): string =>
    run(
      "/usr/bin/plutil",
      ["-extract", key, "raw", "-o", "-", appInfoPlist],
      `Read ${key}`,
    ).stdout.trim();
  if (
    readAppPlist("SUPublicEDKey") !== manifest.publicKey ||
    readAppPlist("SURequireSignedFeed") !== "true" ||
    readAppPlist("SUVerifyUpdateBeforeExtraction") !== "true"
  ) {
    throw new Error("Packaged Sparkle Info.plist security keys are invalid.");
  }
  const sparkleCodeObjects = [
    bridgePath,
    join(frameworkPath, "Versions/B/Autoupdate"),
    join(frameworkPath, "Versions/B/Updater.app"),
    frameworkPath,
  ];
  return sparkleCodeObjects;
};

const restrictedEnvironment = (home: string): NodeJS.ProcessEnv => ({
  CARGO_HOME: join(home, "unavailable-cargo-home"),
  // macOS Foundation uses this override for its home lookup independently of HOME.
  CFFIXED_USER_HOME: home,
  CODEX_HOME: join(home, ".codex"),
  HOME: home,
  NODEX_CORE_IDLE_TIMEOUT_MS: "2000",
  NODEX_HOME: join(home, "profile"),
  NODEX_LOG_CONSOLE: "false",
  NODEX_LOG_FILE: "true",
  // Component activation is an info record; packaged builds otherwise keep only warnings.
  NODEX_LOG_FILE_LEVEL: "info",
  PATH: "/usr/bin:/bin",
  RUSTUP_HOME: join(home, "unavailable-rustup-home"),
  TMPDIR: join(home, "tmp"),
});

const delay = (durationMs: number): Promise<void> =>
  new Promise((resolvePromise) => setTimeout(resolvePromise, durationMs));

const makeDirectoriesOwnerWritable = (directory: string): void => {
  const metadata = lstatSync(directory);
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) return;
  chmodSync(directory, 0o700);
  for (const entry of readdirSync(directory)) {
    makeDirectoriesOwnerWritable(join(directory, entry));
  }
};

export const removePrivateTemporaryDirectory = (directory: string): void => {
  if (!existsSync(directory)) return;
  makeDirectoriesOwnerWritable(directory);
  rmSync(directory, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
};

export const assertPackagedStockNodeLayout = (contentsPath: string): void => {
  assertDetachedRuntimeResources(join(contentsPath, "Resources"));
  const legacyPaths = [join(contentsPath, "Resources/bin/rg")];
  for (const legacyPath of legacyPaths) {
    let exists = false;
    try {
      lstatSync(legacyPath);
      exists = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (exists) {
      throw new Error(`Packaged runtime contains an obsolete duplicate path: ${legacyPath}`);
    }
  }
};

const waitForRuntimeExit = async (descriptor: string): Promise<void> => {
  const deadline = Date.now() + 5_000;
  while (existsSync(descriptor) && Date.now() < deadline) await delay(25);
  if (existsSync(descriptor)) {
    throw new Error("Packaged Core did not exit after smoke-test cleanup");
  }
};

interface PackagedCoreIdentity {
  readonly pid: number;
  readonly startNonce: string;
}

const readPackagedCoreIdentity = (
  descriptorPath: string,
  expectedArtifactSha256: string,
): PackagedCoreIdentity => {
  const value = JSON.parse(readFileSync(descriptorPath, "utf8")) as {
    readonly artifact?: { readonly sha256?: unknown };
    readonly manifest_digest?: unknown;
    readonly pid?: unknown;
    readonly start_nonce?: unknown;
  };
  if (!Number.isSafeInteger(value.pid) || typeof value.start_nonce !== "string") {
    throw new Error("Packaged Core published an invalid runtime generation identity");
  }
  if (value.artifact?.sha256 !== expectedArtifactSha256) {
    throw new Error("Packaged Core self identity does not match rust-core-runtime.json");
  }
  if (typeof value.manifest_digest !== "string" || !/^[a-f0-9]{64}$/u.test(value.manifest_digest)) {
    throw new Error("Packaged Core published an invalid compatibility manifest digest");
  }
  return { pid: value.pid as number, startNonce: value.start_nonce };
};

export const isPackagedAppReady = (options: {
  readonly descriptorPath: string;
  readonly expectedCoreSha256: string;
  readonly expectedHostPid: number;
  readonly nodexHome: string;
  readonly runId: string;
}): boolean => {
  const claim = readIsolatedRunClaim(options.nodexHome);
  if (!claim || claim.phase !== "ready") return false;
  if (claim.runId !== options.runId || claim.hostPid !== options.expectedHostPid) {
    throw new Error("Packaged Nodex.app readiness belongs to another host generation");
  }
  if (!existsSync(options.descriptorPath)) {
    throw new Error("Packaged Nodex.app became ready without a Core runtime descriptor");
  }
  readPackagedCoreIdentity(options.descriptorPath, options.expectedCoreSha256);
  return true;
};

export const selectPackagedSmokeProjectId = (
  projects: readonly { readonly id: string }[],
): string => {
  if (projects.length !== 1) {
    throw new Error(
      `Packaged CLI smoke expected one bootstrapped Project, found ${projects.length}`,
    );
  }
  const projectId = projects[0]?.id;
  if (
    typeof projectId !== "string" ||
    projectId.length === 0 ||
    projectId.length > 512 ||
    projectId.trim() !== projectId
  ) {
    throw new Error("Packaged CLI smoke bootstrap returned an invalid Project ID");
  }
  return projectId;
};

const withPackagedProjectWorkspace = <A, E, R>(
  environment: NodeJS.ProcessEnv,
  appResourcesPath: string,
  use: (
    workspace: ProjectWorkspace["Service"],
    sessions: CoreSessionAccess["Service"],
  ) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | PackagedNativeRuntimeVerificationError, R | Scope.Scope> =>
  Effect.gen(function* () {
    const nodexHome = environment.NODEX_HOME;
    if (!nodexHome) {
      return yield* new PackagedNativeRuntimeVerificationError({
        operation: "connect-core",
        cause: new Error("Packaged CLI smoke environment omits NODEX_HOME"),
      });
    }
    const authorityContext = yield* Layer.build(
      coreAuthorityLive({ jitter: false }).pipe(
        Layer.provide(
          Layer.merge(
            coreTransportLive({
              appResourcesPath,
              buildId: "packaged-native-runtime-verification",
              environment,
              isPackaged: true,
              nodexHome,
            }),
            mainShutdownLive,
          ),
        ),
      ),
    ).pipe(
      Effect.mapError(
        (cause) => new PackagedNativeRuntimeVerificationError({ operation: "connect-core", cause }),
      ),
    );
    const sessions = Context.get(authorityContext, CoreSessionAccess);
    const coreContext = yield* Layer.build(
      coreModulesLive.pipe(Layer.provide(Layer.succeed(CoreSessionAccess, sessions))),
    );
    const core = Context.get(coreContext, CoreModules);
    const workspace = yield* makeProjectWorkspace.pipe(Effect.provideService(CoreModules, core));
    return yield* use(workspace, sessions);
  });

const bootstrapPackagedCliProject = (
  temporaryRoot: string,
): Effect.Effect<string, PackagedNativeRuntimeVerificationError, ProjectWorkspace | Scope.Scope> =>
  Effect.gen(function* () {
    const workspace = yield* ProjectWorkspace;
    yield* attempt("create-project-source", () =>
      mkdirSync(join(temporaryRoot, "projects"), { recursive: true }),
    );
    yield* workspace
      .createProject({
        operationId: createOperationId("packaged-smoke.project"),
        payload: {
          projectId: randomUUID(),
          input: { name: "Packaged smoke", sources: [join(temporaryRoot, "projects")] },
        },
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new PackagedNativeRuntimeVerificationError({ operation: "bootstrap-project", cause }),
        ),
      );
    return yield* workspace.listProjects.pipe(
      Effect.mapError(
        (cause) =>
          new PackagedNativeRuntimeVerificationError({ operation: "list-projects", cause }),
      ),
      Effect.flatMap((projects) =>
        attempt("select-bootstrap-project", () => selectPackagedSmokeProjectId(projects)),
      ),
    );
  });

const shutdownPackagedCoreEffect = (
  sessions: CoreSessionAccess["Service"],
  descriptor: string,
): Effect.Effect<void, PackagedNativeRuntimeVerificationError> =>
  Effect.gen(function* () {
    const response = yield* sessions
      .use("shutdown", (client) => client.shutdown(), { replayAfterRecovery: false })
      .pipe(
        Effect.mapError(
          (cause) =>
            new PackagedNativeRuntimeVerificationError({ operation: "shutdown-core", cause }),
        ),
      );
    if (response.status !== "draining") {
      return yield* new PackagedNativeRuntimeVerificationError({
        operation: "shutdown-core",
        cause: new Error(`Packaged Core rejected smoke-test shutdown with ${response.status}`),
      });
    }
    yield* attemptPromise("await-core-exit", () => waitForRuntimeExit(descriptor));
  });

const smokeNativeRuntime = (
  appPath: string,
  expectedCoreSha256: string,
  expectedVersion: string,
): Effect.Effect<void, PackagedNativeRuntimeVerificationError, Scope.Scope> =>
  Effect.acquireUseRelease(
    attempt("create-smoke-directory", () => mkdtempSync("/tmp/ndx-pkg-")),
    (directory) => {
      const environment = restrictedEnvironment(directory);
      const cli = join(appPath, "Contents/Resources/bin/nodex");
      const linkedCliDirectory = join(directory, "cli-bin");
      const linkedCli = join(linkedCliDirectory, "nodex");
      const descriptor = join(environment.NODEX_HOME!, "run/core/core.json");
      return Effect.gen(function* () {
        yield* attempt("prepare-smoke-directory", () => {
          chmodSync(directory, 0o700);
          mkdirSync(environment.TMPDIR!, { mode: 0o700 });
          mkdirSync(linkedCliDirectory, { mode: 0o700 });
          symlinkSync(cli, linkedCli);
        });
        yield* attempt("verify-cli-core-reuse", () => {
          const version = runWithEnvironment(
            linkedCli,
            ["--version"],
            environment,
            "Run packaged nodex through its installed symlink",
          );
          if (version.stdout.trim() !== `nodex ${expectedVersion}`) {
            throw new Error(
              `Packaged nodex version mismatch: ${version.stdout.trim()}, expected nodex ${expectedVersion}`,
            );
          }
          const doctor = runWithEnvironment(
            linkedCli,
            ["--json", "doctor"],
            environment,
            "Run packaged Core doctor through its installed symlink",
          );
          if ((JSON.parse(doctor.stdout) as { ok?: unknown }).ok !== true) {
            throw new Error("Packaged Core doctor did not return a successful envelope");
          }
          const firstCore = readPackagedCoreIdentity(descriptor, expectedCoreSha256);
          const repeatedDoctor = runWithEnvironment(
            linkedCli,
            ["--json", "doctor"],
            environment,
            "Reuse packaged Core doctor",
          );
          if ((JSON.parse(repeatedDoctor.stdout) as { ok?: unknown }).ok !== true) {
            throw new Error("Repeated packaged Core doctor did not return a successful envelope");
          }
          const reusedCore = readPackagedCoreIdentity(descriptor, expectedCoreSha256);
          if (reusedCore.pid !== firstCore.pid || reusedCore.startNonce !== firstCore.startNonce) {
            throw new Error("Compatible packaged CLI selectors did not reuse one Core generation");
          }
        });
        yield* withPackagedProjectWorkspace(
          environment,
          join(appPath, "Contents/Resources"),
          (workspace, sessions) =>
            Effect.gen(function* () {
              const projectId = yield* bootstrapPackagedCliProject(directory).pipe(
                Effect.provideService(ProjectWorkspace, workspace),
              );
              yield* attempt("verify-cli-project", () => {
                const searchSentinel = "packaged-native-cli-ripgrep-sentinel";
                const searchBodyPath = join(directory, "search-smoke.nested.md");
                writeFileSync(searchBodyPath, `${searchSentinel}\n`, {
                  encoding: "utf8",
                  mode: 0o600,
                });
                const pageCreation = runWithEnvironment(
                  linkedCli,
                  [
                    "--json",
                    "--project",
                    projectId,
                    "page",
                    "create",
                    "--parent",
                    "library",
                    "--title",
                    "Packaged CLI search smoke",
                    "--file",
                    searchBodyPath,
                    "--idempotency-key",
                    "packaged-native-runtime-search-smoke",
                  ],
                  environment,
                  "Create packaged CLI search Page",
                );
                const pageEnvelope = JSON.parse(pageCreation.stdout) as {
                  ok?: unknown;
                  result?: { page_id?: unknown };
                };
                const pageId = pageEnvelope.result?.page_id;
                if (pageEnvelope.ok !== true || typeof pageId !== "string" || pageId.length === 0) {
                  throw new Error("Packaged CLI search Page creation returned an invalid envelope");
                }
                const search = runWithEnvironment(
                  linkedCli,
                  ["--project", projectId, "rg", searchSentinel, `@${pageId}`],
                  environment,
                  "Run packaged CLI ripgrep",
                );
                if (!search.stdout.includes(searchSentinel) || !search.stdout.includes(pageId)) {
                  throw new Error("Packaged CLI ripgrep did not return the created Page");
                }
                const service = runWithEnvironment(
                  linkedCli,
                  ["--json", "service", "status"],
                  environment,
                  "Run packaged ServiceManagement status",
                );
                if ((JSON.parse(service.stdout) as { ok?: unknown }).ok !== true) {
                  throw new Error(
                    "Packaged ServiceManagement status did not return a successful envelope",
                  );
                }
              });
              yield* shutdownPackagedCoreEffect(sessions, descriptor);
            }),
        );
      });
    },
    (directory) =>
      Effect.sync(() => {
        const descriptor = join(directory, "profile/run/core/core.json");
        if (!existsSync(descriptor)) removePrivateTemporaryDirectory(directory);
      }),
  );

const smokePreviousStoreMigration = async (
  appPath: string,
  previousStoreFixturePath: string,
): Promise<void> => {
  const sourceRevision = storeFixtureRevision(previousStoreFixturePath);
  const directory = mkdtempSync("/tmp/ndx-store-migration-pkg-");
  const environment = restrictedEnvironment(directory);
  const profile = environment.NODEX_HOME!;
  const descriptor = join(profile, "run/core/core.json");
  const cli = join(appPath, "Contents/Resources/bin/nodex");
  const linkedCliDirectory = join(directory, "cli-bin");
  const linkedCli = join(linkedCliDirectory, "nodex");
  try {
    chmodSync(directory, 0o700);
    mkdirSync(environment.TMPDIR!, { mode: 0o700 });
    mkdirSync(profile, { mode: 0o700 });
    mkdirSync(linkedCliDirectory, { mode: 0o700 });
    copyFileSync(previousStoreFixturePath, join(profile, "nodex.db"));
    symlinkSync(cli, linkedCli);

    const doctor = runWithEnvironment(
      linkedCli,
      ["--json", "doctor"],
      environment,
      `Migrate the v${sourceRevision} Store baseline through the packaged CLI symlink`,
    );
    if ((JSON.parse(doctor.stdout) as { ok?: unknown }).ok !== true) {
      throw new Error("Migrated packaged Core doctor did not return a successful envelope");
    }
    const backupRoot = join(profile, "backups/core-migrations");
    const backups = readdirSync(backupRoot).filter((entry) => !entry.startsWith("."));
    if (backups.length !== 1) {
      throw new Error("Packaged Store migration did not retain one content-addressed backup");
    }
    assertContentAddressedStoreMigrationBackup(join(backupRoot, backups[0]!), {
      sourceRevision,
      targetRevision: currentStoreRevision(descriptor),
    });
    const reopened = runWithEnvironment(
      linkedCli,
      ["--json", "doctor"],
      environment,
      "Reopen the migrated packaged Store",
    );
    if ((JSON.parse(reopened.stdout) as { ok?: unknown }).ok !== true) {
      throw new Error("Reopened packaged Core doctor did not return a successful envelope");
    }
    if (readdirSync(backupRoot).filter((entry) => !entry.startsWith(".")).length !== 1) {
      throw new Error("Packaged Store migration repeated its backup after reopen");
    }
    await waitForRuntimeExit(descriptor);
  } finally {
    if (!existsSync(descriptor)) {
      removePrivateTemporaryDirectory(directory);
    }
  }
};

const smokeBrowserProfileHelper = (appPath: string): void => {
  const directory = mkdtempSync("/tmp/ndx-browser-profile-helper-");
  try {
    const helper = join(appPath, "Contents/Resources/bin/nodex-browser-profile-helper");
    const result = spawnSync(helper, [], {
      cwd: directory,
      encoding: "utf8",
      env: restrictedEnvironment(directory),
      input: JSON.stringify({
        schemaVersion: 1,
        operation: "read-profile",
        source: "chrome",
        profilePath: join(directory, "missing-profile"),
        includeCookies: true,
        includePasswords: false,
        cookieDomainAllowlist: [],
      }),
      timeout: 5_000,
    });
    if (result.error || result.status !== 0) {
      throw new Error(
        `Packaged Browser Profile helper failed to start: ${
          result.error?.message ?? result.stderr.trim()
        }`,
      );
    }
    const response = JSON.parse(result.stdout) as {
      readonly errorCode?: unknown;
      readonly ok?: unknown;
      readonly schemaVersion?: unknown;
    };
    if (
      response.schemaVersion !== 1 ||
      response.ok !== false ||
      response.errorCode !== "data_unavailable"
    ) {
      throw new Error("Packaged Browser Profile helper returned an invalid envelope");
    }
  } finally {
    removePrivateTemporaryDirectory(directory);
  }
};

export const smokeDictationHelper = async (appPath: string): Promise<void> => {
  const helper = join(appPath, "Contents/Resources/bin/nodex-dictation-helper");
  const child = spawn(helper, [], { stdio: ["pipe", "pipe", "pipe"] });
  child.stdout.setEncoding("utf8");
  child.stderr.resume();
  let stdout = "";
  let ready = false;
  let bindingResponse = false;
  let response = false;
  await new Promise<void>((resolveSmoke, rejectSmoke) => {
    const timeout = setTimeout(() => {
      child.kill();
      rejectSmoke(new Error("Packaged dictation helper smoke timed out"));
    }, 5_000);
    const fail = (error: Error): void => {
      clearTimeout(timeout);
      child.kill();
      rejectSmoke(error);
    };
    child.once("error", fail);
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      let newline = stdout.indexOf("\n");
      while (newline >= 0) {
        const line = stdout.slice(0, newline);
        stdout = stdout.slice(newline + 1);
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(line) as Record<string, unknown>;
        } catch {
          fail(new Error("Packaged dictation helper emitted invalid JSON"));
          return;
        }
        if (message.type === "ready") {
          if (message.protocolVersion !== MAC_DICTATION_HELPER_PROTOCOL_VERSION) {
            fail(
              new Error(
                `Packaged dictation helper protocol is ${String(message.protocolVersion)}, expected ${MAC_DICTATION_HELPER_PROTOCOL_VERSION}`,
              ),
            );
            return;
          }
          ready = true;
          child.stdin.write(
            `${JSON.stringify({
              id: "smoke-bindings",
              type: "replaceBindings",
              generation: 1,
              bindings: [],
            })}\n`,
          );
        } else if (
          message.type === "response" &&
          message.id === "smoke-bindings" &&
          message.ok === true &&
          (message.value as Record<string, unknown> | undefined)?.applied === true &&
          (message.value as Record<string, unknown> | undefined)?.generation === 1
        ) {
          bindingResponse = true;
          child.stdin.write(
            `${JSON.stringify({ id: "smoke-capabilities", type: "capabilities" })}\n`,
          );
        } else if (
          message.type === "response" &&
          message.id === "smoke-capabilities" &&
          message.ok === true &&
          typeof (message.value as Record<string, unknown> | undefined)?.inputMonitoring ===
            "boolean" &&
          typeof (message.value as Record<string, unknown> | undefined)?.accessibility === "boolean"
        ) {
          response = true;
          child.stdin.end();
        }
        newline = stdout.indexOf("\n");
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timeout);
      if (code === 0 && ready && bindingResponse && response) resolveSmoke();
      else rejectSmoke(new Error(`Packaged dictation helper smoke exited with code ${code}`));
    });
  });
};

const smokePictureReader = (appPath: string): void => {
  const result = spawnSync(join(appPath, "Contents/Resources/bin/nodex-picture-reader"), [], {
    encoding: "utf8",
    // A property list is not a picture, so the answer needs no recognition models.
    input: `${JSON.stringify({ path: join(appPath, "Contents/Info.plist") })}\n`,
    timeout: 30_000,
  });
  if (result.error || result.status !== 0) {
    throw new Error(
      `Packaged picture reader failed to start: ${result.error?.message ?? result.stderr}`,
    );
  }
  const answer = JSON.parse(result.stdout) as { readonly unreadable?: unknown };
  if (answer.unreadable !== true) {
    throw new Error("Packaged picture reader returned an invalid answer");
  }
};

const runWithEnvironment = (
  command: string,
  arguments_: readonly string[],
  environment: NodeJS.ProcessEnv,
  label: string,
): CommandResult => {
  const result = spawnSync(command, arguments_, {
    cwd: environment.HOME,
    encoding: "utf8",
    env: environment,
    timeout: 120_000,
  });
  if (result.error) throw new Error(`${label} could not complete: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(
      `${label} failed with status ${result.status}: ${(result.stderr || result.stdout).trim()}`,
    );
  }
  return { stderr: result.stderr, stdout: result.stdout };
};

const PACKAGED_APP_STARTUP_TIMEOUT_MS = 60_000;
const PACKAGED_COMPONENT_INSTALL_TIMEOUT_MS = 600_000;
const PACKAGED_APP_TERMINATION_TIMEOUT_MS = 20_000;
const PACKAGED_APP_KILL_TIMEOUT_MS = 5_000;
const MAX_PACKAGED_APP_DIAGNOSTIC_CHARS = 32_768;

interface CapturedProcessOutput {
  stderr: string;
  stdout: string;
}

const captureProcessOutput = (child: ChildProcess): CapturedProcessOutput => {
  const output: CapturedProcessOutput = { stderr: "", stdout: "" };
  const append = (key: keyof CapturedProcessOutput, chunk: Buffer | string): void => {
    output[key] = `${output[key]}${String(chunk)}`.slice(-MAX_PACKAGED_APP_DIAGNOSTIC_CHARS);
  };
  child.stdout?.on("data", (chunk: Buffer | string) => append("stdout", chunk));
  child.stderr?.on("data", (chunk: Buffer | string) => append("stderr", chunk));
  return output;
};

export const readPackagedAppRuntimeLogs = (
  nodexHome: string,
  scope: "backend" | "all" = "all",
): string => {
  const logDirectory = join(nodexHome, "logs");
  if (!existsSync(logDirectory)) return "";
  try {
    return readdirSync(logDirectory)
      .filter(
        (entry) => entry.endsWith(".log") && (scope === "all" || entry.startsWith("backend-")),
      )
      .sort()
      .slice(-4)
      .map((entry) => `== ${entry} ==\n${readFileSync(join(logDirectory, entry), "utf8")}`)
      .join("\n")
      .slice(-MAX_PACKAGED_APP_DIAGNOSTIC_CHARS);
  } catch (error) {
    return `Unable to read packaged app runtime logs: ${String(error)}`;
  }
};

const waitForChildExit = async (child: ChildProcess, timeoutMs: number): Promise<boolean> => {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return await new Promise<boolean>((resolvePromise) => {
    const onExit = (): void => {
      clearTimeout(timer);
      resolvePromise(true);
    };
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolvePromise(false);
    }, timeoutMs);
    child.once("exit", onExit);
  });
};

const waitForPackagedAppReadiness = async (options: {
  readonly child: ChildProcess;
  readonly descriptorPath: string;
  readonly expectedCoreSha256: string;
  readonly nodexHome: string;
  readonly runId: string;
}): Promise<void> => {
  const spawnErrors: Error[] = [];
  const onSpawnError = (error: Error): void => {
    spawnErrors.push(error);
  };
  options.child.once("error", onSpawnError);
  try {
    const deadline = Date.now() + PACKAGED_APP_STARTUP_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const spawnError = spawnErrors[0];
      if (spawnError) {
        throw new Error(`Packaged Nodex.app could not start: ${spawnError.message}`, {
          cause: spawnError,
        });
      }
      if (options.child.exitCode !== null || options.child.signalCode !== null) {
        throw new Error(
          "Packaged Nodex.app exited during startup " +
            `(code ${String(options.child.exitCode)}, signal ${String(options.child.signalCode)})`,
        );
      }
      if (
        options.child.pid &&
        isPackagedAppReady({
          descriptorPath: options.descriptorPath,
          expectedCoreSha256: options.expectedCoreSha256,
          expectedHostPid: options.child.pid,
          nodexHome: options.nodexHome,
          runId: options.runId,
        })
      ) {
        return;
      }
      await delay(50);
    }
    const phase = readIsolatedRunClaim(options.nodexHome)?.phase ?? "unclaimed";
    throw new Error(
      `Packaged Nodex.app did not become ready within ${PACKAGED_APP_STARTUP_TIMEOUT_MS}ms ` +
        `(isolated host phase: ${phase})`,
    );
  } finally {
    options.child.off("error", onSpawnError);
  }
};

export interface PackagedRunProcess {
  readonly pid: number;
  readonly state: string;
  readonly started: string;
  readonly command: string;
}

/** The disposable HOME survives exec and reparenting. Main consumes the lease ID at startup. */
export const readPackagedRunProcesses = (home: string): readonly PackagedRunProcess[] => {
  if (!home.startsWith("/") || /\s/u.test(home)) throw new Error("Invalid packaged run home");
  const result = spawnSync("/bin/ps", ["-axwwE", "-o", "pid=,stat=,lstart=,command="], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 5_000,
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
  });
  if (result.error || result.status !== 0)
    throw new Error("Could not inspect packaged run processes", { cause: result.error });
  const marker = `HOME=${home}`;
  return result.stdout.split("\n").flatMap((line) => {
    if (!line.split(/\s+/).includes(marker)) return [];
    const match = /^\s*(\d+)\s+(\S+)\s+(.{24})\s+(.*)$/.exec(line);
    if (!match) throw new Error("Could not identify a process in the packaged run");
    const [, pid, state, started, invocation] = match;
    if (state!.startsWith("Z")) return [];
    // Keep the process name without flags or inherited environment.
    const command = invocation!.split(/\s+(?:-|[A-Za-z_][A-Za-z0-9_]*=)/, 1)[0]!;
    return [{ pid: Number(pid), state: state!, started: started!, command }];
  });
};

const describePackagedRun = (processes: readonly PackagedRunProcess[]): string =>
  processes.map(({ pid, state, command }) => `${pid} ${state} ${command}`).join("\n");

/** Capture leaks before fallback cleanup so a successful kill cannot turn the gate green. */
export const assertPackagedRunStopped = async (home: string, timeoutMs = 5_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  let survivors = readPackagedRunProcesses(home);
  while (survivors.length > 0 && Date.now() < deadline) {
    await delay(Math.min(50, Math.max(0, deadline - Date.now())));
    survivors = readPackagedRunProcesses(home);
  }
  if (survivors.length === 0) return;
  throw new Error(
    `Packaged Nodex left processes running after shutdown:\n${describePackagedRun(survivors)}`,
  );
};

const killPackagedRunSurvivors = (home: string): void => {
  for (const candidate of readPackagedRunProcesses(home)) {
    const current = readPackagedRunProcesses(home).find(({ pid }) => pid === candidate.pid);
    if (current?.started !== candidate.started || current.command !== candidate.command) continue;
    try {
      process.kill(candidate.pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
};

async function waitForPackagedComponent(
  child: ChildProcess,
  nodexHome: string,
  component: { name: string; manifest: string; activated: (line: string) => boolean },
): Promise<void> {
  const { name, manifest, activated } = component;
  const deadline = Date.now() + PACKAGED_COMPONENT_INSTALL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Packaged Nodex.app exited before activating ${name}`);
    }
    if (existsSync(manifest)) {
      // Component lifecycle events belong to Main, and Core can fill the shared diagnostic tail.
      const activation = readPackagedAppRuntimeLogs(nodexHome, "backend")
        .split("\n")
        .find(activated);
      if (activation) {
        process.stdout.write(`Verified packaged ${name} manifest: ${manifest}\n${activation}\n`);
        return;
      }
    }
    await delay(250);
  }
  throw new Error(`Packaged Nodex.app did not install and activate ${name}: ${manifest}`);
}

const launchAppSmoke = async (
  appPath: string,
  expectedCoreSha256: string,
  { verifyCodexInstall, verifyDesktopToolsInstall }: PackagedNativeRuntimeSmokeOptions,
): Promise<void> => {
  const directory = mkdtempSync("/tmp/ndx-app-");
  const userData = join(directory, "electron-user-data");
  const environment = restrictedEnvironment(directory);
  const executable = join(appPath, "Contents/MacOS/Nodex");
  const nodexHome = environment.NODEX_HOME!;
  const descriptor = join(nodexHome, "run/core/core.json");
  const runId = randomUUID();
  mkdirSync(environment.TMPDIR!, { mode: 0o700 });
  mkdirSync(nodexHome, { mode: 0o700 });
  if (verifyCodexInstall)
    await setAppComponentWanted(
      { home: nodexHome, target: { platform: "darwin", arch: "arm64", isPackaged: true } },
      "codex",
      true,
    );
  const lease = acquireIsolatedRunLease({ nodexHome, runId, supervisorPid: process.pid });
  const child = spawn(executable, [`--user-data-dir=${userData}`], {
    cwd: directory,
    detached: true,
    env: { ...environment, [ISOLATED_RUN_ID_ENV]: runId },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = captureProcessOutput(child);
  let startupError: unknown = null;
  const cleanupErrors: unknown[] = [];
  try {
    await waitForPackagedAppReadiness({
      child,
      descriptorPath: descriptor,
      expectedCoreSha256,
      nodexHome,
      runId,
    });
    if (readCodexHomeReceipt(nodexHome) !== realpathSync(environment.CODEX_HOME!)) {
      throw new Error("Packaged Nodex selected a Codex home outside the disposable run.");
    }
    if (verifyCodexInstall)
      await waitForPackagedComponent(child, nodexHome, {
        name: "Codex",
        manifest: join(
          appComponentRoot(nodexHome, codexDefinition("darwin-arm64")),
          AGENT_RUNTIME_METADATA_FILENAME,
        ),
        activated: (line) =>
          line.includes('"msg":"Component installed"') && line.includes('"component":"codex"'),
      });
    if (verifyDesktopToolsInstall)
      await waitForPackagedComponent(child, nodexHome, {
        name: "Desktop Tools",
        manifest: join(macDesktopToolsComponentBundle(nodexHome), "browser-runtime-manifest.json"),
        activated: (line) => line.includes("Desktop Tools runtime activated"),
      });
  } catch (error) {
    startupError = error;
  }

  let applicationExited = false;
  try {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    applicationExited = await waitForChildExit(child, PACKAGED_APP_TERMINATION_TIMEOUT_MS);
    if (!applicationExited) {
      throw new Error(
        `Packaged Nodex did not exit after SIGTERM:\n${describePackagedRun(readPackagedRunProcesses(directory))}`,
      );
    }
    if (child.exitCode !== 0) {
      throw new Error(`Packaged Nodex exited with ${child.signalCode ?? child.exitCode}`);
    }
  } catch (error) {
    cleanupErrors.push(error);
  }
  if (!applicationExited) {
    child.kill("SIGKILL");
    applicationExited = await waitForChildExit(child, PACKAGED_APP_KILL_TIMEOUT_MS);
  }

  const runtimeLogs = readPackagedAppRuntimeLogs(nodexHome);
  if (
    runtimeLogs.includes("Runtime Scope closed") ||
    output.stderr.includes("Runtime Scope closed")
  ) {
    cleanupErrors.push(new Error("Packaged Nodex reported a runtime closure error during quit"));
  }
  let safeToRemove = false;
  if (applicationExited) {
    const coreCleanup = await cleanupIsolatedCore({ lease, nodexHome, runId });
    safeToRemove = coreCleanup.safeToDeleteRunRoot;
    if (!safeToRemove) {
      cleanupErrors.push(
        new Error(
          `Packaged Core cleanup ended with ${coreCleanup.status}: ` +
            (coreCleanup.reason ?? "no reason reported"),
        ),
      );
    }
  }

  try {
    await assertPackagedRunStopped(directory);
  } catch (error) {
    cleanupErrors.push(error);
    try {
      killPackagedRunSurvivors(directory);
      await assertPackagedRunStopped(directory);
    } catch (fallbackError) {
      cleanupErrors.push(fallbackError);
      safeToRemove = false;
    }
  }

  if (safeToRemove) {
    try {
      removePrivateTemporaryDirectory(directory);
    } catch (error) {
      cleanupErrors.push(error);
    }
  }

  if (startupError || cleanupErrors.length > 0) {
    const diagnostics = [
      startupError instanceof Error ? (startupError.stack ?? startupError.message) : startupError,
      ...cleanupErrors.map((error) => `Cleanup error: ${String(error)}`),
      output.stdout ? `== stdout ==\n${output.stdout}` : "",
      output.stderr ? `== stderr ==\n${output.stderr}` : "",
      runtimeLogs,
      existsSync(directory) ? `Preserved failed packaged smoke Profile: ${directory}` : "",
    ].filter((section): section is string => typeof section === "string" && section.length > 0);
    throw new Error(diagnostics.join("\n\n"), {
      cause: startupError ?? cleanupErrors[0],
    });
  }
};

/** Electron comes with purposes of its own, which name neither Nodex nor what it wants of a person. */
const assertPrivacyPurposes = (files: readonly string[]): void => {
  for (const file of files) {
    for (const { purpose } of Object.values(MAC_PRIVACY_RIGHTS)) {
      const text = run(
        "/usr/bin/plutil",
        ["-extract", purpose, "raw", "-o", "-", file],
        `Read ${purpose} in ${file}`,
      ).stdout;
      if (!text.includes("Nodex")) {
        throw new Error(`${purpose} in ${file} does not say what Nodex wants: ${text.trim()}`);
      }
    }
  }
};

/** Only Nodex-signed code objects belong in this signature and entitlement inventory. */
export const resolveNodexNativeCodeObjects = (
  appPath: string,
  manifest: NativeRuntimeManifest,
): readonly string[] => [
  ...manifest.binaries.map(({ bundlePath }) => join(appPath, "Contents", bundlePath)),
  ...NATIVE_BRIDGES.map((name) =>
    join(appPath, "Contents/Resources", packagedNativeBridgePath(name)),
  ),
];

export function verifyPackagedNativeRuntimeStructure(
  options: PackagedNativeRuntimeStructureOptions,
): PackagedNativeRuntimeIdentity {
  const appPath = resolve(options.appPath);
  verifyPackagedAgentSkills({ appPath });
  const contentsPath = join(appPath, "Contents");
  const manifestPath = join(contentsPath, "Resources/bin/rust-core-runtime.json");
  const manifest = readNativeRuntimeManifest(manifestPath);
  const expectedVersion = options.expectedVersion;
  if (manifest.productVersion !== expectedVersion) {
    throw new Error(
      `Native runtime product version is ${manifest.productVersion}, expected ${expectedVersion}`,
    );
  }
  const infoPlist = join(contentsPath, "Info.plist");
  assertPlistMinimumMacos(infoPlist, manifest.minimumMacOS, "Packaged app");
  const appVersion = run(
    "/usr/bin/plutil",
    ["-extract", "CFBundleShortVersionString", "raw", "-o", "-", infoPlist],
    "Read packaged app version",
  ).stdout.trim();
  if (appVersion !== expectedVersion) {
    throw new Error(`Packaged app version is ${appVersion}, expected ${expectedVersion}`);
  }
  const bundleVersion = run(
    "/usr/bin/plutil",
    ["-extract", "CFBundleVersion", "raw", "-o", "-", infoPlist],
    "Read packaged app bundle version",
  ).stdout.trim();
  if (bundleVersion !== options.expectedBuildVersion) {
    throw new Error(
      `Packaged app bundle version is ${bundleVersion}, expected build version ${options.expectedBuildVersion}`,
    );
  }
  assertPrivacyPurposes([
    infoPlist,
    ...Object.values(MAC_LANGUAGES)
      .flat()
      .map((language) => join(contentsPath, `Resources/${language}.lproj/InfoPlist.strings`)),
  ]);
  if (manifest.targetArch !== options.targetArch) {
    throw new Error(
      `Native runtime manifest is ${manifest.targetArch}, expected ${options.targetArch}`,
    );
  }
  for (const binary of manifest.binaries) {
    const binaryPath = join(contentsPath, ...binary.bundlePath.split("/"));
    assertRegularExecutable(binaryPath);
    const metadata = statSync(binaryPath);
    if (metadata.size !== binary.sourceSize || sha256File(binaryPath) !== binary.sourceSha256) {
      throw new Error(`Native runtime manifest identity mismatch for ${binary.name}`);
    }
    assertMachO(binaryPath, options.targetArch, manifest.minimumMacOS);
  }
  const cliRipgrep = assertRipgrepRuntimePayload(
    join(contentsPath, "Resources/ripgrep-runtime"),
    "darwin-arm64",
    { allowSigned: true },
  );
  assertRegularExecutable(cliRipgrep);
  assertMachOArchitecture(cliRipgrep, options.targetArch);
  assertMachONotNewerThan(cliRipgrep, options.targetArch, manifest.minimumMacOS);
  for (const name of NATIVE_BRIDGES) {
    const bridge = join(contentsPath, "Resources", packagedNativeBridgePath(name));
    assertRegularExecutable(bridge);
    assertMachO(bridge, options.targetArch, manifest.minimumMacOS);
  }
  const nativeBinaryPaths = resolveNodexNativeCodeObjects(appPath, manifest);
  const sparkleCodeObjects = verifySparkleRuntime(appPath, options);
  const resourcesPath = join(contentsPath, "Resources");
  assertMacDesktopToolsDetached(resourcesPath);
  assertMacCodexDetached(resourcesPath);
  const node = assertMacNodeRuntime(resourcesPath);
  assertMachONotNewerThan(node, options.targetArch, manifest.minimumMacOS);
  if (options.verifySignatures) assertMacNodeDeveloperId(node);
  assertPackagedStockNodeLayout(contentsPath);
  const resourcesService = join(contentsPath, "Resources/bin/nodex-service");
  if (existsSync(resourcesService)) {
    throw new Error("ServiceManagement adapter must only exist inside its nested helper app");
  }
  const helperInfo = join(contentsPath, "Helpers/Nodex Service.app/Contents/Info.plist");
  const helperLaunchAgent = join(
    contentsPath,
    "Helpers/Nodex Service.app/Contents/Library/LaunchAgents/app.jyu.nodex.background-service.core.plist",
  );
  if (!statSync(helperInfo).isFile() || !statSync(helperLaunchAgent).isFile()) {
    throw new Error("Packaged ServiceManagement helper bundle is incomplete");
  }
  assertPlistMinimumMacos(helperInfo, manifest.minimumMacOS, "ServiceManagement helper");
  if (options.verifySignatures) {
    verifySignatures(
      appPath,
      [...nativeBinaryPaths, ...sparkleCodeObjects, cliRipgrep],
      options.requireDeveloperId,
    );
    verifyMacCodeObjectEntitlements({
      appPath,
      nativeCodeObjects: [...nativeBinaryPaths, cliRipgrep],
      sparkleCodeObjects,
    });
  }
  if (options.verifyNotarization) {
    run("spctl", ["--assess", "--type", "execute", "--verbose=4", appPath], "Assess notarization");
    run("xcrun", ["stapler", "validate", appPath], "Validate notarization ticket");
  }
  const coreManifest = manifest.binaries.find(({ name }) => name === "nodex-core");
  if (!coreManifest) throw new Error("Native runtime manifest omits nodex-core");
  process.stdout.write(`Verified packaged native runtime structure ${options.targetArch}\n`);
  return {
    appPath,
    coreSha256: coreManifest.sourceSha256,
    expectedVersion,
    targetArch: options.targetArch,
  };
}

const verifyPackagedNativeRuntimeSmoke = (
  options: PackagedNativeRuntimeSmokeOptions,
): Effect.Effect<void, PackagedNativeRuntimeVerificationError, Scope.Scope> =>
  Effect.gen(function* () {
    const identity = yield* attempt("verify-runtime-structure", () =>
      verifyPackagedNativeRuntimeStructure(options),
    );
    yield* attempt("verify-packaged-pty", () => {
      const resources = join(identity.appPath, "Contents/Resources");
      const receipt = runPackagedPtyProbe({
        nodeExecutable: join(resources, macNodeRuntimeExecutable),
        addonPath: join(resources, "agent-runtime/node_modules/node-pty"),
      });
      process.stdout.write(`Packaged PTY: ${JSON.stringify(receipt)}\n`);
    });
    yield* smokeNativeRuntime(identity.appPath, identity.coreSha256, identity.expectedVersion);
    yield* attemptPromise("verify-store-migration", () =>
      smokePreviousStoreMigration(
        identity.appPath,
        resolve(options.previousStoreFixturePath ?? DEFAULT_PREVIOUS_STORE_FIXTURE),
      ),
    );
    yield* attempt("verify-browser-profile-helper", () =>
      smokeBrowserProfileHelper(identity.appPath),
    );
    yield* attemptPromise("verify-dictation-helper", () => smokeDictationHelper(identity.appPath));
    yield* attempt("verify-picture-reader", () => smokePictureReader(identity.appPath));
    if (options.launchApp) {
      yield* attemptPromise("verify-app-launch", () =>
        launchAppSmoke(identity.appPath, identity.coreSha256, options),
      );
    }
    yield* Effect.sync(() => {
      process.stdout.write(`Verified packaged native runtime smoke ${identity.targetArch}\n`);
    });
  });

const readOption = (arguments_: readonly string[], option: string): string | null => {
  const index = arguments_.indexOf(option);
  if (index < 0) return null;
  const value = arguments_[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`Missing value for ${option}`);
  return value;
};

const main = Effect.gen(function* () {
  const options = yield* attempt("parse-arguments", () => {
    const arguments_ = process.argv.slice(2);
    const appPath = readOption(arguments_, "--app-path");
    const targetArch = readOption(arguments_, "--target-arch");
    const expectedVersion = readOption(arguments_, "--expected-version");
    if (!appPath || !expectedVersion || targetArch !== "arm64") {
      throw new Error(
        "usage: verify-native-runtime --app-path <Nodex.app> --target-arch arm64 " +
          "--expected-version <semver> [--expected-build-version <build>] " +
          "[--previous-store-fixture <store-v130.db>] [--verify-signatures] " +
          "[--require-developer-id] [--verify-notarization] " +
          "[--launch-app [--verify-codex-install] [--verify-desktop-tools-install]] " +
          "[--expected-updates disabled|enabled]",
      );
    }
    const requireDeveloperId = arguments_.includes("--require-developer-id");
    const verifyNotarization = arguments_.includes("--verify-notarization");
    const launchApp = arguments_.includes("--launch-app");
    const verifyCodexInstall = arguments_.includes("--verify-codex-install");
    const verifyDesktopToolsInstall = arguments_.includes("--verify-desktop-tools-install");
    if ((verifyCodexInstall || verifyDesktopToolsInstall) && !launchApp) {
      throw new Error("Component install verification requires --launch-app");
    }
    const expectedUpdates = readOption(arguments_, "--expected-updates");
    const expectedBuildVersion =
      readOption(arguments_, "--expected-build-version") ?? expectedVersion;
    if (
      expectedUpdates !== null &&
      expectedUpdates !== "disabled" &&
      expectedUpdates !== "enabled"
    ) {
      throw new Error("--expected-updates must be disabled or enabled");
    }
    return {
      appPath,
      expectedBuildVersion,
      expectedVersion,
      launchApp,
      verifyCodexInstall,
      verifyDesktopToolsInstall,
      previousStoreFixturePath: readOption(arguments_, "--previous-store-fixture") ?? undefined,
      requireDeveloperId,
      targetArch,
      expectedUpdates: expectedUpdates ?? undefined,
      verifyNotarization,
      verifySignatures:
        arguments_.includes("--verify-signatures") || requireDeveloperId || verifyNotarization,
    } satisfies PackagedNativeRuntimeSmokeOptions;
  });
  yield* verifyPackagedNativeRuntimeSmoke(options);
});

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  NodeRuntime.runMain(Effect.scoped(main));
}
