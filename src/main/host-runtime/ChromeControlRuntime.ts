import type { ChromeHostRegistration } from "../browser-use/chrome/ChromeHostRegistrationPolicy";
import { hostCapabilities } from "../../shared/host-capabilities";
import { createHash } from "node:crypto";
import { constants as fsConstants, promises as fs } from "node:fs";
import path from "node:path";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import {
  BROWSER_PLUGIN_NODE_MODULE_DIR,
  CHROME_NATIVE_HOST_NAME,
  type BrowserRuntimeUnavailableReason,
} from "../../shared/browser-runtime-metadata";
import type {
  ChromeControlRuntimeSnapshot,
  ChromeControlSettingsAction,
} from "../../shared/chrome-control-settings";
import { ScopedCallbackRuntime } from "../app/ScopedCallbackRuntime";
import { WindowsDesktopTools } from "../platform/node/WindowsDesktopTools";
import {
  createWindowsChromeRegistration,
  windowsChromeStatePath,
  type WindowsChromeRegistrationState,
} from "../browser-use/chrome/WindowsChromeRegistration";
import {
  createWindowsChromeNativeHost,
  matchWindowsChromeHostPublisher,
  WindowsChromeHostRejected,
  releaseWindowsChromeNativeHost,
  windowsChromeFileSecurity,
} from "../browser-use/chrome/WindowsChromeNativeHost";
import { createWindowsChromePipeTransport } from "../browser-use/chrome/WindowsChromePipeTransport";
import {
  createMacChromePipeTransport,
  type MacChromePipeTransportOptions,
} from "../browser-use/chrome/MacChromePipeTransport";
import type { ChromeNativeHostPeerIdentity } from "../browser-use/chrome/ChromeExtensionPipeTransport";
import {
  loadChromeBrowserAuthority,
  type ChromeBrowserAuthority,
} from "../browser-use/chrome/ChromeBrowserFamilyRegistry";
import {
  ChromeExtensionPipeRegistry,
  type ChromeExtensionFocusInput,
  type ChromeExtensionInstanceSnapshot,
  type ChromeExtensionPipeRegistrySnapshot,
} from "../browser-use/chrome/ChromeExtensionPipeRegistry";
import {
  ChromeHostRegistrationInUse,
  installChromeNativeHost,
  readChromeNativeHostIdentity,
  type ChromeNativeHostInstallResult,
} from "../browser-use/chrome/ChromeNativeHostInstaller";
import type { BrowserConnectionInventory } from "../browser-use/chrome/browser-connection-facts";
import type {
  BrowserRuntimeAvailability,
  VerifiedBrowserRuntimeBundle,
} from "../codex/browser-runtime-bundle";
import { createBrowserRuntimePlatformArtifactVerifier } from "../codex/browser-runtime-platform-verifier";
import type { WindowsBrowserRuntimeVerifierPort } from "../codex/browser-runtime-windows-verifier-port";
import { getLogger } from "../logging/logger";

export type {
  ChromeControlRuntimeSnapshot,
  ChromeControlRuntimeStatus,
} from "../../shared/chrome-control-settings";

export interface ChromeControlRuntimeChange {
  readonly connectedInstances: readonly ChromeExtensionInstanceSnapshot[];
  readonly disconnectedInstances: readonly ChromeExtensionInstanceSnapshot[];
  readonly snapshot: ChromeControlRuntimeSnapshot;
}

export class ChromeControlRuntimeError extends Schema.TaggedError<ChromeControlRuntimeError>()(
  "ChromeControlRuntimeError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

export class ChromeControlRuntime extends Context.Service<
  ChromeControlRuntime,
  {
    readonly browserInventory: (refresh: boolean) => Effect.Effect<BrowserConnectionInventory>;
    readonly changes: Stream.Stream<ChromeControlRuntimeChange>;
    readonly focusPresentation: (
      input: ChromeExtensionFocusInput,
    ) => Effect.Effect<void, ChromeControlRuntimeError>;
    readonly isConnectedInstance: (family: string, extensionInstanceId: string) => boolean;
    /** Whether Nodex can control the person's own browsers here. None has to be connected. */
    readonly isSetUp: () => boolean;
    /** Ends once `isSetUp` is known. A runtime that is not installed yet is not waited for. */
    readonly ready: Effect.Effect<void>;
    readonly refresh: Effect.Effect<ChromeControlRuntimeSnapshot, ChromeControlRuntimeError>;
    readonly resolveBrowserIconPath: (
      family: string,
      extensionInstanceId?: string,
    ) => string | null;
    readonly snapshot: () => ChromeControlRuntimeSnapshot;
    readonly updateWindowsRegistration?: (
      action: ChromeControlSettingsAction,
    ) => Effect.Effect<ChromeControlRuntimeSnapshot, ChromeControlRuntimeError>;
  }
>()("nodex/main/host-runtime/ChromeControlRuntime") {}

export interface ChromeControlExtensionRegistryPort {
  readonly focusPresentation: (input: ChromeExtensionFocusInput) => Promise<void>;
  readonly refresh: () => Promise<ChromeExtensionPipeRegistrySnapshot>;
  readonly snapshot: () => ChromeExtensionPipeRegistrySnapshot;
  readonly start: () => Promise<ChromeExtensionPipeRegistrySnapshot>;
  readonly stop: () => void;
  readonly subscribe: (
    listener: (snapshot: ChromeExtensionPipeRegistrySnapshot) => void,
  ) => () => void;
}

export interface ChromeControlRuntimePorts {
  readonly registrationKind: ChromeHostRegistration["kind"];
  readonly authority?: ChromeBrowserAuthority | null;
  readonly isBrowserRunning?: (bundleId: string) => boolean | null;
  readonly browserIconPaths?: ReadonlyMap<string, string>;
  readonly bundleSupported: boolean;
  readonly installNativeHost: () => Promise<ChromeNativeHostInstallResult>;
  readonly makeRegistry: (
    peerIdentity: ChromeNativeHostPeerIdentity,
  ) => ChromeControlExtensionRegistryPort;
  readonly requested: boolean;
  readonly runtimeUnavailableReason: string | null;
  readonly browserRuntimeUnavailableReason?: BrowserRuntimeUnavailableReason;
  readonly windows?: {
    readonly reconcile: (
      action?: ChromeControlSettingsAction,
    ) => Promise<WindowsChromeRegistrationState>;
    readonly makeRegistry: () => ChromeControlExtensionRegistryPort;
    readonly releaseRegistration?: () => Promise<void>;
  };
}

export function resolveChromeNativeHostNodeModuleDirs(
  runtimeRoot: string,
  relativePaths: readonly string[],
): readonly string[] {
  return relativePaths
    .filter((relativePath) => relativePath !== BROWSER_PLUGIN_NODE_MODULE_DIR)
    .map((relativePath) => path.join(runtimeRoot, ...relativePath.split("/")));
}

const EMPTY_REGISTRY_SNAPSHOT: ChromeExtensionPipeRegistrySnapshot = {
  instances: [],
  providerReady: false,
  revision: 0,
};

function boundedReason(error: unknown): string {
  const cause =
    typeof error === "object" && error !== null && "cause" in error
      ? Reflect.get(error, "cause")
      : error;
  const message = cause instanceof Error ? cause.message : String(cause);
  return message.slice(0, 512);
}

function makeSnapshot(input: {
  readonly registrationKind: ChromeHostRegistration["kind"];
  readonly bundleSupported: boolean;
  readonly installFailure: ChromeControlRuntimeError | null;
  readonly nativeHostInstalled: boolean;
  readonly registry: ChromeExtensionPipeRegistrySnapshot;
  readonly registryFailure: string | null;
  readonly requested: boolean;
  readonly runtimeUnavailableReason: string | null;
  readonly browserRuntimeUnavailableReason?: BrowserRuntimeUnavailableReason;
}): ChromeControlRuntimeSnapshot {
  const { browserRuntimeUnavailableReason } = input;
  const unavailableDetails = browserRuntimeUnavailableReason
    ? { browserRuntimeUnavailableReason }
    : {};
  if (input.registrationKind === "disabled") {
    return {
      bundleSupported: input.bundleSupported,
      extensionConnected: false,
      nativeHostInstalled: false,
      providerReady: false,
      reason: "To register with your browsers, launch with vp run dev --register-browser-host.",
      ...unavailableDetails,
      requested: input.requested,
      revision: input.registry.revision,
      status: "registration-disabled",
    };
  }
  const registrationNote =
    input.registrationKind === "development" ? "Registered for this development instance." : null;
  if (!input.bundleSupported) {
    return {
      bundleSupported: false,
      extensionConnected: false,
      nativeHostInstalled: false,
      providerReady: false,
      reason: boundedReason(input.runtimeUnavailableReason ?? "Chrome runtime is unavailable"),
      ...unavailableDetails,
      requested: input.requested,
      revision: input.registry.revision,
      status: "runtime-unavailable",
    };
  }
  const failure = input.registryFailure ?? input.registry.probeFailure;
  if (!input.nativeHostInstalled || failure) {
    return {
      bundleSupported: true,
      extensionConnected: false,
      nativeHostInstalled: input.nativeHostInstalled,
      providerReady: false,
      reason: input.installFailure
        ? boundedReason(input.installFailure)
        : (failure ?? "Chrome native host installation failed"),
      requested: input.requested,
      revision: input.registry.revision,
      status:
        input.installFailure?.cause instanceof ChromeHostRegistrationInUse
          ? "registration-in-use"
          : "faulted",
    };
  }
  if (!input.registry.providerReady) {
    return {
      bundleSupported: true,
      extensionConnected: false,
      nativeHostInstalled: true,
      providerReady: false,
      reason: registrationNote ?? "Waiting for a supported ChatGPT browser extension",
      requested: input.requested,
      revision: input.registry.revision,
      status: "extension-disconnected",
    };
  }
  return {
    bundleSupported: true,
    extensionConnected: true,
    nativeHostInstalled: true,
    providerReady: true,
    reason: registrationNote,
    requested: input.requested,
    revision: input.registry.revision,
    status: "ready",
  };
}

function sameInstance(
  left: ChromeExtensionInstanceSnapshot,
  right: ChromeExtensionInstanceSnapshot,
): boolean {
  return (
    left.extensionId === right.extensionId &&
    left.extensionInstanceId === right.extensionInstanceId &&
    left.family === right.family
  );
}

function diffInstances(
  previous: readonly ChromeExtensionInstanceSnapshot[],
  next: readonly ChromeExtensionInstanceSnapshot[],
): Pick<ChromeControlRuntimeChange, "connectedInstances" | "disconnectedInstances"> {
  return {
    connectedInstances: next.filter(
      (candidate) => !previous.some((existing) => sameInstance(existing, candidate)),
    ),
    disconnectedInstances: previous.filter(
      (candidate) => !next.some((existing) => sameInstance(existing, candidate)),
    ),
  };
}

export const makeChromeControlRuntime = (
  ports: ChromeControlRuntimePorts,
): Effect.Effect<ChromeControlRuntime["Service"], never, Scope.Scope> => {
  if (ports.windows && ports.registrationKind !== "disabled")
    return makeWindowsChromeControlRuntime(ports, ports.windows);
  return Effect.gen(function* () {
    let installFailure: ChromeControlRuntimeError | null = null;
    let nativeHostInstalled = false;
    let registry: ChromeControlExtensionRegistryPort | null = null;
    let registryFailure: string | null = null;

    if (ports.bundleSupported && ports.registrationKind !== "disabled") {
      const installResult = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () => ports.installNativeHost(),
          catch: (cause) =>
            new ChromeControlRuntimeError({ operation: "install-native-host", cause }),
        }),
        (result) =>
          Effect.promise(() => result.releaseRegistration?.() ?? Promise.resolve()).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not restore Chrome registration", cause),
            ),
          ),
      ).pipe(
        Effect.match({
          onFailure: (error) => {
            installFailure = error;
            return null;
          },
          onSuccess: (result) => result,
        }),
      );
      if (installResult) {
        nativeHostInstalled = true;
        registry = ports.makeRegistry(installResult.peerIdentity);
        yield* Effect.tryPromise({
          try: () => registry!.start(),
          catch: (cause) => new ChromeControlRuntimeError({ operation: "start-registry", cause }),
        }).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              registryFailure = boundedReason(error);
            }),
          ),
        );
      }
    }
    yield* Effect.addFinalizer(() => Effect.sync(() => registry?.stop()));

    const registrySnapshot = (): ChromeExtensionPipeRegistrySnapshot =>
      registry?.snapshot() ?? EMPTY_REGISTRY_SNAPSHOT;
    const snapshot = (): ChromeControlRuntimeSnapshot =>
      makeSnapshot({
        bundleSupported: ports.bundleSupported,
        registrationKind: ports.registrationKind,
        installFailure,
        nativeHostInstalled,
        registry: registrySnapshot(),
        registryFailure,
        requested: ports.requested,
        runtimeUnavailableReason: ports.runtimeUnavailableReason,
        browserRuntimeUnavailableReason: ports.browserRuntimeUnavailableReason,
      });

    const rawChanges = registry
      ? Stream.callback<ChromeExtensionPipeRegistrySnapshot>(
          (queue) =>
            Effect.acquireRelease(
              Effect.sync(() => registry!.subscribe((next) => Queue.offerUnsafe(queue, next))),
              (unsubscribe) => Effect.sync(unsubscribe),
            ),
          { bufferSize: 64, strategy: "sliding" },
        )
      : Stream.empty;
    const changes = rawChanges.pipe(
      Stream.mapAccum(registrySnapshot, (previous, next) => {
        const delta = diffInstances(previous.instances, next.instances);
        if (
          delta.connectedInstances.length === 0 &&
          delta.disconnectedInstances.length === 0 &&
          previous.probeFailure === next.probeFailure
        ) {
          return [next, []] as const;
        }
        return [
          next,
          [
            {
              ...delta,
              snapshot: makeSnapshot({
                bundleSupported: ports.bundleSupported,
                registrationKind: ports.registrationKind,
                installFailure,
                nativeHostInstalled,
                registry: next,
                registryFailure,
                requested: ports.requested,
                runtimeUnavailableReason: ports.runtimeUnavailableReason,
              }),
            },
          ],
        ] as const;
      }),
    );

    return ChromeControlRuntime.of({
      browserInventory: (refresh) => readBrowserInventory(ports, snapshot, () => registry, refresh),
      changes,
      focusPresentation: (input) => {
        if (!snapshot().providerReady || !registry) {
          return Effect.fail(
            new ChromeControlRuntimeError({
              operation: "focus-presentation",
              cause: new Error("Chrome provider is unavailable"),
            }),
          );
        }
        return Effect.tryPromise({
          try: () => registry.focusPresentation(input),
          catch: (cause) =>
            new ChromeControlRuntimeError({ operation: "focus-presentation", cause }),
        });
      },
      isConnectedInstance: (family, extensionInstanceId) => {
        if (!snapshot().providerReady || !family || !extensionInstanceId) return false;
        return registrySnapshot().instances.some(
          (instance) =>
            instance.family === family && instance.extensionInstanceId === extensionInstanceId,
        );
      },
      isSetUp: () => nativeHostInstalled,
      ready: Effect.void,
      refresh: registry
        ? Effect.tryPromise({
            try: () => registry!.refresh(),
            catch: (cause) => new ChromeControlRuntimeError({ operation: "refresh", cause }),
          }).pipe(Effect.asVoid, Effect.map(snapshot))
        : Effect.succeed(snapshot()),
      resolveBrowserIconPath: (family, id) => {
        const instance = registrySnapshot().instances.find(
          (candidate) => candidate.family === family && candidate.extensionInstanceId === id,
        );
        if (instance?.application) {
          const appFamily = instance.application.family;
          return ports.browserIconPaths?.get(appFamily) ?? (instance.application.iconPath || null);
        }
        if (id && family === "chrome") return null;
        return ports.browserIconPaths?.get(family) ?? null;
      },
      snapshot,
    });
  });
};

function readBrowserInventory(
  ports: ChromeControlRuntimePorts,
  snapshot: () => ChromeControlRuntimeSnapshot,
  getRegistry: () => ChromeControlExtensionRegistryPort | null,
  refresh: boolean,
): Effect.Effect<BrowserConnectionInventory> {
  return Effect.gen(function* () {
    const registry = getRegistry();
    if (refresh && registry) {
      yield* Effect.tryPromise(() => registry.refresh()).pipe(Effect.ignore);
    }
    const status = snapshot();
    const families = ports.authority?.families ?? [];
    const runningFamilies = new Map<string, boolean>();
    if (refresh && ports.isBrowserRunning) {
      for (const family of families) {
        const running = ports.isBrowserRunning(family.bundleId);
        if (running !== null) runningFamilies.set(family.family, running);
      }
    }
    return {
      families,
      runningFamilies,
      instances: status.providerReady ? (registry?.snapshot().instances ?? []) : [],
      status: status.status,
    };
  });
}

function makeWindowsChromeControlRuntime(
  ports: ChromeControlRuntimePorts,
  windows: NonNullable<ChromeControlRuntimePorts["windows"]>,
): Effect.Effect<ChromeControlRuntime["Service"], never, Scope.Scope> {
  return Effect.gen(function* () {
    const lane = yield* Semaphore.make(1);
    let registry: ChromeControlExtensionRegistryPort | null = null;
    let unsubscribe: (() => void) | undefined;
    let registration: WindowsChromeRegistrationState | null = null;
    let failure: string | null = null;
    let revision = 0;
    let previous = EMPTY_REGISTRY_SNAPSHOT.instances;
    const listeners = new Set<(change: ChromeControlRuntimeChange) => void>();
    const snapshot = (): ChromeControlRuntimeSnapshot => {
      const current = registry?.snapshot() ?? EMPTY_REGISTRY_SNAPSHOT;
      const inUse = registration?.status === "registration-in-use" ? registration : null;
      const disabled = registration?.status === "disabled";
      const usable = registration?.status === "usable" ? registration : null;
      const ready = !failure && usable !== null && current.providerReady;
      return {
        bundleSupported: ports.bundleSupported,
        extensionConnected: ready,
        nativeHostInstalled: usable !== null,
        providerReady: ready,
        reason: failure,
        requested: !disabled,
        revision,
        status: failure
          ? "faulted"
          : inUse
            ? "registration-in-use"
            : disabled
              ? "disabled"
              : ready
                ? "ready"
                : "extension-disconnected",
        windows: {
          owner: inUse?.owner ?? null,
          manifestPaths: inUse?.manifestPaths ?? [],
          takeoverToken: inUse?.takeoverToken ?? null,
          canGiveBack: (usable ?? inUse)?.canGiveBack ?? false,
        },
      };
    };
    const publish = () => {
      const current = registry?.snapshot().instances ?? [];
      const delta = diffInstances(previous, current);
      previous = current;
      revision += 1;
      for (const listener of listeners) listener({ ...delta, snapshot: snapshot() });
    };
    const stopRegistry = () => {
      unsubscribe?.();
      unsubscribe = undefined;
      registry?.stop();
      registry = null;
    };
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        stopRegistry();
        const release = windows.releaseRegistration;
        if (!release) return;
        yield* Effect.tryPromise(release).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not restore Chrome registration", cause),
          ),
        );
      }).pipe(lane.withPermit),
    );

    const reconcile = (action?: ChromeControlSettingsAction) =>
      Effect.tryPromise(async () => {
        if (action?.kind === "disable" || action?.kind === "repair") stopRegistry();
        registration = await windows.reconcile(action);
        failure = null;
        if (registration.status !== "usable") stopRegistry();
        else if (registry) await registry.refresh();
        else {
          registry = windows.makeRegistry();
          await registry.start();
          unsubscribe = registry.subscribe(publish);
        }
        publish();
        return snapshot();
      }).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            stopRegistry();
            getLogger({ component: "chrome-control-runtime" }).warn(
              "Browser control setup failed",
              {
                reason: boundedReason(error),
              },
            );
            failure = "Nodex couldn’t set up browser control.";
            publish();
            return snapshot();
          }),
        ),
        // Registry writes and their recovery receipts must finish before shutdown or the next command.
        Effect.uninterruptible,
        lane.withPermit,
      );
    yield* reconcile();
    return ChromeControlRuntime.of({
      browserInventory: (refresh) => readBrowserInventory(ports, snapshot, () => registry, refresh),
      changes: Stream.callback(
        (queue) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const listener = (change: ChromeControlRuntimeChange) =>
                Queue.offerUnsafe(queue, change);
              listeners.add(listener);
              return listener;
            }),
            (listener) => Effect.sync(() => listeners.delete(listener)),
          ),
        { bufferSize: 64, strategy: "sliding" },
      ),
      focusPresentation: (input) =>
        Effect.tryPromise({
          try: () => {
            if (!registry || !snapshot().providerReady)
              throw new Error("Browser control is unavailable");
            return registry.focusPresentation(input);
          },
          catch: (cause) =>
            new ChromeControlRuntimeError({ operation: "focus-presentation", cause }),
        }),
      isConnectedInstance: (family, extensionInstanceId) =>
        snapshot().providerReady &&
        (registry
          ?.snapshot()
          .instances.some(
            (instance) =>
              instance.family === family && instance.extensionInstanceId === extensionInstanceId,
          ) ??
          false),
      isSetUp: () => !failure && registration?.status === "usable",
      ready: Effect.void,
      refresh: reconcile(),
      updateWindowsRegistration: reconcile,
      resolveBrowserIconPath: (family) => ports.browserIconPaths?.get(family) ?? null,
      snapshot,
    });
  });
}

export interface ChromeControlRuntimeOptions {
  readonly browserRuntime: BrowserRuntimeAvailability;
  readonly windowsBrowserReady?: Effect.Effect<void>;
  readonly componentBrowserReady?: Effect.Effect<void>;
  /** Verified Windows pins eligible for Chrome registration. Null retires the current pin. */
  readonly windowsComponentChanges?: Stream.Stream<VerifiedBrowserRuntimeBundle | null>;
  readonly registration: ChromeHostRegistration;
  readonly platform: NodeJS.Platform;
  readonly architecture?: string;
  readonly isBrowserRunning?: ChromeControlRuntimePorts["isBrowserRunning"];
  readonly macBrowserPeer?: {
    readonly addonPath: string;
    readonly bridgeScriptPath: string;
    readonly verifyHostPeer: MacChromePipeTransportOptions["verifyHostPeer"];
  };
  readonly localAppData?: string;
  readonly runtimeStateHome: string;
  readonly windowsInstallationDirectory?: string;
}

function windowsRegistration(
  options: ChromeControlRuntimeOptions,
  policy: Exclude<ChromeHostRegistration, { kind: "disabled" }>,
) {
  return Effect.gen(function* () {
    const native = yield* WindowsDesktopTools;
    const callbacks = yield* ScopedCallbackRuntime;
    const statePath = windowsChromeStatePath(options.runtimeStateHome);
    const security = windowsChromeFileSecurity((candidate) =>
      callbacks.runPromise(native.inspectPath(candidate)),
    );
    const localAppData =
      options.localAppData ?? path.join(policy.homeDirectory, "AppData", "Local");
    const registration = createWindowsChromeRegistration({
      statePath,
      host: CHROME_NATIVE_HOST_NAME,
      installationDirectory: options.windowsInstallationDirectory,
      browsers: ["chrome", "edge"],
      security,
      releaseResources: () =>
        releaseWindowsChromeNativeHost({
          localAppData,
          runtimeStateHome: options.runtimeStateHome,
          host: CHROME_NATIVE_HOST_NAME,
          security,
        }),
      registry: {
        readRegistration: (key) => callbacks.runPromise(native.readRegistration(key)),
        writeRegistration: (key, expected, manifest) =>
          callbacks.runPromise(native.writeRegistration(key, expected, manifest)),
        restoreRegistration: (key, receipt) =>
          callbacks.runPromise(native.restoreRegistration(key, receipt)),
      },
    });
    return { callbacks, localAppData, native, registration, security, statePath };
  });
}

async function verifyAttestedIconPaths(
  bundle: VerifiedBrowserRuntimeBundle,
  authority: ChromeBrowserAuthority,
): Promise<ReadonlyMap<string, string>> {
  const chrome = bundle.manifest.capabilities.browserUse.backends.chrome;
  if (chrome.status !== "available") return new Map();
  const result = new Map<string, string>();
  for (const family of authority.families) {
    if (!family.browserIconAssetPath) continue;
    const artifactRelativePath = `${chrome.plugin.root}/${family.browserIconAssetPath}`;
    const artifact = bundle.manifest.artifacts.find(
      (candidate) => candidate.path === artifactRelativePath && candidate.kind === "data",
    );
    if (!artifact) continue;
    const artifactPath = path.join(bundle.rootPath, ...artifact.path.split("/"));
    const handle = await fs.open(artifactPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    try {
      const stats = await handle.stat();
      if (!stats.isFile() || stats.size !== artifact.size) continue;
      const bytes = await handle.readFile();
      if (createHash("sha256").update(bytes).digest("hex") !== artifact.sha256) continue;
      result.set(family.family, artifactPath);
    } finally {
      await handle.close();
    }
  }
  return result;
}

const chromeControlLayer = (
  options: ChromeControlRuntimeOptions,
): Layer.Layer<ChromeControlRuntime, never, WindowsDesktopTools | ScopedCallbackRuntime> =>
  Layer.effect(
    ChromeControlRuntime,
    Effect.gen(function* () {
      const logger = getLogger({ component: "chrome-control-runtime" });
      const runtime = options.browserRuntime;
      const bundle = runtime.status === "available" ? runtime.bundle : null;
      const chromeCapability = bundle?.manifest.capabilities.browserUse.backends.chrome ?? null;
      const platformSupported = hostCapabilities(options.platform, options.architecture, {
        browserReady: options.windowsBrowserReady !== undefined && bundle !== null,
      }).browserControl;
      const descriptorArtifact =
        bundle && chromeCapability?.status === "available"
          ? bundle.manifest.artifacts.find(
              (artifact) => artifact.path === chromeCapability.familyDescriptor,
            )
          : null;
      const authorityResult =
        platformSupported &&
        bundle &&
        chromeCapability?.status === "available" &&
        bundle.paths.chromeFamilyDescriptor &&
        descriptorArtifact
          ? yield* Effect.tryPromise(() =>
              loadChromeBrowserAuthority({
                descriptorPath: bundle.paths.chromeFamilyDescriptor!,
                expectedExtensionIds: chromeCapability.extensionIds,
                expectedHostName: chromeCapability.nativeHost.hostName,
                expectedSha256: descriptorArtifact.sha256,
                expectedSize: descriptorArtifact.size,
                platform: options.platform,
              }),
            ).pipe(
              Effect.match({
                onFailure: (error) => ({ error: boundedReason(error), value: null }),
                onSuccess: (value) => ({ error: null, value }),
              }),
            )
          : { error: null, value: null };
      const authority = authorityResult.value;
      const peerTransportAvailable =
        options.platform !== "darwin" || options.macBrowserPeer !== undefined;
      const bundleSupported =
        platformSupported &&
        bundle !== null &&
        chromeCapability?.status === "available" &&
        authority !== null &&
        peerTransportAvailable;
      const requested = platformSupported && chromeCapability?.status === "available";
      const browserIconPaths =
        bundleSupported && bundle && authority
          ? yield* Effect.tryPromise(() => verifyAttestedIconPaths(bundle, authority)).pipe(
              Effect.orElseSucceed(() => new Map<string, string>()),
            )
          : new Map<string, string>();

      const installNativeHost = async (): Promise<ChromeNativeHostInstallResult> => {
        if (!bundleSupported || !bundle || chromeCapability?.status !== "available" || !authority) {
          throw new Error("Chrome native host is unavailable on this runtime");
        }
        const registration = options.registration;
        if (registration.kind === "disabled") throw new Error("Chrome registration is disabled");
        const nativeHostPath = bundle.paths.chromeNativeHost;
        if (!nativeHostPath) throw new Error("Verified Chrome native host path is unavailable");
        const nativeHostArtifact = bundle.manifest.artifacts.find(
          (artifact) => artifact.path === chromeCapability.nativeHost.path,
        );
        if (!nativeHostArtifact) {
          throw new Error("Verified Chrome native host artifact is unavailable");
        }
        const verifier = createBrowserRuntimePlatformArtifactVerifier({
          platform: options.platform,
        });
        if (
          bundle.manifest.targetPlatform !== "darwin" ||
          !bundle.manifest.trust.chromeSigningTeamId
        ) {
          throw new Error("The macOS native host signing policy is unavailable");
        }
        const result = await installChromeNativeHost({
          authority,
          channel:
            bundle.manifest.buildFlavor === "production"
              ? "prod"
              : bundle.manifest.buildFlavor === "internal"
                ? "internal"
                : "dev",
          expectedNativeHost: {
            sha256: nativeHostArtifact.sha256,
            signingTeamId: bundle.manifest.trust.chromeSigningTeamId,
            size: nativeHostArtifact.size,
          },
          homeDirectory: registration.homeDirectory,
          temporaryRegistration: registration.kind === "development",
          runtimePaths: {
            browserClientPath: bundle.paths.browserPluginClient,
            browserServicePath: bundle.paths.browserPluginService,
            codexCliPath: bundle.paths.codexCli,
            nativeHostPath,
            nodePath: bundle.paths.node,
            nodeModuleDirs: resolveChromeNativeHostNodeModuleDirs(
              bundle.rootPath,
              bundle.manifest.browserPlugin.nodeModuleDirs,
            ),
            nodeReplPath: bundle.paths.nodeRepl,
            resourcesPath: bundle.rootPath,
          },
          runtimeStateHome: options.runtimeStateHome,
          runtimeVersion: chromeCapability.plugin.version,
          verifyNativeHost: async (candidatePath) => {
            const failure = await verifier({
              artifact: nativeHostArtifact,
              artifactPath: candidatePath,
              manifest: bundle.manifest,
            });
            if (failure) throw new Error(failure);
            return readChromeNativeHostIdentity(candidatePath);
          },
        });
        if (result.blockedManifestPaths.length > 0) {
          logger.warn("Chrome native host registration is in use for some browsers", {
            blockedManifestPaths: result.blockedManifestPaths,
          });
        }
        return result;
      };

      const runtimeUnavailableReason =
        runtime.status === "unavailable"
          ? runtime.message
          : !platformSupported
            ? "Existing browser control is unavailable on this platform"
            : chromeCapability?.status === "unavailable"
              ? chromeCapability.reason
              : authorityResult.error
                ? `Chrome runtime descriptor was rejected: ${authorityResult.error}`
                : "Chrome runtime bundle is unsupported";
      const manifest = bundle?.manifest;
      const registrationPolicy = options.registration;
      const windows =
        options.platform === "win32" &&
        (registrationPolicy.kind === "production" || registrationPolicy.kind === "development") &&
        bundleSupported &&
        bundle &&
        manifest?.targetPlatform === "win32" &&
        chromeCapability?.status === "available" &&
        authority
          ? yield* Effect.gen(function* () {
              const artifact = bundle.manifest.artifacts.find(
                ({ path }) => path === chromeCapability.nativeHost.path,
              );
              const nativeHostPath = bundle.paths.chromeNativeHost;
              if (!artifact || !nativeHostPath) return undefined;
              const policy = Object.hasOwn(manifest.trust.pe, artifact.path)
                ? manifest.trust.pe[artifact.path]
                : undefined;
              if (!policy) return undefined;
              const browsers = authority.families.flatMap(({ windows }) =>
                windows?.registrationBrowser ? [windows.registrationBrowser] : [],
              );
              if (!browsers.includes("chrome") || !browsers.includes("edge")) return undefined;
              const { callbacks, localAppData, native, registration, security, statePath } =
                yield* windowsRegistration(options, registrationPolicy);
              const verifyAuthenticode: WindowsBrowserRuntimeVerifierPort["verifyAuthenticode"] =
                async (candidate, publisher, signal) =>
                  matchWindowsChromeHostPublisher(
                    await callbacks.runPromise(native.verifyAuthenticode(candidate), { signal }),
                    publisher,
                  );
              const verifyForeignHost = async (candidate: string, signal?: AbortSignal) => {
                await security.verify(candidate);
                const signature = await verifyAuthenticode(candidate, policy.publisher, signal);
                if (!signature.ok) throw new WindowsChromeHostRejected(signature.reason);
              };
              const verifier = createBrowserRuntimePlatformArtifactVerifier({
                platform: "win32",
                windowsVerifier: {
                  verifyClosurePaths: async () => ({
                    ok: false,
                    reason: "Expected a single native host executable",
                  }),
                  verifyAuthenticode,
                },
              });
              const installer = createWindowsChromeNativeHost({
                authority,
                channel:
                  bundle.manifest.buildFlavor === "production"
                    ? "prod"
                    : bundle.manifest.buildFlavor === "internal"
                      ? "internal"
                      : "dev",
                expectedNativeHost: artifact,
                localAppData,
                runtimeStateHome: options.runtimeStateHome,
                statePath,
                runtimeVersion: chromeCapability.plugin.version,
                runtimePaths: {
                  browserClientPath: bundle.paths.browserPluginClient,
                  browserServicePath: bundle.paths.browserPluginService,
                  codexCliPath: bundle.paths.codexCli,
                  nativeHostPath,
                  nodePath: bundle.paths.node,
                  nodeModuleDirs: resolveChromeNativeHostNodeModuleDirs(
                    bundle.rootPath,
                    bundle.manifest.browserPlugin.nodeModuleDirs,
                  ),
                  nodeReplPath: bundle.paths.nodeRepl,
                  resourcesPath: bundle.rootPath,
                },
                security,
                verifyPlatformArtifact: async (candidate) => {
                  const failure = await verifier({
                    artifact,
                    artifactPath: candidate,
                    manifest: bundle.manifest,
                  });
                  if (failure) throw new Error(failure);
                },
              });
              const transport = createWindowsChromePipeTransport({
                callbacks,
                native,
                nativeHostPath: installer.nativeHostPath,
                verifyForeignHost,
                verifyHost: installer.verify,
              });
              let published = false;
              return {
                releaseRegistration:
                  registrationPolicy.kind === "development" ? registration.release : undefined,
                reconcile: async (action?: ChromeControlSettingsAction) => {
                  const state = await registration.reconcile(
                    {
                      verifyForeignHost,
                      prepare: async (target, repair) => {
                        if (repair || !published) await installer.install(target);
                        else await installer.checkInstallation(target);
                        return async (sharedHostPaths) => {
                          if (repair || !published) await installer.publish(sharedHostPaths);
                          published = true;
                        };
                      },
                    },
                    action,
                  );
                  if (state.status !== "usable") published = false;
                  return state;
                },
                makeRegistry: () =>
                  new ChromeExtensionPipeRegistry({
                    authority,
                    transport,
                    requestTimeoutMs: 4000,
                    onDiagnostic: (diagnostic) =>
                      logger.warn("Chrome provider diagnostic", diagnostic),
                  }),
              };
            })
          : undefined;

      return yield* makeChromeControlRuntime({
        authority,
        isBrowserRunning: options.isBrowserRunning,
        browserIconPaths,
        bundleSupported:
          bundleSupported &&
          (options.platform !== "win32" ||
            registrationPolicy.kind === "disabled" ||
            windows !== undefined),
        windows,
        installNativeHost,
        registrationKind: options.registration.kind,
        makeRegistry: (peerIdentity) => {
          if (!authority || !bundle) throw new Error("Chrome authority is unavailable");
          if (options.platform !== "darwin" || !options.macBrowserPeer) {
            throw new Error("Chrome peer transport is unavailable");
          }
          return new ChromeExtensionPipeRegistry({
            authority,
            transport: createMacChromePipeTransport({
              addonPath: options.macBrowserPeer.addonPath,
              bridgeScriptPath: options.macBrowserPeer.bridgeScriptPath,
              expectedPeerIdentity: peerIdentity,
              nodePath: bundle.paths.node,
              verifyHostPeer: options.macBrowserPeer.verifyHostPeer,
            }),
            onDiagnostic: (diagnostic) => logger.warn("Chrome provider diagnostic", diagnostic),
            onSnapshot: (snapshot) =>
              logger.info("Chrome provider connection changed", {
                connectedInstances: snapshot.instances.length,
                providerReady: snapshot.providerReady,
                revision: snapshot.revision,
              }),
            // The signed bridge starts two Node processes before the host answers.
            requestTimeoutMs: 4000,
          });
        },
        requested,
        browserRuntimeUnavailableReason:
          runtime.status === "unavailable" ? runtime.reason : undefined,
        runtimeUnavailableReason:
          options.platform === "win32"
            ? "Browser control isn’t available on this installation."
            : runtimeUnavailableReason,
      });
    }),
  );

function waitingSnapshot(options: ChromeControlRuntimeOptions) {
  const runtime = options.browserRuntime;
  return makeSnapshot({
    registrationKind: options.registration.kind,
    bundleSupported: false,
    installFailure: null,
    nativeHostInstalled: false,
    registry: EMPTY_REGISTRY_SNAPSHOT,
    registryFailure: null,
    requested: false,
    runtimeUnavailableReason: runtime.status === "unavailable" ? runtime.message : null,
    browserRuntimeUnavailableReason: runtime.status === "unavailable" ? runtime.reason : undefined,
  });
}

const waitingInventory = (snapshot: () => ChromeControlRuntimeSnapshot) =>
  Effect.sync((): BrowserConnectionInventory => ({
    families: [],
    instances: [],
    status: snapshot().status,
  }));

const browserControlUnavailable = Effect.suspend(() =>
  Effect.fail(
    new ChromeControlRuntimeError({
      operation: "focus-presentation",
      cause: new Error("Browser control is unavailable"),
    }),
  ),
);

function windowsComponentChromeLayer(
  options: ChromeControlRuntimeOptions,
  pins: Stream.Stream<VerifiedBrowserRuntimeBundle | null>,
) {
  return Layer.effect(
    ChromeControlRuntime,
    Effect.gen(function* () {
      const policy = options.registration;
      const registration =
        policy.kind === "production" || policy.kind === "development"
          ? (yield* windowsRegistration(options, policy)).registration
          : undefined;
      const updates = yield* PubSub.sliding<ChromeControlRuntimeChange>(64);
      const lane = yield* Semaphore.make(1);
      const firstPin = yield* Deferred.make<void>();
      let current: ChromeControlRuntime["Service"] | undefined;
      let pinScope: Scope.Closeable | undefined;
      let revision = 0;
      let inactive = false;
      const snapshot = () => ({
        ...(current?.snapshot() ?? waitingSnapshot(options)),
        ...(inactive && { browserRuntimeUnavailableReason: "not-installed" as const }),
        revision,
      });
      const publish = (change?: ChromeControlRuntimeChange) =>
        Effect.sync(() => {
          revision += 1;
          PubSub.publishUnsafe(updates, {
            connectedInstances: change?.connectedInstances ?? [],
            disconnectedInstances: change?.disconnectedInstances ?? [],
            snapshot: snapshot(),
          });
        });
      const retire = Effect.suspend(() => {
        current = undefined;
        const closing = pinScope;
        pinScope = undefined;
        return closing ? Scope.close(closing, Exit.void) : Effect.void;
      });
      const release = registration
        ? Effect.tryPromise(registration.release).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not restore Chrome registration", cause),
            ),
          )
        : Effect.void;
      yield* Effect.addFinalizer(() => lane.withPermit(retire));
      yield* pins.pipe(
        Stream.changesWith((left, right) => left?.rootPath === right?.rootPath),
        Stream.runForEach((bundle) =>
          lane.withPermit(
            Effect.gen(function* () {
              yield* retire;
              inactive = bundle === null;
              if (!bundle) {
                yield* release;
                return yield* publish();
              }
              const scope = yield* Scope.make();
              pinScope = scope;
              const context = yield* Layer.build(
                chromeControlLayer({
                  ...options,
                  browserRuntime: { status: "available", bundle },
                }),
              ).pipe(Scope.provide(scope));
              current = Context.get(context, ChromeControlRuntime);
              if (!current.snapshot().nativeHostInstalled) yield* release;
              yield* Effect.forkIn(current.changes.pipe(Stream.runForEach(publish)), scope, {
                startImmediately: true,
              });
              yield* publish();
            }).pipe(Effect.ensuring(Deferred.succeed(firstPin, undefined))),
          ),
        ),
        Effect.forkScoped({ startImmediately: true }),
      );
      const useCurrent = <A, E>(
        use: (service: ChromeControlRuntime["Service"]) => Effect.Effect<A, E>,
        waiting: Effect.Effect<A, E>,
      ) => Effect.suspend(() => (current ? use(current) : waiting));
      const refresh = useCurrent((service) => service.refresh, Effect.sync(snapshot)).pipe(
        Effect.map(snapshot),
        lane.withPermit,
      );
      return ChromeControlRuntime.of({
        browserInventory: (refresh) =>
          useCurrent((service) => service.browserInventory(refresh), waitingInventory(snapshot)),
        changes: Stream.fromPubSub(updates),
        focusPresentation: (input) =>
          useCurrent((service) => service.focusPresentation(input), browserControlUnavailable),
        isConnectedInstance: (family, id) => current?.isConnectedInstance(family, id) ?? false,
        isSetUp: () => current?.isSetUp() ?? false,
        ready: Effect.suspend(() =>
          options.browserRuntime.status === "available"
            ? Deferred.await(firstPin).pipe(Effect.andThen(lane.withPermit(Effect.void)))
            : Effect.void,
        ),
        refresh,
        resolveBrowserIconPath: (family, id) => current?.resolveBrowserIconPath(family, id) ?? null,
        snapshot,
        updateWindowsRegistration: registration
          ? (action) =>
              useCurrent(
                (service) => service.updateWindowsRegistration?.(action) ?? service.refresh,
                Effect.sync(snapshot),
              ).pipe(Effect.map(snapshot), lane.withPermit)
          : undefined,
      });
    }),
  );
}

export const live = (
  options: ChromeControlRuntimeOptions,
): Layer.Layer<ChromeControlRuntime, never, WindowsDesktopTools | ScopedCallbackRuntime> => {
  if (options.windowsComponentChanges)
    return windowsComponentChromeLayer(options, options.windowsComponentChanges);
  const browserReady = options.windowsBrowserReady ?? options.componentBrowserReady;
  if (!browserReady) return chromeControlLayer(options);
  return Layer.effect(
    ChromeControlRuntime,
    Effect.gen(function* () {
      // Native host registration begins only after the runtime has been verified.
      let current: ChromeControlRuntime["Service"] | undefined;
      const initializing = yield* browserReady.pipe(
        Effect.andThen(Layer.build(chromeControlLayer(options))),
        Effect.map((context) => Context.get(context, ChromeControlRuntime)),
        Effect.tap((service) =>
          Effect.sync(() => {
            current = service;
          }),
        ),
        Effect.forkScoped({ startImmediately: true }),
      );
      const initialized = Fiber.join(initializing);
      const snapshot = () => current?.snapshot() ?? waitingSnapshot(options);
      /** Nothing waits for a Component that is not installed: it may never come. */
      const useService = <A, E>(
        use: (service: ChromeControlRuntime["Service"]) => Effect.Effect<A, E>,
        waiting: Effect.Effect<A, E>,
      ) =>
        Effect.suspend(() =>
          options.componentBrowserReady && options.browserRuntime.status === "unavailable"
            ? waiting
            : initialized.pipe(Effect.flatMap(use)),
        );
      return ChromeControlRuntime.of({
        browserInventory: (refresh) =>
          useService((service) => service.browserInventory(refresh), waitingInventory(snapshot)),
        changes: Stream.unwrap(
          initialized.pipe(
            Effect.map((service) =>
              options.componentBrowserReady
                ? Stream.concat(
                    Stream.succeed({
                      connectedInstances: [],
                      disconnectedInstances: [],
                      snapshot: service.snapshot(),
                    }),
                    service.changes,
                  )
                : service.changes,
            ),
          ),
        ),
        focusPresentation: (input) =>
          useService((service) => service.focusPresentation(input), browserControlUnavailable),
        isConnectedInstance: (family, id) => current?.isConnectedInstance(family, id) ?? false,
        isSetUp: () => current?.isSetUp() ?? false,
        ready: useService(() => Effect.void, Effect.void),
        refresh: useService((service) => service.refresh, Effect.sync(snapshot)),
        resolveBrowserIconPath: (family, id) => current?.resolveBrowserIconPath(family, id) ?? null,
        snapshot,
        updateWindowsRegistration: options.windowsBrowserReady
          ? (action) =>
              initialized.pipe(
                Effect.flatMap(
                  (service) => service.updateWindowsRegistration?.(action) ?? service.refresh,
                ),
              )
          : undefined,
      });
    }),
  );
};

export const testLayer = (ports: ChromeControlRuntimePorts): Layer.Layer<ChromeControlRuntime> =>
  Layer.effect(ChromeControlRuntime, makeChromeControlRuntime(ports));
