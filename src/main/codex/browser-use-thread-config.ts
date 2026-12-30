import { createHash } from "node:crypto";
import path from "node:path";
import type { HostDesktopTools } from "@nodex/agent-runtime/contracts";
import type { BrowserPluginReconcileResult } from "./browser-plugin-reconciler";
import type { ThreadStartParams } from "@nodex/codex-app-server-protocol/v2/ThreadStartParams";
import type {
  BrowserRuntimeAvailability,
  VerifiedBrowserRuntimeBundle,
} from "./browser-runtime-bundle";
import type {
  BrowserRuntimeBackend,
  BrowserRuntimeUnavailableReason,
} from "../../shared/browser-runtime-metadata";
import { resolveAvailableBrowserUseBackends } from "./browser-use-backends";
import type { ComputerUseRuntimeResult } from "../host-runtime/ComputerUseRuntime";
import {
  desktopToolMarketplaceRoot,
  nodexDesktopToolMarketplaceName,
} from "./bundled-desktop-tool-marketplace";
import {
  BROWSER_SKILL_PATH,
  COMPUTER_USE_SKILL_PATH,
  nodeReplToolOverrides,
} from "./desktop-tool-agent-guidance";
import {
  computerUseNativePipePath,
  windowsComputerUseReplEnvironment,
} from "./computer-use-runtime-config";
import {
  codexReplScratchParent,
  nodeReplServerDefinition,
  windowsReplSystemEnvironment,
  windowsDesktopToolCodexHome,
} from "./desktop-tool-environment";

type BrowserUseThreadConfig = NonNullable<ThreadStartParams["config"]>;

export const buildDesktopToolPluginOverrides = (
  pluginIds: readonly string[],
): BrowserUseThreadConfig =>
  Object.fromEntries(pluginIds.map((id) => [`plugins.${id}.enabled`, false]));

export type BrowserUseThreadConfigResult =
  | {
      message: string;
      reason: BrowserRuntimeUnavailableReason;
      status: "unavailable";
    }
  | {
      config: BrowserUseThreadConfig;
      status: "available";
    };

export interface WindowsDesktopToolServerOptions {
  readonly jobLauncher: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
}
type WindowsReplOptions = WindowsDesktopToolServerOptions & {
  readonly computerUse?: {
    readonly env: NonNullable<ReturnType<typeof windowsComputerUseReplEnvironment>>;
  };
};
type AvailableMacComputerUse = Extract<
  ComputerUseRuntimeResult,
  { status: "available"; platform?: "darwin" }
>;

type BrowserUseThreadConfigBuilderOptions = {
  windows?: WindowsDesktopToolServerOptions;
  /** Models that hear audio. Without one, the REPL neither records nor returns audio. */
  audioModels?: readonly string[];
  availableBackends?: () => readonly BrowserRuntimeBackend[];
  browserRuntime: BrowserRuntimeAvailability;
  computerUsePluginReady?: () => boolean;
  computerUseRuntime?: () => ComputerUseRuntimeResult | null;
  codexHome: string;
  preferredExtensionInstanceId?: string;
  disabledDesktopPluginIds?: readonly string[];
  runtimeStateHome: string;
};

function buildNodeReplServer(
  bundle: VerifiedBrowserRuntimeBundle,
  runtimeStateHome: string,
  codexHome: string,
  availableBackends: readonly BrowserRuntimeBackend[],
  computerUseRuntime: AvailableMacComputerUse | null,
  hostManaged: boolean,
  preferredExtensionInstanceId: string | undefined,
  audioModels: readonly string[],
  windows?: WindowsReplOptions,
): DesktopToolServer {
  const mac = bundle.manifest.targetPlatform === "darwin";
  const marketplacePlatform = windows ? "win32" : undefined;
  const targetPath = windows ? path.win32 : path;
  const availableBackendsValue = availableBackends.join(",");
  // app-server installs local marketplace plugins into versioned directories
  // beneath CODEX_HOME/plugins/cache and exposes skill paths from that cache.
  // Trust only this Profile's materialized source and native installed cache.
  // Other clients' plugins in the shared home do not gain trusted RPC access.
  const installedPluginCache = targetPath.join(
    codexHome,
    "plugins",
    "cache",
    nodexDesktopToolMarketplaceName(runtimeStateHome, marketplacePlatform),
  );
  const trustedCodePaths = [runtimeStateHome, installedPluginCache, bundle.rootPath].join(
    targetPath.delimiter,
  );
  const trustedServices: Record<string, string> = {};
  if (availableBackends.length > 0) {
    trustedServices.browser = bundle.paths.browserPluginService;
  }
  if (windows?.computerUse) {
    trustedServices.sky = "@oai/sky/service";
  } else if (computerUseRuntime && bundle.paths.computerUseRpcService) {
    trustedServices.sky = bundle.paths.computerUseRpcService;
  }
  const env: Record<string, string> = {
    ...(windows ? windowsReplSystemEnvironment(windows.environment) : {}),
    ...windows?.computerUse?.env,
    BROWSER_USE_AVAILABLE_BACKENDS: availableBackendsValue,
    BROWSER_USE_CODEX_APP_BUILD_FLAVOR: windows
      ? nodexDesktopToolMarketplaceName(runtimeStateHome, "win32")
      : bundle.manifest.buildFlavor,
    BROWSER_USE_CODEX_APP_VERSION: bundle.manifest.desktopBuild,
    BROWSER_USE_DISABLE_AMBIENT_NETWORK: "1",
    CODEX_CLI_PATH: bundle.paths.codexCli,
    CODEX_HOME: windows ? windowsDesktopToolCodexHome(runtimeStateHome) : codexHome,
    NODE_REPL_DISABLE_ANALYTICS: "1",
    NODE_REPL_NATIVE_PIPE_CONNECT_TIMEOUT_MS: "1000",
    NODE_REPL_NODE_MODULE_DIRS: bundle.nodeModuleDirs.join(targetPath.delimiter),
    NODE_REPL_NODE_PATH: bundle.paths.node,
    NODE_REPL_TRUSTED_RPC_ENABLED: "1",
    NODE_REPL_TRUSTED_SERVICES: JSON.stringify(trustedServices),
    NODE_REPL_TRUSTED_CODE_PATHS: trustedCodePaths,
  };
  const platform = windows ? "win32" : bundle.manifest.targetPlatform;
  const plugins = targetPath.join(
    desktopToolMarketplaceRoot(runtimeStateHome, marketplacePlatform),
    "plugins",
  );
  const computerUse = Boolean(windows?.computerUse || computerUseRuntime);
  const audio = audioModels.length > 0;
  env.NODE_REPL_ENABLE_AUDIO = audio ? "1" : "0";
  env.SKY_ENABLE_AUDIO = audio && computerUse ? "1" : "0";
  if (audio && computerUse) env.SKY_AUDIO_MODEL_ALLOWLIST = JSON.stringify([...audioModels].sort());
  env.NODE_REPL_TOOL_OVERRIDES = JSON.stringify(
    nodeReplToolOverrides({
      platform,
      inAppBrowser: availableBackends.includes("iab"),
      existingBrowsers: availableBackends.includes("chrome"),
      browserSkillPath:
        availableBackends.length > 0
          ? targetPath.join(plugins, "browser", BROWSER_SKILL_PATH)
          : null,
      computerUseSkillPath: computerUse
        ? targetPath.join(plugins, "computer-use", COMPUTER_USE_SKILL_PATH)
        : null,
      audio,
    }),
  );
  if (computerUseRuntime && !windows) {
    env.NODE_REPL_HOST_SERVICES_PIPE_PATH = computerUseRuntime.hostServicesPipePath;
    env.SKY_CUA_SERVICE_NATIVE_PIPE_PATH = computerUseNativePipePath(runtimeStateHome);
    env.SKY_CUA_SERVICE_PATH = computerUseRuntime.appPath;
  }

  if (mac && hostManaged) {
    // The Runtime sets the real value at spawn. Declaring the key pins it past Codex config.
    env.TMPDIR = "";
  }

  const define = (preference: Readonly<Record<string, string>>) =>
    nodeReplServerDefinition({
      windowsJobLauncher: windows?.jobLauncher,
      codexCliPath: bundle.paths.codexCli,
      env: { ...env, ...preference },
      scratchParent: mac && !hostManaged ? codexReplScratchParent(runtimeStateHome) : undefined,
      nodePath: bundle.paths.node,
      nodeReplPath: bundle.paths.nodeRepl,
    });
  const preferred = availableBackends.includes("chrome") && preferredExtensionInstanceId;
  return {
    definition: define(preferred ? { BROWSER_USE_PREFERRED_EXTENSION_INSTANCE_ID: preferred } : {}),
    get key() {
      const { command, args, env } = define({});
      return createHash("sha256")
        .update(JSON.stringify([command, args, Object.entries(env).sort(byName)]))
        .digest("hex");
    },
  };
}

const byName = ([left]: readonly [string, string], [right]: readonly [string, string]) =>
  left < right ? -1 : 1;

interface DesktopToolServer {
  readonly definition: ReturnType<typeof nodeReplServerDefinition>;
  /**
   * Names what the server can control. Which of the person's browsers it prefers is no part of
   * it, so opening or quitting a browser never starts a running server over.
   */
  readonly key: string;
}

type AvailableDesktopRuntime = {
  status: "available";
  server: DesktopToolServer;
  availableBackends: readonly BrowserRuntimeBackend[];
  computerUseAvailable: boolean;
};
type DesktopRuntimeResult =
  | AvailableDesktopRuntime
  | Extract<BrowserUseThreadConfigResult, { status: "unavailable" }>;

export class BrowserUseThreadConfigBuilder {
  private readonly audioModels: readonly string[];
  private readonly windows: WindowsDesktopToolServerOptions | undefined;
  private readonly availableBackends: () => readonly BrowserRuntimeBackend[];
  private readonly browserRuntime: BrowserRuntimeAvailability;
  private readonly computerUsePluginReady: () => boolean;
  private readonly computerUseRuntime: () => ComputerUseRuntimeResult | null;
  private readonly preferredExtensionInstanceId: string | undefined;
  private readonly codexHome: string;
  private readonly disabledDesktopPluginIds: readonly string[];
  private readonly runtimeStateHome: string;

  constructor(options: BrowserUseThreadConfigBuilderOptions) {
    this.audioModels = options.audioModels ?? [];
    this.windows = options.windows;
    this.preferredExtensionInstanceId = options.preferredExtensionInstanceId;
    const targetPath = this.windows ? path.win32 : path;
    this.availableBackends = options.availableBackends ?? (() => ["iab"]);
    this.browserRuntime = options.browserRuntime;
    this.computerUsePluginReady = options.computerUsePluginReady ?? (() => false);
    this.computerUseRuntime = options.computerUseRuntime ?? (() => null);
    this.codexHome = targetPath.resolve(options.codexHome);
    this.disabledDesktopPluginIds = options.disabledDesktopPluginIds ?? [];
    this.runtimeStateHome = targetPath.resolve(options.runtimeStateHome);
  }

  private resolveRuntime(
    plugins?: Extract<BrowserPluginReconcileResult, { status: "ready" }>,
  ): DesktopRuntimeResult {
    if (this.browserRuntime.status === "unavailable") return this.browserRuntime;

    const windowsTarget = this.browserRuntime.bundle.manifest.targetPlatform === "win32";
    if (windowsTarget && !this.windows)
      return {
        message: "Windows Desktop Tool launch provider is unavailable",
        reason: "platform-verification-failed",
        status: "unavailable",
      };

    let requestedBackends: readonly BrowserRuntimeBackend[];
    try {
      requestedBackends = this.availableBackends();
    } catch (error) {
      return {
        message:
          error instanceof Error
            ? `Browser backend availability failed: ${error.message}`
            : "Browser backend availability failed",
        reason: "backend-unavailable",
        status: "unavailable",
      };
    }
    const availableBackends = resolveAvailableBrowserUseBackends(
      this.browserRuntime.bundle.manifest.supportedBackends,
      plugins?.enabled === false ? [] : requestedBackends,
    );
    const computerUseReady =
      this.computerUsePluginReady() &&
      (!plugins || (plugins.computerUse.status === "ready" && plugins.computerUse.enabled));
    const computerUseRuntime = computerUseReady ? this.computerUseRuntime() : null;
    const availableComputerUseRuntime =
      !windowsTarget &&
      computerUseRuntime?.status === "available" &&
      computerUseRuntime.platform !== "win32"
        ? computerUseRuntime
        : null;
    const windowsComputerUseEnv = windowsComputerUseReplEnvironment(computerUseRuntime);
    const windows =
      windowsTarget && this.windows
        ? {
            ...this.windows,
            computerUse: windowsComputerUseEnv ? { env: windowsComputerUseEnv } : undefined,
          }
        : undefined;
    if (availableBackends.length === 0 && !availableComputerUseRuntime && !windows?.computerUse) {
      return {
        message: "Browser runtime bundle is verified, but no browser backend is available",
        reason: "backend-unavailable",
        status: "unavailable",
      };
    }

    return {
      server: buildNodeReplServer(
        this.browserRuntime.bundle,
        this.runtimeStateHome,
        this.codexHome,
        availableBackends,
        availableComputerUseRuntime,
        plugins !== undefined,
        this.preferredExtensionInstanceId,
        this.audioModels,
        windows,
      ),
      availableBackends,
      computerUseAvailable: availableComputerUseRuntime !== null || !!windows?.computerUse,
      status: "available",
    };
  }

  buildResult({ enablePlugins = true } = {}): BrowserUseThreadConfigResult {
    const runtime = this.resolveRuntime();
    if (runtime.status === "unavailable") return runtime;
    const config: BrowserUseThreadConfig = {
      ...buildDesktopToolPluginOverrides(this.disabledDesktopPluginIds),
      ...Object.fromEntries(
        [
          ["browser", enablePlugins && runtime.availableBackends.length > 0],
          ["chrome", false],
          ["computer-use", enablePlugins && runtime.computerUseAvailable],
        ].map(([name, enabled]) => [
          `plugins.${name}@${nodexDesktopToolMarketplaceName(this.runtimeStateHome, this.windows ? "win32" : undefined)}.enabled`,
          enabled,
        ]),
      ),
      "features.js_repl": false,
      "mcp_servers.node_repl": runtime.server.definition,
    };
    if (
      this.browserRuntime.status === "available" &&
      this.browserRuntime.bundle.manifest.targetPlatform === "darwin"
    ) {
      config["shell_environment_policy.set.BROWSER_USE_AVAILABLE_BACKENDS"] =
        runtime.server.definition.env.BROWSER_USE_AVAILABLE_BACKENDS;
      config["shell_environment_policy.set.NODE_REPL_TRUSTED_CODE_PATHS"] =
        runtime.server.definition.env.NODE_REPL_TRUSTED_CODE_PATHS;
    }
    return { status: "available", config };
  }

  /** Session plugins must use the reconciled materialization, never the sealed source bundle. */
  buildDesktopTools(plugins: BrowserPluginReconcileResult | null): HostDesktopTools | null {
    if (plugins?.status !== "ready") return null;
    const runtime = this.resolveRuntime(plugins);
    if (runtime.status === "unavailable") return null;
    const { definition, key } = runtime.server;
    const { command, args, env } = definition;
    return {
      server: { key, command, args, env },
      pluginRoots: [
        ...(runtime.availableBackends.length > 0
          ? [(this.windows ? path.win32 : path).join(plugins.marketplaceRoot, "plugins", "browser")]
          : []),
        ...(runtime.computerUseAvailable && plugins.computerUse.status === "ready"
          ? [plugins.computerUse.pluginRoot]
          : []),
      ],
    };
  }

  async build(): Promise<BrowserUseThreadConfig | null> {
    const result = this.buildResult();
    return result.status === "available" ? result.config : null;
  }
}
