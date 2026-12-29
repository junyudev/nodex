import { randomUUID } from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type { BrowserRuntimeBackend } from "../../shared/browser-runtime-metadata";
import { resolveBrowserUseHostCapability } from "../../shared/browser-use-host-capability";
import type { BrowserSidebarEvent } from "../browser/BrowserSidebarEventHub";
import { BrowserApplication } from "../browser-application/BrowserApplication";
import { ScopedCallbackRuntime } from "../app/ScopedCallbackRuntime";
import {
  preferredBrowserExtension,
  projectBrowserConnectionFacts,
  type BrowserConnectionFacts,
  type BrowserConnectionInventory,
  type DefaultBrowserIdentity,
} from "../browser-use/chrome/browser-connection-facts";
import { makeBrowserUseIabApi } from "../browser-use/browser-use-iab-api";
import {
  BrowserUseNativePipeServerError,
  makeBrowserUseNativePipeServer,
} from "../browser-use/browser-use-native-pipe-server";
import type { CodexPlatform } from "../../host/ProviderPlatform";
import { nodexDesktopToolMarketplaceName } from "../codex/bundled-desktop-tool-marketplace";
import {
  createBrowserUsePeerAuthorizer,
  makeWindowsBrowserPeerAuthorizer,
} from "../browser-use/browser-use-peer-authorizer";
import {
  makeBrowserUseSessionRuntime,
  type BrowserUseCursorArrivalInput,
  type BrowserUseRouteCapture,
  type BrowserUseSessionRuntime,
  type BrowserUseTurnLifecycleInput,
} from "../browser-use/browser-use-session-runtime";
import type { BrowserRuntimeAvailability } from "../codex/browser-runtime-bundle";
import { getLogger } from "../logging/logger";
import { BrowserProfileRuntime } from "./BrowserProfileRuntime";
import { ChromeControlRuntime } from "./ChromeControlRuntime";

export class BrowserUseRuntimeError extends Schema.TaggedError<BrowserUseRuntimeError>()(
  "BrowserUseRuntimeError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

export class BrowserUseRuntime extends Context.Service<
  BrowserUseRuntime,
  {
    readonly readConnectedBrowsers: Effect.Effect<BrowserConnectionFacts["connectedBrowsers"]>;
    readonly preferredExtensionInstanceId?: Effect.Effect<string | undefined>;
    readonly availableBackends: () => readonly BrowserRuntimeBackend[];
    readonly captureRoute: (
      input: BrowserUseRouteCapture,
    ) => Effect.Effect<void, BrowserUseRuntimeError>;
    readonly focusPresentation: (input: {
      readonly sessionId: string;
      readonly tabId: number;
    }) => Effect.Effect<boolean, BrowserUseRuntimeError>;
    readonly promoteRoute: (input: {
      readonly browserConversationId: string;
      readonly browserViewScopeId: string;
      readonly codexSessionId: string;
      readonly projectId: string | null;
    }) => Effect.Effect<void, BrowserUseRuntimeError>;
    readonly releaseSession: (sessionId: string) => Effect.Effect<void, BrowserUseRuntimeError>;
    readonly endSessionActivity: (sessionId: string) => Effect.Effect<void, BrowserUseRuntimeError>;
    readonly turnEnded: (
      input: BrowserUseTurnLifecycleInput,
    ) => Effect.Effect<void, BrowserUseRuntimeError>;
    readonly turnLost: (
      input: BrowserUseTurnLifecycleInput,
    ) => Effect.Effect<void, BrowserUseRuntimeError>;
    readonly turnStarted: (
      input: BrowserUseTurnLifecycleInput,
    ) => Effect.Effect<void, BrowserUseRuntimeError>;
  }
>()("nodex/main/host-runtime/BrowserUseRuntime") {}

interface BrowserUseRegistryPort {
  readonly availableBackends: () => readonly BrowserRuntimeBackend[];
  readonly captureRoute: (
    input: BrowserUseRouteCapture,
  ) => Effect.Effect<unknown, BrowserUseRuntimeError>;
  readonly focusPresentation: (input: {
    readonly sessionId: string;
    readonly tabId: number;
  }) => Effect.Effect<boolean, BrowserUseRuntimeError>;
  readonly notifyCursorArrived: (
    input: BrowserUseCursorArrivalInput,
  ) => Effect.Effect<void, BrowserUseRuntimeError>;
  readonly releaseOwner: (
    ownerWebContentsId: number,
  ) => Effect.Effect<void, BrowserUseRuntimeError>;
  readonly releaseSession: (sessionId: string) => Effect.Effect<void, BrowserUseRuntimeError>;
  readonly endSessionActivity: (sessionId: string) => Effect.Effect<void, BrowserUseRuntimeError>;
  readonly turnEnded: (
    input: BrowserUseTurnLifecycleInput,
  ) => Effect.Effect<void, BrowserUseRuntimeError>;
  readonly turnLost: (
    input: BrowserUseTurnLifecycleInput,
  ) => Effect.Effect<void, BrowserUseRuntimeError>;
  readonly turnStarted: (
    input: BrowserUseTurnLifecycleInput,
  ) => Effect.Effect<void, BrowserUseRuntimeError>;
}

export interface BrowserUseRuntimePorts {
  readonly readConnectedBrowsers?: BrowserUseRuntime["Service"]["readConnectedBrowsers"];
  readonly browserEvents: Stream.Stream<BrowserSidebarEvent>;
  readonly preferredExtensionInstanceId?: Effect.Effect<string | undefined>;
  readonly chromeProviderReady?: () => boolean;
  readonly makeRegistry: Effect.Effect<BrowserUseRegistryPort, BrowserUseRuntimeError, Scope.Scope>;
  readonly releaseCredentialOwner: (ownerWebContentsId: number) => Effect.Effect<void>;
}

const adaptSessionRuntime = (runtime: BrowserUseSessionRuntime): BrowserUseRegistryPort => {
  const adapt = <A>(effect: Effect.Effect<A, { readonly operation: string }>) =>
    effect.pipe(
      Effect.mapError((cause) => new BrowserUseRuntimeError({ operation: cause.operation, cause })),
    );
  return {
    availableBackends: runtime.availableBackends,
    captureRoute: (input) => adapt(runtime.captureRoute(input)),
    focusPresentation: (input) => adapt(runtime.focusPresentation(input)),
    notifyCursorArrived: (input) => adapt(runtime.notifyCursorArrived(input)),
    releaseOwner: (ownerWebContentsId) => adapt(runtime.releaseOwner(ownerWebContentsId)),
    releaseSession: (sessionId) => adapt(runtime.releaseSession(sessionId)),
    endSessionActivity: (sessionId) => adapt(runtime.endSessionActivity(sessionId)),
    turnEnded: (input) => adapt(runtime.turnEnded(input)),
    turnLost: (input) => adapt(runtime.turnLost(input)),
    turnStarted: (input) => adapt(runtime.turnStarted(input)),
  };
};

const logFailure = (operation: string, cause: unknown): Effect.Effect<void> =>
  Effect.logWarning("Browser Use runtime operation failed").pipe(
    Effect.annotateLogs({ operation, error: String(cause) }),
  );

const make = (
  ports: BrowserUseRuntimePorts,
): Effect.Effect<BrowserUseRuntime["Service"], BrowserUseRuntimeError, Scope.Scope> =>
  Effect.gen(function* () {
    const registry = yield* ports.makeRegistry;
    const capturedRoutes = yield* Ref.make<ReadonlyMap<string, BrowserUseRouteCapture>>(new Map());
    const routeLock = yield* Semaphore.make(1);

    const captureRouteUnlocked = Effect.fn("BrowserUseRuntime.captureRouteUnlocked")(function* (
      input: BrowserUseRouteCapture,
    ) {
      if (registry.availableBackends().length === 0) return;
      yield* registry.captureRoute(input).pipe(Effect.asVoid);
      yield* Ref.update(capturedRoutes, (current) =>
        new Map(current).set(input.browserViewScopeId, input),
      );
    });

    const captureRoute = (input: BrowserUseRouteCapture) =>
      routeLock.withPermits(1)(captureRouteUnlocked(input));

    const promoteRoute = Effect.fn("BrowserUseRuntime.promoteRoute")(
      (input: {
        readonly browserConversationId: string;
        readonly browserViewScopeId: string;
        readonly codexSessionId: string;
        readonly projectId: string | null;
      }) =>
        routeLock.withPermits(1)(
          Effect.gen(function* () {
            const captured = (yield* Ref.get(capturedRoutes)).get(input.browserViewScopeId);
            if (!captured) {
              return yield* new BrowserUseRuntimeError({
                operation: "promote-route",
                cause: new Error("Browser Use route is unavailable"),
              });
            }
            if (captured.browserConversationId !== input.browserConversationId) {
              return yield* new BrowserUseRuntimeError({
                operation: "promote-route",
                cause: new Error("Browser Use route belongs to another presentation surface"),
              });
            }
            yield* captureRouteUnlocked({ ...captured, ...input });
          }),
        ),
    );

    yield* ports.browserEvents.pipe(
      Stream.runForEach((event) => {
        if (event.kind === "browserUseOwnerReleased") {
          return ports.releaseCredentialOwner(event.value.ownerWebContentsId).pipe(
            Effect.andThen(registry.releaseOwner(event.value.ownerWebContentsId)),
            Effect.ensuring(
              routeLock.withPermits(1)(
                Ref.update(
                  capturedRoutes,
                  (current) =>
                    new Map(
                      [...current].filter(
                        ([, route]) => route.ownerWebContentsId !== event.value.ownerWebContentsId,
                      ),
                    ),
                ),
              ),
            ),
            Effect.catch((error) => logFailure(error.operation, error.cause)),
          );
        }
        if (event.kind !== "browserUseCursorArrived" || event.value.ownerWebContentsId === null) {
          return Effect.void;
        }
        return registry
          .notifyCursorArrived({
            ...event.value,
            ownerWebContentsId: event.value.ownerWebContentsId,
          })
          .pipe(Effect.catch((error) => logFailure(error.operation, error.cause)));
      }),
      Effect.forkScoped({ startImmediately: true }),
    );

    const availableBackends = (): readonly BrowserRuntimeBackend[] => {
      const backends = registry.availableBackends().filter((backend) => backend !== "chrome");
      if (ports.chromeProviderReady?.()) return [...backends, "chrome"];
      return backends;
    };

    return BrowserUseRuntime.of({
      availableBackends,
      preferredExtensionInstanceId: ports.preferredExtensionInstanceId,
      readConnectedBrowsers: ports.readConnectedBrowsers ?? Effect.succeed([]),
      captureRoute,
      focusPresentation: registry.focusPresentation,
      promoteRoute,
      releaseSession: registry.releaseSession,
      endSessionActivity: registry.endSessionActivity,
      turnEnded: registry.turnEnded,
      turnLost: registry.turnLost,
      turnStarted: registry.turnStarted,
    });
  });

export interface BrowserUseRuntimeOptions {
  readonly windows?: NonNullable<CodexPlatform["Service"]["windowsDesktopTools"]> & {
    readonly runtimeStateHome: string;
  };
  readonly appVersion: string;
  readonly readDefaultBrowserIdentity: () => Promise<DefaultBrowserIdentity | null>;
  readonly browserRuntime: BrowserRuntimeAvailability;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly isPackaged: boolean;
  readonly platform: NodeJS.Platform;
}

export const live = (
  options: BrowserUseRuntimeOptions,
): Layer.Layer<
  BrowserUseRuntime,
  BrowserUseRuntimeError,
  BrowserApplication | BrowserProfileRuntime | ChromeControlRuntime | ScopedCallbackRuntime
> =>
  Layer.effect(
    BrowserUseRuntime,
    Effect.gen(function* () {
      const browser = yield* BrowserApplication;
      const chrome = yield* ChromeControlRuntime;
      const readBrowserInventory = (refresh: boolean): Effect.Effect<BrowserConnectionInventory> =>
        chrome.browserInventory?.(refresh) ??
        Effect.sync(() => ({
          instances: [],
          families: [],
          status: chrome.snapshot().status,
        }));
      const readBrowserConnections = (refresh: boolean) =>
        Effect.gen(function* () {
          const identity = yield* Effect.tryPromise(options.readDefaultBrowserIdentity).pipe(
            Effect.orElseSucceed(() => null),
          );
          return projectBrowserConnectionFacts(
            options.platform,
            identity,
            yield* readBrowserInventory(refresh),
          );
        });
      const profile = yield* BrowserProfileRuntime;
      const callbacks = yield* ScopedCallbackRuntime;
      const getCapability = (runtime = options.browserRuntime) => {
        return resolveBrowserUseHostCapability({
          windowsTransportReady: options.windows?.hostIdentity() !== undefined,
          browserRuntimeStatus: runtime.status,
          browserRuntimeUnavailableReason:
            runtime.status === "unavailable" ? runtime.reason : undefined,
          browserRuntimeMessage: runtime.status === "unavailable" ? runtime.message : undefined,
          environment: options.environment,
          isPackaged: options.isPackaged,
          platform: options.platform,
        });
      };
      const capability = getCapability();
      const logger = getLogger({ component: "browser-use-runtime" });
      logger.info("Browser Use host capability resolved", {
        availableBackends: capability.availableBackends,
        peerVerificationMode: capability.peerAuthorizationMode,
        reason: capability.status === "unavailable" ? capability.reason : null,
        runtimeStatus: options.browserRuntime.status,
        status: capability.status,
      });
      return yield* make({
        browserEvents: browser.events.events,
        chromeProviderReady: chrome.available,
        readConnectedBrowsers: readBrowserInventory(false).pipe(
          Effect.map(
            (inventory) =>
              projectBrowserConnectionFacts(options.platform, null, inventory).connectedBrowsers,
          ),
        ),
        preferredExtensionInstanceId: Effect.suspend(() =>
          chrome.available()
            ? readBrowserConnections(false).pipe(Effect.map(preferredBrowserExtension))
            : Effect.succeed(undefined),
        ),
        releaseCredentialOwner: profile.credentials.releaseOwner,
        makeRegistry: (() => {
          const appSessionId = randomUUID();
          const runtime = makeBrowserUseSessionRuntime(
            () => getCapability().status === "available",
            {
              createApi: (route, asyncRuntime) =>
                makeBrowserUseIabApi({
                  appSessionId,
                  appVersion: options.appVersion,
                  applyCommand: (command) => callbacks.runPromise(browser.applyCommand(command)),
                  asyncRuntime,
                  browser: browser.automation,
                  subscribeWebviewAttached: (listener) =>
                    browser.events.subscribeWebviewAttached(listener),
                  takePicture: (identity, request) =>
                    callbacks.runPromise(browser.pictures.take(identity, request)),
                  buildFlavor: options.windows
                    ? nodexDesktopToolMarketplaceName(options.windows.runtimeStateHome, "win32")
                    : options.browserRuntime.status === "available"
                      ? options.browserRuntime.bundle.manifest.buildFlavor
                      : "unavailable",
                  grantDownload: profile.download.grantAgentDownload,
                  policyStore: profile.policy,
                  readBrowserConnections: () => callbacks.runPromise(readBrowserConnections(true)),
                  route,
                }),
              createServer: (handler) => {
                const runtime = options.browserRuntime;
                const capability = getCapability(runtime);
                if (capability.status === "unavailable") {
                  return Effect.fail(
                    new BrowserUseNativePipeServerError({
                      operation: "verify-peer",
                      cause: new Error(capability.message),
                    }),
                  );
                }
                const bundle = runtime.status === "available" ? runtime.bundle : null;
                const host = options.windows?.hostIdentity();
                const windows =
                  options.windows && host && bundle
                    ? {
                        native: options.windows.native,
                        profileNamespace: nodexDesktopToolMarketplaceName(
                          options.windows.runtimeStateHome,
                          "win32",
                        ),
                        authorize: makeWindowsBrowserPeerAuthorizer({
                          native: options.windows.native,
                          host,
                          launcher: options.windows.coreExecutable,
                          repl: bundle.paths.nodeRepl,
                          node: bundle.paths.node,
                          mode: capability.peerAuthorizationMode,
                        }),
                      }
                    : undefined;
                return makeBrowserUseNativePipeServer({
                  events: {
                    onAuthorizationError: (error) =>
                      logger.warn("Browser Use native pipe peer authorization failed", {
                        error: error instanceof Error ? error.message : String(error),
                      }),
                    onInvalidMessage: (error) =>
                      logger.warn("Browser Use native pipe received an invalid message", {
                        error: error instanceof Error ? error.message : String(error),
                      }),
                    onListening: () => logger.info("Browser Use native pipe listening"),
                    onRejectedSocket: (result) =>
                      logger.warn("Browser Use native pipe rejected a socket peer", {
                        reason: result.reason ?? "unauthorized",
                      }),
                    onRequestCompleted: (event) =>
                      logger.debug("Browser Use native pipe request completed", event),
                    onRequestStarted: (event) =>
                      logger.debug("Browser Use native pipe request started", event),
                    onSocketError: (error) =>
                      logger.warn("Browser Use native pipe socket failed", {
                        error: error.message,
                      }),
                  },
                  handler,
                  platform: options.platform,
                  socketPeerAuthorizer: createBrowserUsePeerAuthorizer({
                    addonPath: bundle?.paths.peerAuthorization ?? null,
                    mode: capability.peerAuthorizationMode,
                    platform: options.platform,
                  }),
                  windows,
                });
              },
            },
          );
          return runtime.pipe(
            Effect.map((sessionRuntime): BrowserUseRegistryPort =>
              adaptSessionRuntime(sessionRuntime),
            ),
          );
        })(),
      });
    }),
  );

export const testLayer = (
  ports: BrowserUseRuntimePorts,
): Layer.Layer<BrowserUseRuntime, BrowserUseRuntimeError> =>
  Layer.effect(BrowserUseRuntime, make(ports));
