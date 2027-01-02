import { makeModRegistryNode, resolveBundledModRoots } from "../platform/node/ModRegistryNode";
import { loadMacBrowserPeer } from "../platform/electron/MacBrowserPeer";
import { readDefaultBrowserIdentity } from "../platform/electron/SystemDefaultBrowser";
import { HostShellEnvironment } from "../host-runtime/HostShellEnvironment";
import { matchesPinnedCodexAppServerIdentity } from "../codex/codex-runtime";
import { ExecutionNode } from "../../host/ExecutionNodeLive";
import path from "node:path";
import {
  WindowsDesktopTools,
  unsupportedWindowsDesktopTools,
} from "../platform/node/WindowsDesktopTools";
import { SkillFileMutationLane } from "../host-runtime/SkillFileMutationLane";
import { DatabaseNotifierRuntime } from "../host-runtime/DatabaseNotifierRuntime";
import { WebContentsDestructionSubscriptions } from "../platform/electron/WebContentsDestructionSubscriptions";
import { live as workspaceRuntimeLive } from "../../host/WorkspaceRuntimeLive";
import { live as standaloneSkillsLive } from "../platform/node/StandaloneSkillsNode";
import { PluginService, live as pluginServiceLive } from "../codex-application/PluginService";
import { ModDevelopReviews } from "../../host/mods/ModDevelopReviews";
import { ModBackground } from "../../host/mods/ModBackground";
import { ModEngine, modWorkerThread } from "../../host/mods/ModEngine";
import { inspectModMain } from "../../host/mods/ModMainInspection";
import type { ModMessages } from "../../host/mods/ModMessages";
import { live as modMessagesLive } from "../../host/mods/ModMessagesLive";
import { makeModRegistry, ModRegistry } from "../../host/mods/ModRegistry";
import { CoreAuthority } from "../core-runtime/CoreAuthority";
import { getMainLocale } from "../i18n/main-intl";
import { ModStorage } from "../../host/mods/ModStorage";
import { MainApplicationError } from "./MainExit";
import { live as modAuthoringLive } from "../mods/ModAuthoringLive";
import type { ModAuthoring } from "../mods/ModAuthoring";
import { codexComponentAvailability, readCodexComponent } from "../app-components/CodexComponent";
import { PluginManager, live as pluginManagerLive } from "../codex-application/PluginManager";
import { PluginCatalogSource } from "../../host/agent-plugins/PluginCatalogSource";
import { makePluginCatalogCache } from "../../host/agent-plugins/PluginCatalogCache";
import { PluginNativeOperations } from "../codex-application/PluginNativeOperations";
import { ProjectWorkspace } from "../project-application/ProjectWorkspace";
import { AppProtocolRuntime } from "../host-runtime/AppProtocolRuntime";
import { CodexExecutionHostAuthState } from "../codex-runtime/CodexExecutionHostAuthState";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import {
  BrowserApplication,
  BrowserApplicationError,
  live as browserApplicationLive,
} from "../browser-application/BrowserApplication";
import { BrowserProfileHelperPlatform } from "../browser/browser-profile-helper-client";
import { ApplicationSettings } from "../settings/ApplicationSettings";
import { live as systemPromptsLive, SystemPrompts } from "../system-prompts/SystemPrompts";
import { TemporaryAssets } from "../local-store/TemporaryAssets";
import { ChatGptDesktop, live as chatGptDesktopLive } from "../codex-application/ChatGptDesktop";
import { CodexAppServerCapabilities } from "../codex-runtime/CodexAppServerCapabilities";
import {
  CodexWorkspaceRouting,
  live as workspaceRoutingLive,
} from "../codex-runtime/CodexWorkspaceRouting";
import * as CodexSessionTransport from "../platform/node/CodexSessionTransport";
import { openCodexProcessSession } from "../platform/node/CodexProcessExecutionHost";
import {
  CodexAttachments,
  live as codexAttachmentsLive,
} from "../codex-application/CodexAttachments";
import {
  ComposerExternalSuggestions,
  live as composerExternalSuggestionsLive,
} from "../codex-application/ComposerExternalSuggestions";
import {
  ExecutionHostConfiguration,
  ManagedWorktreeConfiguration,
} from "../codex-application/ExecutionHostConfiguration";
import {
  ExecutionHostRuntime,
  ExecutionHostRuntimeError,
} from "../codex-application/ExecutionHostRuntime";
import { ManagedWorktreeRuntime } from "../codex-application/ManagedWorktreeRuntime";
import { CodexGateway } from "../codex-runtime/CodexGateway";
import { CodexRequestScheduler } from "../codex-runtime/CodexRequestScheduler";
import {
  BrowserProfileRuntime,
  BrowserProfileRuntimeError,
  live as browserProfileRuntimeLive,
} from "../host-runtime/BrowserProfileRuntime";
import {
  BrowserSiteStatusRuntime,
  live as browserSiteStatusRuntimeLive,
} from "../host-runtime/BrowserSiteStatusRuntime";
import {
  BrowserUseRuntime,
  BrowserUseRuntimeError,
  live as browserUseRuntimeLive,
} from "../host-runtime/BrowserUseRuntime";
import {
  ComputerUseRuntime,
  live as computerUseRuntimeLive,
} from "../host-runtime/ComputerUseRuntime";
import {
  ChromeControlRuntime,
  live as chromeControlRuntimeLive,
} from "../host-runtime/ChromeControlRuntime";
import {
  DesktopToolRuntime,
  live as desktopToolRuntimeLive,
} from "../host-runtime/DesktopToolRuntime";
import { GitWorkerRuntime } from "../host-runtime/GitWorkerRuntime";
import { WorktreeWorkerRuntime } from "../host-runtime/WorktreeWorkerRuntime";
import { ElectronApp } from "../platform/electron/ElectronApp";
import { live as electronClipboardLive } from "../platform/electron/ElectronClipboard";
import { ElectronDesktop } from "../platform/electron/ElectronDesktop";
import type { ElectronPrivacy } from "../platform/electron/ElectronPrivacy";
import { ElectronSessionHost } from "../platform/electron/ElectronSessionHost";
import * as ElectronNet from "../platform/electron/ElectronNet";
import { ElectronWindowHost } from "../platform/electron/ElectronWindowHost";
import {
  RemoteHostedPipNativePlatform,
  live as remoteHostedPipNativePlatformLive,
} from "../platform/electron/RemoteHostedPipNativePlatform";
import { ScopedCallbackRuntime } from "./ScopedCallbackRuntime";
import { MainConfig } from "./MainConfig";
import { CodexPlatform } from "../../host/ProviderPlatform";
import type { VerifiedBrowserRuntimeBundle } from "../codex/browser-runtime-bundle";
import { AppComponents } from "../app-components/AppComponents";

const workspaceRouting = Layer.unwrap(
  Effect.gen(function* () {
    const codex = yield* CodexPlatform;
    const config = yield* MainConfig;
    const shell = yield* HostShellEnvironment;
    return workspaceRoutingLive({
      get browserRuntime() {
        return codex.desktopTools.browserRuntime;
      },
      // The primary account server has already attempted discovery. Keep routing's own
      // deadline for its authenticated exchange, including when recovery previously failed.
      environment: shell.latest.pipe(
        Effect.map((outcome) =>
          outcome && outcome.status !== "failed" ? outcome.environment : config.environment,
        ),
      ),
    });
  }),
).pipe(Layer.provide(CodexSessionTransport.nodeLive));
const chatGpt = chatGptDesktopLive.pipe(
  Layer.provideMerge(Layer.merge(ElectronNet.live, workspaceRouting)),
);
const plugins = Layer.unwrap(
  Effect.gen(function* () {
    const codex = yield* CodexPlatform;
    const config = yield* MainConfig;
    const components = yield* AppComponents;
    const codexAvailable = Effect.gen(function* () {
      const component = yield* readCodexComponent(components);
      const runtime = yield* codex.ordinaryPackageAfterStartupCheck;
      return codexComponentAvailability(component, runtime).status === "available";
    });
    return pluginManagerLive({
      homeDirectory: config.homeDirectory,
      runtimeStateHome: codex.runtimeStateHome,
      codexAvailable,
      codexAvailabilityChanges: components.changes.pipe(
        Stream.mapEffect(() => codexAvailable),
        Stream.changes,
      ),
      // The effective account home links its plugin directory to the shared Codex home.
      codexHome: codex.accountHome.sharedHome,
    }).pipe(
      Layer.provideMerge(
        modAuthoringLive.pipe(
          Layer.provideMerge(ModDevelopReviews.live),
          Layer.provideMerge(ModStorage.live),
          Layer.provideMerge(
            Layer.effect(
              ModRegistry,
              Effect.gen(function* () {
                const engine = yield* ModEngine;
                return yield* makeModRegistry(config.nodexHome, {
                  ...makeModRegistryNode(
                    config.environment,
                    config.platform,
                    resolveBundledModRoots(config),
                  ),
                  inspectMain: inspectModMain(engine),
                });
              }).pipe(
                Effect.mapError(
                  (cause) =>
                    new MainApplicationError({ phase: "startup", operation: "mods.open", cause }),
                ),
              ),
            ),
          ),
          Layer.provideMerge(
            ModEngine.live({ startThread: modWorkerThread(`${__dirname}/mod-worker.js`) }),
          ),
        ),
      ),
      Layer.provide(
        standaloneSkillsLive({
          codexHome: codex.codexHome,
          environment: config.environment,
          bundledRepoRoot: `${config.resourcesPath}/skills`,
        }),
      ),
    );
  }),
).pipe(
  Layer.provideMerge(pluginServiceLive.pipe(Layer.provideMerge(chatGpt))),
  Layer.provideMerge(SkillFileMutationLane.live),
);
const browserSiteStatus = browserSiteStatusRuntimeLive.pipe(Layer.provideMerge(chatGpt));
const browserApplication = Layer.unwrap(
  Effect.gen(function* () {
    const electron = yield* ElectronApp;
    const userDataPath = yield* electron.userDataPath;
    return browserApplicationLive(userDataPath);
  }),
).pipe(Layer.provideMerge(Layer.merge(browserSiteStatus, electronClipboardLive)));
const browserProfile = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* MainConfig;
    const codex = yield* CodexPlatform;
    const electron = yield* ElectronApp;
    const userDataPath = yield* electron.userDataPath;
    return browserProfileRuntimeLive({
      environment: config.environment,
      homeDirectory: config.homeDirectory,
      isPackaged: config.isPackaged,
      nodexHome: config.nodexHome,
      runtimeStateHome: codex.runtimeStateHome,
      projectRootPath: config.projectRootPath,
      platform: config.platform,
      resourcesPath: config.resourcesPath,
      userDataPath,
    });
  }),
).pipe(Layer.provideMerge(browserApplication));
const chromeControl = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* MainConfig;
    const codex = yield* CodexPlatform;
    const platform = config.platform as NodeJS.Platform;
    const components = yield* AppComponents;
    const activation = codex.desktopTools.browserRuntimeActivation;
    const component = activation?.source === "component" ? activation : undefined;
    const macBrowserPeer = platform === "darwin" ? loadMacBrowserPeer(config) : undefined;
    const windowsComponentChanges =
      platform === "win32" && component && codex.windowsDesktopTools
        ? components.changes.pipe(
            Stream.map(({ components }) => {
              const desktopTools = components.find(({ id }) => id === "desktop-tools");
              if (!desktopTools) return undefined;
              if (!desktopTools.enabled) return null;
              if (
                desktopTools.installation.status === "failed" &&
                desktopTools.installation.retryAt === null
              )
                return null;
              if (desktopTools.installation.status !== "installed") return undefined;
              const runtime = codex.desktopTools.browserRuntime;
              return runtime.status === "available" ? runtime.bundle : null;
            }),
            Stream.filter((bundle) => bundle !== undefined),
          )
        : undefined;
    return chromeControlRuntimeLive({
      architecture: config.arch,
      localAppData: Object.entries(config.environment).find(
        ([key]) => key.toUpperCase() === "LOCALAPPDATA",
      )?.[1],
      get browserRuntime() {
        return codex.desktopTools.browserRuntime;
      },
      windowsBrowserReady: codex.windowsDesktopTools?.ready,
      windowsComponentChanges,
      componentBrowserReady:
        platform !== "win32" &&
        component &&
        codex.desktopTools.browserRuntime.status !== "available"
          ? component.available.pipe(Effect.asVoid)
          : undefined,
      ...(macBrowserPeer
        ? { isBrowserRunning: macBrowserPeer.isBrowserRunning, macBrowserPeer }
        : {}),
      registration: config.chromeHostRegistration ?? { kind: "disabled" },
      windowsInstallationDirectory:
        config.isPackaged && platform === "win32" ? path.dirname(config.resourcesPath) : undefined,
      platform,
      runtimeStateHome: codex.runtimeStateHome,
    }).pipe(
      Layer.provide(
        Layer.succeed(
          WindowsDesktopTools,
          codex.windowsDesktopTools?.native ?? unsupportedWindowsDesktopTools,
        ),
      ),
    );
  }),
);
const browserUse = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* MainConfig;
    const codex = yield* CodexPlatform;
    return browserUseRuntimeLive({
      appVersion: config.appVersion,
      readDefaultBrowserIdentity,
      get browserRuntime() {
        return codex.desktopTools.browserRuntime;
      },
      windows: codex.windowsDesktopTools
        ? {
            ...codex.windowsDesktopTools,
            runtimeStateHome: codex.runtimeStateHome,
          }
        : undefined,
      environment: config.environment,
      isPackaged: config.isPackaged,
      platform: config.platform as NodeJS.Platform,
    });
  }),
).pipe(Layer.provideMerge(Layer.merge(browserProfile, chromeControl)));
const externalSuggestions = composerExternalSuggestionsLive.pipe(Layer.provideMerge(chatGpt));

const computerUse = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* MainConfig;
    const codex = yield* CodexPlatform;
    const electron = yield* ElectronApp;
    const locale = yield* electron.locale;
    return computerUseRuntimeLive({
      windows: codex.windowsDesktopTools
        ? {
            tools: codex.windowsDesktopTools.native,
            environment: config.environment,
            ready: codex.windowsDesktopTools.ready,
          }
        : undefined,
      get browserRuntime() {
        return codex.desktopTools.browserRuntime;
      },
      peerAuthorizationMode: config.isPackaged ? "packaged" : "development",
      platform: config.platform as NodeJS.Platform,
      runtimeConfig: () => ({ locale }),
      runtimeStateHome: codex.runtimeStateHome,
    });
  }),
);
const remoteHostedPipNative = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* MainConfig;
    const codex = yield* CodexPlatform;
    const browserRuntime = codex.desktopTools.browserRuntime;
    const activation = codex.desktopTools.browserRuntimeActivation;
    const addonLocation = (bundle?: VerifiedBrowserRuntimeBundle) => ({
      expectedExports: bundle?.manifest.capabilities.nativePip?.exports.expectedExports ?? [],
      verifiedAddonPath: bundle?.paths.skyNativeAddon ?? null,
    });
    return remoteHostedPipNativePlatformLive({
      ...addonLocation(browserRuntime.status === "available" ? browserRuntime.bundle : undefined),
      activateAddon:
        browserRuntime.status === "unavailable" && activation?.source === "component"
          ? activation.available.pipe(Effect.map(addonLocation))
          : undefined,
      platform: config.platform as NodeJS.Platform,
    });
  }),
);
const desktopTools = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* MainConfig;
    const codex = yield* CodexPlatform;
    const nodeRuntime = yield* ExecutionNode;
    const transport = yield* CodexSessionTransport.CodexSessionTransport;
    return desktopToolRuntimeLive({
      get browserRuntime() {
        return codex.desktopTools.browserRuntime;
      },
      codexDesktopToolsCompatible: () => {
        const installed = codex.package.current;
        return (
          !codex.usesExternalExecutable &&
          installed.status === "available" &&
          matchesPinnedCodexAppServerIdentity(
            installed.package.appServerIdentity,
            config.platform,
            config.arch,
          )
        );
      },
      platform: config.platform,
      windows: codex.windowsDesktopTools
        ? {
            jobLauncher: codex.windowsDesktopTools.coreExecutable,
            ready: codex.windowsDesktopTools.ready,
            environment: config.environment,
          }
        : undefined,
      nodeRuntime,
      isPackaged: config.isPackaged,
      projectRootPath: config.projectRootPath,
      resourcesPath: config.resourcesPath,
      runtimeStateHome: codex.runtimeStateHome,
      codexHome: codex.accountHome.effectiveHome,
      // Provisioning uses local plugin APIs without the provider's model credentials.
      openCodexHome: (home) =>
        openCodexProcessSession("desktop-plugins", {
          binaryPath: home.binaryPath,
          env: { ...config.environment, CODEX_HOME: home.path, CODEX_SQLITE_HOME: home.path },
          args: ["app-server", "-c", 'cli_auth_credentials_store="ephemeral"'],
          expectedCodexHome: home.path,
        }).pipe(
          Effect.provideService(CodexSessionTransport.CodexSessionTransport, transport),
          Effect.map(({ client }) => client),
        ),
    });
  }),
).pipe(
  Layer.provide(CodexSessionTransport.nodeLive),
  Layer.provideMerge(Layer.mergeAll(browserUse, computerUse)),
);

const workspaceRuntime = Layer.unwrap(
  Effect.gen(function* () {
    const rendererLifecycle = yield* WebContentsDestructionSubscriptions;
    const nativeEndpoints = yield* CodexGateway;
    return workspaceRuntimeLive({ workerDirectory: __dirname, rendererLifecycle, nativeEndpoints });
  }),
).pipe(Layer.provide(WebContentsDestructionSubscriptions.live));
const attachments = codexAttachmentsLive.pipe(Layer.provideMerge(workspaceRuntime));

/** What installed Mods do by themselves, and to the messages a person sends. */
const modBackground = modMessagesLive.pipe(
  Layer.provideMerge(
    Layer.unwrap(
      Effect.gen(function* () {
        const registry = yield* ModRegistry;
        const settings = yield* ApplicationSettings;
        const { identity } = yield* CoreAuthority;
        return ModBackground.live({
          registry,
          scopes: settings.pluginScopes ?? Effect.succeed({}),
          spaceId: identity.libraryId,
          language: getMainLocale,
        });
      }),
    ),
  ),
  Layer.provideMerge(plugins),
);

/** Agent Sessions receive installed Mods and Codex-native plugins. */
const pluginCatalog = Layer.effect(
  PluginCatalogSource,
  Effect.gen(function* () {
    const manager = yield* PluginManager;
    return yield* makePluginCatalogCache({
      load: manager.loadCatalog,
      invalidations: manager.catalogInvalidations,
    });
  }),
).pipe(Layer.provideMerge(modBackground));

/** Browser, execution-host, worktree and Git resource families owned by the Main Scope. */
export const live: Layer.Layer<
  | ElectronNet.ElectronNet
  | ChatGptDesktop
  | PluginManager
  | ModRegistry
  | ModBackground
  | ModMessages
  | ModStorage
  | ModDevelopReviews
  | ModAuthoring
  | PluginCatalogSource
  | SystemPrompts
  | SkillFileMutationLane
  | PluginService
  | CodexWorkspaceRouting
  | ComposerExternalSuggestions
  | BrowserSiteStatusRuntime
  | BrowserApplication
  | BrowserProfileRuntime
  | BrowserUseRuntime
  | ComputerUseRuntime
  | RemoteHostedPipNativePlatform
  | ChromeControlRuntime
  | DesktopToolRuntime
  | WorktreeWorkerRuntime
  | ExecutionHostConfiguration
  | ManagedWorktreeConfiguration
  | ExecutionHostRuntime
  | CodexAttachments
  | ManagedWorktreeRuntime
  | GitWorkerRuntime,
  | BrowserApplicationError
  | BrowserProfileRuntimeError
  | BrowserUseRuntimeError
  | ExecutionHostRuntimeError
  | MainApplicationError,
  | CodexGateway
  | CodexRequestScheduler
  | CoreAuthority
  | PluginNativeOperations
  | DatabaseNotifierRuntime
  | ProjectWorkspace
  | AppProtocolRuntime
  | CodexAppServerCapabilities
  | CodexExecutionHostAuthState
  | ApplicationSettings
  | AppComponents
  | TemporaryAssets
  | CodexPlatform
  | ExecutionNode
  | MainConfig
  | HostShellEnvironment
  | ScopedCallbackRuntime
  | ElectronApp
  | ElectronDesktop
  | ElectronPrivacy
  | ElectronSessionHost
  | ElectronWindowHost
  | FileSystem.FileSystem
  | BrowserProfileHelperPlatform
> = Layer.mergeAll(
  chromeControl,
  remoteHostedPipNative,
  desktopTools,
  attachments,
  externalSuggestions,
  systemPromptsLive.pipe(Layer.provideMerge(pluginCatalog)),
);
