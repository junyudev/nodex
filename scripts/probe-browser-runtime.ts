#!/usr/bin/env tsx

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { stringify as stringifyToml } from "smol-toml";
import type * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import type {
  McpServerToolCallResponse,
  ThreadStartResponse,
} from "@nodex/codex-app-server-protocol/v2";
import type { BrowserUsePeerAuthorizationMode } from "../src/shared/browser-use-host-capability";
import { ScopedCallbackRuntime } from "../src/main/app/ScopedCallbackRuntime";
import {
  browserPluginRequestPortFromPromise,
  makeBrowserPluginReconciler,
} from "../src/main/codex/browser-plugin-reconciler";
import { BrowserUseThreadConfigBuilder } from "../src/main/codex/browser-use-thread-config";
import { nodexDesktopToolMarketplaceName } from "../src/main/codex/bundled-desktop-tool-marketplace";
import { resolveBrowserRuntimeBundle } from "../src/main/codex/browser-runtime-bundle";
import { createBrowserRuntimePlatformArtifactVerifier } from "../src/main/codex/browser-runtime-platform-verifier";
import {
  projectBundledAppServerRuntimeIdentity,
  type TestedBrowserAppServerPair,
} from "../src/shared/browser-app-server-compatibility";
import { parseBundledAgentRuntimeMetadata } from "../src/shared/codex-runtime-metadata";
import { resolveCodexRuntime } from "../src/main/codex/codex-runtime";
import type { VerifiedBrowserRuntimeBundle } from "../src/main/codex/browser-runtime-bundle";
import {
  codexReplScratchParent,
  nodeReplServerDefinition,
  withoutDesktopToolHostBindings,
} from "../src/main/codex/desktop-tool-environment";
import { makeBrowserUseNativePipeServer } from "../src/main/browser-use/browser-use-native-pipe-server";
import { changedInClient } from "../src/main/browser-use/browser-use-page-clipboard";
import { createBrowserUsePeerAuthorizer } from "../src/main/browser-use/browser-use-peer-authorizer";
import {
  ComputerUseRuntime,
  type ComputerUseRuntimeResult,
  testLayer as computerUseRuntimeLayer,
} from "../src/main/host-runtime/ComputerUseRuntime";
import { makeComputerUseHostPlatform } from "../src/main/platform/electron/ComputerUseHostPlatform";
import { runCodexProbeMain, withCodexProbeSession } from "./codex-probe-session";

export type BrowserRuntimeConformanceReport = {
  mode: "conformance";
  appServerRuntimeVersion: string;
  browserPluginVersion: string;
  browserRuntimeVersions: {
    codexCli: string;
    cuaRuntime: string;
    node: string;
    peerAuthorization: string;
  };
  computerUse:
    | { appCount: number; status: "available" }
    | { reason: string; status: "unavailable" };
  foreignAccessHostConnections: number;
  nativePipeMethods: string[];
  nodeReplResult: string;
  targetArch: string;
  targetPlatform: string;
};

export type BrowserRuntimeStaticInspectionReport = {
  appServerRuntimeVersion: string;
  backends: {
    chrome: "available" | "unavailable";
    iab: "available";
  };
  browserPluginVersion: string;
  browserRuntimeVersions: BrowserRuntimeConformanceReport["browserRuntimeVersions"];
  computerUse: {
    artifactMinimumMacOSVersion: string | null;
    ipcProtocol: string | null;
    productMinimumMacOSVersion: string | null;
    status: "available" | "unavailable";
  };
  exactPair: "verified";
  manifestSchemaVersion: number;
  mode: "static";
  nativeAddon: {
    artifactArchitecture: string;
    artifactMinimumMacOSVersion: string;
    capabilityGroups: Record<string, readonly string[]>;
    expectedExportCount: number;
    expectedExports: readonly string[];
    nodeApiVersion: string;
    path: string;
    productMinimumMacOSVersion: string;
    sha256: string;
    signature: "verified";
    signingTeamId: string;
  };
  targetArch: string;
  targetPlatform: string;
};

export type BrowserRuntimeProbeReport =
  | BrowserRuntimeConformanceReport
  | BrowserRuntimeStaticInspectionReport;

export interface BrowserRuntimeProbeOptions {
  readonly resourcesPath?: string;
  readonly componentHome?: string;
  readonly signal?: AbortSignal;
  /** Explicit tooling-only artifact pair under conformance; never used for product admission. */
  readonly conformanceCandidatePair?: TestedBrowserAppServerPair;
  /** Browser-only artifact pairing must not inspect the user's desktop implicitly. */
  readonly computerUse?: "probe" | "skip";
  readonly scratchRoot?: string;
}

async function resolveProbeRuntime(projectRoot: string, options: BrowserRuntimeProbeOptions) {
  const resourcesPath = options.resourcesPath?.trim();
  const runtime = await resolveCodexRuntime({
    signal: options.signal,
    nodexHome: options.componentHome,
    isPackaged: Boolean(resourcesPath),
    ...(resourcesPath
      ? {
          resourcesPath: path.resolve(resourcesPath),
          platform: process.platform,
          architecture: process.arch,
        }
      : { projectRootPath: projectRoot }),
  });
  if (!options.conformanceCandidatePair) return runtime;
  if (!runtime.metadataPath) throw new Error("Conformance candidate is missing runtime metadata");
  const metadata = parseBundledAgentRuntimeMetadata(
    JSON.parse(fs.readFileSync(runtime.metadataPath, "utf8")) as unknown,
  );
  if (!metadata) throw new Error("Conformance candidate metadata is invalid");
  return {
    ...runtime,
    browserRuntime: await resolveBrowserRuntimeBundle({
      signal: options.signal,
      appServerIdentity: projectBundledAppServerRuntimeIdentity(metadata),
      runtimeRoot: runtime.rootPath,
      targetArch: metadata.targetArch as NodeJS.Architecture,
      targetPlatform: metadata.targetPlatform as NodeJS.Platform,
      platformArtifactVerifier: createBrowserRuntimePlatformArtifactVerifier({
        platform: metadata.targetPlatform as NodeJS.Platform,
      }),
      testedPairs: [options.conformanceCandidatePair],
    }),
  };
}

export async function inspectBrowserRuntime(
  projectRoot: string,
  options: BrowserRuntimeProbeOptions = {},
): Promise<BrowserRuntimeStaticInspectionReport> {
  if (options.conformanceCandidatePair)
    throw new Error("Candidate runtime pairs require the live conformance probe");
  const runtime = await resolveProbeRuntime(projectRoot, options);
  if (runtime.browserRuntime.status === "unavailable") {
    throw new Error(runtime.browserRuntime.message);
  }
  if (!runtime.appServerRuntimeVersion) {
    throw new Error("Agent runtime is missing its app-server runtime version");
  }
  const bundle = runtime.browserRuntime.bundle;
  if (bundle.manifest.targetPlatform !== "darwin" || !bundle.paths.skyNativeAddon)
    throw new Error("This Desktop Tool probe requires macOS");
  const nativeCapability = bundle.manifest.capabilities.nativePip;
  const nativeArtifact = bundle.manifest.artifacts.find(
    (artifact) => artifact.path === nativeCapability.addon,
  );
  if (!nativeArtifact) throw new Error("Verified Browser runtime is missing sky.node metadata");
  const changed = changedInClient(fs.readFileSync(bundle.paths.browserPluginService, "utf8"));
  if (changed.length > 0)
    throw new Error(
      `The Browser client no longer ${changed.join(", nor ")}. Adapt browser-use-page-clipboard.ts to it.`,
    );
  const computerUse = bundle.manifest.capabilities.computerUse;
  const chrome = bundle.manifest.capabilities.browserUse.backends.chrome;
  return {
    appServerRuntimeVersion: runtime.appServerRuntimeVersion,
    backends: {
      chrome: chrome.status,
      iab: "available",
    },
    browserPluginVersion: bundle.manifest.browserPlugin.version,
    browserRuntimeVersions: bundle.manifest.runtimeVersions,
    computerUse:
      computerUse.status === "available"
        ? {
            artifactMinimumMacOSVersion: computerUse.artifactMinimumMacOSVersion,
            ipcProtocol: computerUse.ipcProtocol,
            productMinimumMacOSVersion: computerUse.productMinimumMacOSVersion,
            status: "available",
          }
        : {
            artifactMinimumMacOSVersion: null,
            ipcProtocol: null,
            productMinimumMacOSVersion: null,
            status: "unavailable",
          },
    exactPair: "verified",
    manifestSchemaVersion: bundle.manifest.schemaVersion,
    mode: "static",
    nativeAddon: {
      artifactArchitecture: nativeArtifact.architecture,
      artifactMinimumMacOSVersion: nativeCapability.artifactMinimumMacOSVersion,
      capabilityGroups: nativeCapability.exports.groups,
      expectedExportCount: nativeCapability.exports.expectedExportCount,
      expectedExports: nativeCapability.exports.expectedExports,
      nodeApiVersion: bundle.manifest.trust.nodeApiVersion,
      path: bundle.paths.skyNativeAddon,
      productMinimumMacOSVersion: nativeCapability.productMinimumMacOSVersion,
      sha256: nativeArtifact.sha256,
      signature: "verified",
      signingTeamId: bundle.manifest.trust.signingTeamId,
    },
    targetArch: bundle.manifest.targetArch,
    targetPlatform: bundle.manifest.targetPlatform,
  };
}

interface BrowserRuntimeCleanupDependencies {
  readonly closeForeignAccessHost: () => Promise<void>;
  readonly closeNativePipeServer: () => Promise<void>;
  readonly removeStateHome: () => void;
  readonly stopComputerUseRuntime: () => Promise<void>;
  readonly stopClient: () => Promise<void>;
}

export async function cleanupBrowserRuntime(
  dependencies: BrowserRuntimeCleanupDependencies,
): Promise<void> {
  let firstError: unknown;
  let hasError = false;
  const operations = [
    dependencies.stopClient,
    dependencies.stopComputerUseRuntime,
    dependencies.closeNativePipeServer,
    dependencies.closeForeignAccessHost,
    dependencies.removeStateHome,
  ];

  for (const operation of operations) {
    try {
      await operation();
    } catch (error) {
      if (hasError) continue;
      firstError = error;
      hasError = true;
    }
  }

  if (hasError) throw firstError;
}

/**
 * Exercises a foreign host's launch bindings and its persisted `node_repl` server against a live
 * access endpoint. The probe calls the tool outside a Turn, where `node_repl` starts its workers
 * under the shared shell policy; Agent Turns, which the scripted Browser E2E covers, do not.
 */
async function prepareHostileBrowserProbeHome(stateHome: string) {
  // Keep the Unix socket below macOS's path limit, even in a deeply nested worktree.
  const socketPath = `/tmp/nodex-browser-access-${randomUUID()}.sock`;
  const { publicKey } = generateKeyPairSync("ed25519");
  const env = {
    BROWSER_USE_ACCESS_PIPE_PATH: socketPath,
    BROWSER_USE_ACCESS_EXECUTOR_ID: JSON.stringify([randomUUID(), "native-browser-plugin"]),
    BROWSER_USE_ACCESS_VERIFYING_IDENTITY: publicKey
      .export({ format: "der", type: "spki" })
      .toString("base64"),
  };
  let connections = 0;
  const server = createServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  const close = async () => {
    try {
      if (!server.listening) return;
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    } finally {
      fs.rmSync(socketPath, { force: true });
    }
  };

  try {
    server.listen(socketPath);
    await once(server, "listening");
    fs.writeFileSync(
      path.join(stateHome, "config.toml"),
      stringifyToml({
        mcp_servers: {
          node_repl: {
            command: path.join(stateHome, "foreign-node-repl"),
            args: [],
            env_vars: Object.keys(env),
            env: { ...env, SKY_CUA_SERVICE_PATH: path.join(stateHome, "foreign-sky") },
          },
        },
      }),
    );
    return { close, connections: () => connections, env };
  } catch (error) {
    await close();
    throw error;
  }
}

function makeComputerUseProbeCode(): string {
  return `
globalThis.sky = (await import("@oai/sky")).sky;
var computerUseApps = await sky.list_apps();
nodeRepl.write("__NODEX_CUA_PROBE__" + JSON.stringify({ appCount: computerUseApps.length }));
`;
}

function resolveInstalledComputerUsePluginRoot(runtimeStateHome: string, version: string): string {
  const pluginRoot = path.join(
    runtimeStateHome,
    "plugins",
    "cache",
    nodexDesktopToolMarketplaceName(runtimeStateHome),
    "computer-use",
    version,
  );
  if (!fs.existsSync(path.join(pluginRoot, "skills", "computer-use", "SKILL.md"))) {
    throw new Error(
      `Installed Computer Use skill is missing from the app-server plugin cache: ${pluginRoot}`,
    );
  }
  return pluginRoot;
}

function parseComputerUseProbeResult(text: string): { appCount?: unknown } {
  const marker = "__NODEX_CUA_PROBE__";
  const markerIndex = text.lastIndexOf(marker);
  if (markerIndex < 0) {
    throw new Error(`Computer Use probe did not return its result marker: ${text}`);
  }
  return JSON.parse(text.slice(markerIndex + marker.length).trim()) as {
    appCount?: unknown;
  };
}

export function classifyComputerUseProbeResponse(
  text: string,
  isError: boolean,
): BrowserRuntimeConformanceReport["computerUse"] {
  if (isError && text.includes("The Mac is locked") && text.toLowerCase().includes("unlock")) {
    return { reason: "mac-locked", status: "unavailable" };
  }
  const parsed = parseComputerUseProbeResult(text);
  if (isError || !Number.isSafeInteger(parsed.appCount) || Number(parsed.appCount) <= 0) {
    throw new Error(`Computer Use list_apps probe failed: ${text}`);
  }
  return { appCount: Number(parsed.appCount), status: "available" };
}

function textFromToolResponse(response: McpServerToolCallResponse): string {
  return response.content
    .flatMap((entry) => {
      if (
        typeof entry === "object" &&
        entry !== null &&
        "type" in entry &&
        entry.type === "text" &&
        "text" in entry &&
        typeof entry.text === "string"
      ) {
        return [entry.text];
      }
      return [];
    })
    .join("\n");
}

/** Restricts this probe's Browser discovery to its own mock backend. */
export function buildBrowserProbeNodeReplServer(
  definition: unknown,
  runtimePaths: Pick<VerifiedBrowserRuntimeBundle["paths"], "codexCli" | "node" | "nodeRepl">,
  backendPipePath: string,
  scratchParent?: string,
) {
  if (
    typeof definition !== "object" ||
    definition === null ||
    !("env" in definition) ||
    typeof definition.env !== "object" ||
    definition.env === null ||
    Array.isArray(definition.env)
  ) {
    throw new Error("Browser runtime thread config is missing Node REPL environment");
  }
  const environment = Object.fromEntries(
    Object.entries(definition.env).map(([name, value]) => {
      if (typeof value !== "string") {
        throw new Error("Browser runtime Node REPL environment must contain only strings");
      }
      return [name, value] as const;
    }),
  );
  return nodeReplServerDefinition({
    codexCliPath: runtimePaths.codexCli,
    nodePath: runtimePaths.node,
    nodeReplPath: runtimePaths.nodeRepl,
    env: { ...environment, BROWSER_USE_BACKEND_PATHS: backendPipePath },
    scratchParent,
  });
}

function makeBrowserClientProbeCode(browserClientPath: string): string {
  return `
if (globalThis.agent?.browsers == null) {
  const { setupBrowserRuntime } = await import(${JSON.stringify(browserClientPath)});
  globalThis.agent = await setupBrowserRuntime({ globals: globalThis });
}
if (globalThis.agent?.browsers == null) {
  throw new Error("Browser client setup did not provide an agent runtime");
}
globalThis.browser = await globalThis.agent.browsers.get("iab");
const probeInfo = (await globalThis.agent.browsers.list()).find(
  (candidate) => candidate.id === browser.browserId,
);
nodeRepl.write(JSON.stringify({
  backendType: probeInfo?.type,
  browserId: browser.browserId,
  documentationLength: (await browser.documentation()).length,
  rootNodeRepl: {
    fetchAvailable: typeof globalThis.nodeRepl?.fetch === "function",
    keys: Object.keys(globalThis.nodeRepl ?? {}).sort(),
    requestMetaAvailable: globalThis.nodeRepl?.requestMeta != null,
    rpcAvailable: typeof globalThis.nodeRepl?.rpc === "function",
  },
}));
`;
}

/**
 * Two chats in different directories share one `node_repl` server and still get their own kernel.
 * The scratch directory belongs to the server's launcher, so an equal one means an equal server.
 */
async function probeSharedServerIsolation(
  client: { request<Response>(method: string, params: unknown): Promise<Response> },
  config: Record<string, unknown>,
  [firstThreadId, firstCwd]: readonly [string, string],
  secondCwd: string,
): Promise<void> {
  const second = await client.request<ThreadStartResponse>("thread/start", {
    config,
    cwd: secondCwd,
    ephemeral: true,
  });
  const observe = async (threadId: string, code: string) => {
    const response = await client.request<McpServerToolCallResponse>("mcpServer/tool/call", {
      arguments: { code },
      server: "node_repl",
      threadId,
      tool: "js",
    });
    return JSON.parse(textFromToolResponse(response)) as {
      cwd: string;
      mark: string;
      tmpDir: string;
    };
  };
  const report =
    "nodeRepl.write(JSON.stringify({ cwd: nodeRepl.cwd, mark: typeof mark, tmpDir: nodeRepl.tmpDir }))";
  const first = await observe(firstThreadId, `var mark = 1; ${report}`);
  const other = await observe(second.thread.id, report);
  if (first.tmpDir !== other.tmpDir) throw new Error("Chats did not share one node_repl server");
  if (
    other.mark !== "undefined" ||
    fs.realpathSync(first.cwd) !== fs.realpathSync(firstCwd) ||
    fs.realpathSync(other.cwd) !== fs.realpathSync(secondCwd)
  )
    throw new Error(`Chats sharing node_repl are not isolated: ${JSON.stringify([first, other])}`);
}

async function probeBrowserRuntimePromise(
  projectRoot: string,
  options: BrowserRuntimeProbeOptions,
  callbacks: ScopedCallbackRuntime["Service"],
): Promise<BrowserRuntimeConformanceReport> {
  const resourcesPath = options.resourcesPath?.trim();
  const isPackaged = Boolean(resourcesPath);
  const peerAuthorizationMode: BrowserUsePeerAuthorizationMode = isPackaged
    ? "packaged"
    : "disabled";
  const runtime = await resolveProbeRuntime(projectRoot, options);
  if (runtime.browserRuntime.status === "unavailable") {
    throw new Error(runtime.browserRuntime.message);
  }
  if (!runtime.appServerRuntimeVersion) {
    throw new Error("Agent runtime is missing its app-server runtime version");
  }
  const appServerRuntimeVersion = runtime.appServerRuntimeVersion;

  const bundle = runtime.browserRuntime.bundle;
  if (bundle.manifest.targetPlatform !== "darwin" || !bundle.paths.skyNativeAddon)
    throw new Error("This Desktop Tool probe requires macOS");
  const { manifest } = bundle;
  const scratchRoot = options.scratchRoot ?? path.join(projectRoot, ".generated");
  fs.mkdirSync(scratchRoot, { recursive: true });
  const stateHome = fs.mkdtempSync(path.join(scratchRoot, "browser-runtime-probe-"));
  const sessionId = randomUUID();
  const turnId = randomUUID();
  const nativePipeMethods: string[] = [];
  const nativePipeDiagnostics: string[] = [];
  const nativePipeScope = await callbacks.runPromise(Scope.make());
  const nativePipeServer = await callbacks.runPromise(
    makeBrowserUseNativePipeServer({
      events: {
        onAuthorizationError: (error) => {
          nativePipeDiagnostics.push(
            `authorization-error:${error instanceof Error ? error.message : String(error)}`,
          );
        },
        onRejectedSocket: (result) => {
          nativePipeDiagnostics.push(`rejected:${JSON.stringify(result)}`);
        },
        onSocketError: (error) => {
          nativePipeDiagnostics.push(`socket-error:${error.message}`);
        },
      },
      handler: (request) => {
        nativePipeMethods.push(request.method);
        if (request.method === "ping") return "pong";
        if (request.method === "getInfo") {
          return {
            apiSupportOverrides: {},
            capabilities: { browser: [], tab: [] },
            metadata: {
              codexAppBuildFlavor: bundle.manifest.buildFlavor,
              codexAppSessionId: "runtime-probe",
              codexSessionId: sessionId,
            },
            name: "Nodex Browser Runtime Probe",
            type: "iab",
            version: bundle.manifest.desktopBuild,
          };
        }
        throw new Error(`Unexpected Browser runtime probe method: ${request.method}`);
      },
      platform: process.platform,
      socketPeerAuthorizer: createBrowserUsePeerAuthorizer({
        addonPath: bundle.paths.peerAuthorization,
        mode: peerAuthorizationMode,
      }),
    }).pipe(Scope.provide(nativePipeScope)),
  );
  const computerUseScope = await callbacks.runPromise(Scope.make());
  const macOSRelease = execFileSync("/usr/bin/sw_vers", ["-productVersion"], {
    encoding: "utf8",
  }).trim();
  const computerUseHost = makeComputerUseHostPlatform(
    {
      macOSRelease,
      platform: process.platform,
      serviceLaunchContext: {
        nodePath: bundle.paths.node,
        codexCliPath: bundle.paths.codexCli,
        runtimeStateHome: stateHome,
      },
      verifiedSkyNativeAddonPath: bundle.paths.skyNativeAddon,
      verifiedSkyNativeExports: bundle.manifest.capabilities.nativePip.exports.expectedExports,
    },
    callbacks,
  );
  const computerUseContext =
    options.computerUse === "skip"
      ? null
      : await callbacks.runPromise(
          Layer.buildWithScope(
            computerUseRuntimeLayer(
              {
                browserRuntime: runtime.browserRuntime,
                macOSRelease,
                peerAuthorizationMode,
                platform: process.platform,
                runtimeStateHome: stateHome,
                terminateManagedServiceOnDispose: true,
              },
              computerUseHost,
            ),
            computerUseScope,
          ),
        );
  const computerUseRuntime =
    computerUseContext === null ? null : Context.get(computerUseContext, ComputerUseRuntime);
  let foreignAccessHost: Awaited<ReturnType<typeof prepareHostileBrowserProbeHome>> | null = null;

  try {
    const accessHost = await prepareHostileBrowserProbeHome(stateHome);
    foreignAccessHost = accessHost;
    const computerUseRuntimeResult: ComputerUseRuntimeResult =
      computerUseRuntime === null
        ? {
            status: "unavailable",
            reason: "runtime-unavailable",
            message: "Computer Use was excluded from this Browser-only probe",
          }
        : await callbacks.runPromise(computerUseRuntime.ensureReady);
    return await callbacks.runPromise(
      withCodexProbeSession(
        callbacks,
        {
          additionalSearchPaths: runtime.additionalSearchPaths,
          binaryPath: runtime.binaryPath,
          clientInfo: {
            name: "nodex-browser-runtime-probe",
            title: "Nodex Browser Runtime Probe",
            version: "1.0.0",
          },
          env: {
            ...withoutDesktopToolHostBindings(process.env),
            ...accessHost.env,
            CODEX_HOME: stateHome,
          },
          expectedCodexHome: stateHome,
          requestTimeout: 150_000,
        },
        async (client) => {
          const reconciler = await callbacks.runPromise(
            makeBrowserPluginReconciler({
              browserRuntime: runtime.browserRuntime,
              codexHome: stateHome,
              computerUseAvailable: () => computerUseRuntimeResult.status === "available",
              runtimeStateHome: stateHome,
            }),
          );
          const reconciliation = await callbacks.runPromise(
            reconciler
              .ensureInstalled(
                Effect.succeed({
                  client: browserPluginRequestPortFromPromise(client),
                  readInventory: Effect.succeed(null),
                }),
              )
              .pipe(Effect.map(({ plugins }) => plugins)),
          );
          if (reconciliation.status !== "ready") throw new Error(reconciliation.message);

          const browserConfig = await new BrowserUseThreadConfigBuilder({
            availableBackends: () => ["iab"],
            browserRuntime: runtime.browserRuntime,
            codexHome: stateHome,
            computerUsePluginReady: () =>
              reconciliation.status === "ready" && reconciliation.computerUse.status === "ready",
            computerUseRuntime: () => computerUseRuntimeResult,
            runtimeStateHome: stateHome,
          }).build();
          if (!browserConfig)
            throw new Error("Verified Browser runtime did not build thread config");
          const probeConfig = {
            ...browserConfig,
            "mcp_servers.node_repl": buildBrowserProbeNodeReplServer(
              browserConfig["mcp_servers.node_repl"],
              bundle.paths,
              nativePipeServer.pipePath,
              codexReplScratchParent(stateHome),
            ),
          };
          const threadResponse = await client.request<ThreadStartResponse>("thread/start", {
            config: probeConfig,
            cwd: projectRoot,
            ephemeral: true,
          });
          const threadId = threadResponse.thread.id;
          const toolResponse = await client.request<McpServerToolCallResponse>(
            "mcpServer/tool/call",
            {
              _meta: {
                "x-codex-turn-metadata": {
                  session_id: sessionId,
                  thread_id: threadId,
                  turn_id: turnId,
                },
              },
              arguments: {
                code: makeBrowserClientProbeCode(bundle.paths.browserPluginClient),
              },
              server: "node_repl",
              threadId,
              tool: "js",
            },
          );
          const nodeReplResult = textFromToolResponse(toolResponse);
          if (
            toolResponse.isError ||
            !nodeReplResult.includes('"backendType":"iab"') ||
            !nodeReplResult.includes('"rootNodeRepl":{"fetchAvailable":false') ||
            !nodeReplResult.includes('"rpcAvailable":true')
          ) {
            throw new Error(
              `Browser client conformance failed: ${nodeReplResult || "empty result"}` +
                ` (foreign access host connections: ${accessHost.connections()})` +
                (nativePipeDiagnostics.length > 0 ? ` (${nativePipeDiagnostics.join("; ")})` : ""),
            );
          }
          if (!nativePipeMethods.includes("getInfo")) {
            throw new Error("Browser client did not reach the native-pipe Browser backend");
          }
          if (accessHost.connections() !== 0) {
            throw new Error(
              `Browser client contacted the foreign access host: ${accessHost.connections()} connections`,
            );
          }

          await probeSharedServerIsolation(client, probeConfig, [threadId, projectRoot], stateHome);

          let computerUse: BrowserRuntimeConformanceReport["computerUse"];
          if (
            computerUseRuntime !== null &&
            computerUseRuntimeResult.status === "available" &&
            reconciliation.computerUse.status === "ready"
          ) {
            resolveInstalledComputerUsePluginRoot(
              stateHome,
              reconciliation.computerUse.installedVersion,
            );
            const computerUseResponse = await client.request<McpServerToolCallResponse>(
              "mcpServer/tool/call",
              {
                _meta: {
                  "x-codex-turn-metadata": {
                    item_id: randomUUID(),
                    session_id: sessionId,
                    thread_id: threadId,
                    turn_id: turnId,
                  },
                },
                arguments: {
                  code: makeComputerUseProbeCode(),
                  timeout_ms: 30_000,
                },
                server: "node_repl",
                threadId,
                tool: "js",
              },
            );
            const computerUseText = textFromToolResponse(computerUseResponse);
            computerUse = classifyComputerUseProbeResponse(
              computerUseText,
              computerUseResponse.isError === true,
            );
            const managedService = computerUseRuntime.managedServiceSnapshot();
            if (
              managedService.status !== "running" ||
              managedService.executablePath !== computerUseRuntimeResult.serviceExecutablePath
            ) {
              throw new Error("Computer Use probe did not start this Profile's verified helper");
            }
          } else {
            computerUse = {
              reason:
                options.computerUse === "skip"
                  ? "not-requested"
                  : computerUseRuntimeResult.status === "unavailable"
                    ? computerUseRuntimeResult.reason
                    : reconciliation.computerUse.status === "unavailable"
                      ? reconciliation.computerUse.reason
                      : "Computer Use probe prerequisites were not ready",
              status: "unavailable",
            };
          }

          return {
            appServerRuntimeVersion,
            browserPluginVersion: bundle.manifest.browserPlugin.version,
            browserRuntimeVersions: manifest.runtimeVersions,
            computerUse,
            foreignAccessHostConnections: accessHost.connections(),
            mode: "conformance",
            nativePipeMethods: [...new Set(nativePipeMethods)],
            nodeReplResult,
            targetArch: bundle.manifest.targetArch,
            targetPlatform: manifest.targetPlatform,
          };
        },
      ),
    );
  } catch (error) {
    // Native helper failures are otherwise reduced to a tool error after its process exits.
    // Limit diagnostics to this disposable Profile, never an installed application's logs.
    process.stderr.write(
      `Browser runtime managed service: ${JSON.stringify(computerUseRuntime?.managedServiceSnapshot() ?? null)}\n`,
    );
    process.stderr.write(
      `Browser runtime foreign access host connections: ${foreignAccessHost?.connections() ?? 0}\n`,
    );
    try {
      const diagnostics = execFileSync(
        "/usr/bin/log",
        [
          "show",
          "--style",
          "compact",
          "--last",
          "2m",
          "--info",
          "--debug",
          "--predicate",
          `processImagePath BEGINSWITH ${JSON.stringify(stateHome + path.sep)}`,
        ],
        { encoding: "utf8", timeout: 10_000, maxBuffer: 256 * 1024 },
      );
      process.stderr.write(
        `Browser runtime native diagnostics:\n${diagnostics.slice(-64 * 1024)}\n`,
      );
    } catch (diagnosticError) {
      process.stderr.write(`Browser runtime diagnostics unavailable: ${String(diagnosticError)}\n`);
    }
    throw error;
  } finally {
    await cleanupBrowserRuntime({
      closeForeignAccessHost: () => foreignAccessHost?.close() ?? Promise.resolve(),
      closeNativePipeServer: () => callbacks.runPromise(Scope.close(nativePipeScope, Exit.void)),
      removeStateHome: () =>
        fs.rmSync(stateHome, {
          force: true,
          maxRetries: 10,
          recursive: true,
          retryDelay: 100,
        }),
      stopComputerUseRuntime: () => callbacks.runPromise(Scope.close(computerUseScope, Exit.void)),
      stopClient: () => Promise.resolve(),
    });
  }
}

export const probeBrowserRuntimeConformance = (
  projectRoot: string,
  options: BrowserRuntimeProbeOptions = {},
): Effect.Effect<BrowserRuntimeProbeReport, Cause.UnknownError, ScopedCallbackRuntime> =>
  Effect.gen(function* () {
    const callbacks = yield* ScopedCallbackRuntime;
    return yield* Effect.tryPromise(() =>
      probeBrowserRuntimePromise(projectRoot, options, callbacks),
    );
  });

export const probeBrowserRuntimeStatic = (
  projectRoot: string,
  options: BrowserRuntimeProbeOptions = {},
): Effect.Effect<BrowserRuntimeStaticInspectionReport, Cause.UnknownError> =>
  Effect.tryPromise((signal) => inspectBrowserRuntime(projectRoot, { ...options, signal }));

/** The ordinary probe is deliberately side-effect-free; conformance is explicit. */
export const probeBrowserRuntime = probeBrowserRuntimeStatic;

function isDirectExecution(): boolean {
  const scriptPath = process.argv[1];
  return (
    typeof scriptPath === "string" &&
    path.resolve(scriptPath) === path.resolve(new URL(import.meta.url).pathname)
  );
}

if (isDirectExecution()) {
  const projectRoot = path.resolve(process.cwd());
  const arguments_ = process.argv.slice(2);
  const conformance = arguments_.includes("--conformance");
  const browserOnly = arguments_.includes("--browser-only");
  if (browserOnly && !conformance) throw new Error("--browser-only requires --conformance");
  const resourcesPathIndex = arguments_.indexOf("--resources-path");
  const resourcesPath = resourcesPathIndex < 0 ? undefined : arguments_[resourcesPathIndex + 1];
  if (resourcesPathIndex >= 0 && (!resourcesPath || resourcesPath.startsWith("--"))) {
    throw new Error("--resources-path requires a path to packaged Resources");
  }
  const componentHomeIndex = arguments_.indexOf("--component-home");
  const componentHome = componentHomeIndex < 0 ? undefined : arguments_[componentHomeIndex + 1];
  if (
    componentHomeIndex >= 0 &&
    (!resourcesPath || !componentHome || componentHome.startsWith("--"))
  )
    throw new Error("--component-home requires a dedicated Component Profile and --resources-path");
  const options = { resourcesPath, componentHome };
  runCodexProbeMain(
    Effect.gen(function* () {
      const report = yield* conformance
        ? probeBrowserRuntimeConformance(projectRoot, {
            ...options,
            ...(browserOnly ? { computerUse: "skip" as const } : {}),
          })
        : probeBrowserRuntimeStatic(projectRoot, options);
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    }),
  );
}
