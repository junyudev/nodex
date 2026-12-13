import type * as Crypto from "effect/Crypto";
import type * as Path from "effect/Path";
import { live as gitActionsLive } from "../git-application/GitActions";
import { GitMessageGeneration } from "../git-application/GitMessageGeneration";
import { live as gitActionOperationRuntimeLive } from "../host-runtime/GitActionOperationRuntime";
import { live as nativeChatSearchIndex } from "../chat-search/NativeChatSearchIndex";
import { live as runtimeHealthMonitor } from "../diagnostics/RuntimeHealthMonitor";
import { desktopLayer as scopedAgentCore } from "../platform/node/ScopedAgentCoreServer";
import * as ReadbackRuntime from "../host-runtime/ReadbackRuntime";
import * as MobileApplication from "../../host/mobile/MobileApplication";
import { MobileRpc } from "../../host/mobile/rpc";
import { startHostRelay } from "../../host/HostRelay";
import { AgentRuntimeApplication } from "../agent-runtime/AgentRuntimeApplication";
import { AgentRuntimeSessionActivity } from "../agent-runtime/AgentRuntimeSessionActivity";
import { AgentsMap } from "../agent-runtime/AgentsMap";
import { WorkApplication } from "../../host/work-application/WorkApplication";
import { InboxApplication } from "../../host/inbox-application/InboxApplication";
import { MemberMessages } from "../../host/MemberMessages";
import { ChatAttachments } from "../../host/ChatAttachments";
import { randomUUID } from "node:crypto";
import * as PhoneFiles from "../platform/node/PhoneFiles";
import * as MobilePushRelay from "../platform/node/MobilePushRelay";
import { NativeConversationDelivery } from "../../host/NativeConversationDelivery";
import { live as nativeManagedChatFacts } from "../codex-application/NativeManagedChatFacts";
import { CodexTurnCommands } from "../codex-application/CodexTurnCommands";
import { HostToolExecutor } from "../../host/HostToolExecutor";
import { HostDiagnostics } from "../../host/HostDiagnostics";
import { captureAgentRuntimeStartFailure } from "../observability/sentry-main";
import { make as makeHostTools } from "../agent-runtime/AgentRuntimeHostTools";
import * as HostKernel from "../../host/HostKernel";
import { SpacePageFileHosts } from "../page-files/SpacePageFileHosts";
import { SessionSnoozeRuntime } from "../host-runtime/SessionSnoozeRuntime";
import { ChatSearch, live as chatSearchLive } from "../chat-search/ChatSearch";
import { live as insightsLive } from "../insights/Insights";
import * as Effect from "effect/Effect";
import * as HostMarkdown from "../../host/HostMarkdown";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { performance } from "node:perf_hooks";
import { CoreAuthority } from "../core-runtime/CoreAuthority";
import { CoreEventHub } from "../core-runtime/CoreEventHub";
import { CoreRuntimeError } from "../core-runtime/CoreRuntimeError";
import { ProjectionDeliveryRuntime } from "../core-runtime/ProjectionDeliveryRuntime";
import { ProjectWorkspace } from "../project-application/ProjectWorkspace";
import { CodexComposerPredictionError } from "../codex-application/CodexComposerPrediction";
import { CodexSidebarSyncRuntime } from "../codex-application/CodexSidebarSyncRuntime";
import { CodexThreadHandoffRuntime } from "../codex-application/CodexThreadHandoffRuntime";
import {
  ExecutionHostRuntime,
  ExecutionHostRuntimeError,
} from "../codex-application/ExecutionHostRuntime";
import { ManagedWorktreeRetentionRuntime } from "../codex-application/ManagedWorktreeRetentionRuntime";
import { BrowserProfileHelperPlatform } from "../browser/browser-profile-helper-client";
import { projectSessionIdFromTerminalSessionId } from "../browser/browser-local-server-runtime";
import {
  BrowserApplication,
  BrowserApplicationError,
} from "../browser-application/BrowserApplication";
import { AppUpdateRuntime } from "../host-runtime/AppUpdateRuntime";
import { ApplicationHostRuntimeError } from "../host-runtime/ApplicationHostRuntime";
import { BrowserProfileRuntimeError } from "../host-runtime/BrowserProfileRuntime";
import { BrowserUseRuntimeError } from "../host-runtime/BrowserUseRuntime";
import { ReminderSchedulerRuntime } from "../host-runtime/ReminderSchedulerRuntime";
import { presentation as notificationPresentation } from "../host-runtime/NodexEntryNotifications";
import { DeepLinkRuntime } from "../host-runtime/DeepLinkRuntime";
import { ApplicationInitializationRuntime } from "../host-runtime/ApplicationInitializationRuntime";
import * as AppProtocolRuntime from "../host-runtime/AppProtocolRuntime";
import { requestsExplicitNewWindow } from "../main-runtime-startup-events";
import { getLogger } from "../logging/logger";
import { ElectronApp } from "../platform/electron/ElectronApp";
import { ElectronDesktop } from "../platform/electron/ElectronDesktop";
import { ElectronIpc, ElectronSyncIpc, ElectronSpaceIpc } from "../platform/electron/ElectronIpc";
import { ElectronWindowHost } from "../platform/electron/ElectronWindowHost";
import { ElectronSessionHost } from "../platform/electron/ElectronSessionHost";
import { TerminalSessions } from "../terminal-runtime/TerminalSessions";
import * as TerminalRuntimeLive from "../terminal-runtime/TerminalRuntimeLive";
import * as ProcessTelemetry from "../platform/node/ProcessTelemetry";
import { MainApplication, MainApplicationError } from "./MainApplication";
import { MainCleanup } from "./MainCleanup";
import { MainConfig } from "./MainConfig";
import { NativeNotificationAuthorization } from "../platform/electron/NativeNotificationAuthorization";
import { MainShutdown } from "./MainShutdown";
import { ScopedCallbackRuntime } from "./ScopedCallbackRuntime";
import { ApplicationWindowRuntime } from "../window-runtime/ApplicationWindowRuntime";
import { ApplicationWindowShellRuntime } from "../window-runtime/ApplicationWindowShellRuntime";
import { WindowRuntime } from "../window-runtime/WindowRuntime";
import { live as databaseNotificationsLive } from "../platform/electron/DatabaseNotifications";
import * as ProductAnalyticsPlatform from "../platform/electron/ProductAnalyticsPlatform";
import { platform as codexPlatform } from "../../host/ProviderConfigurationLive";
import * as CodexApplicationLive from "./CodexApplicationLive";
import * as ConversationApplicationLive from "./ConversationApplicationLive";
import * as CoreApplicationLive from "./CoreApplicationLive";
import * as HostApplicationLive from "./HostApplicationLive";
import * as ApplicationOperationsLive from "./ApplicationOperationsLive";
import * as NodexAccountLive from "./NodexAccountLive";
import * as HostDesktopToolsLive from "./HostDesktopToolsLive";
import { live as imageFittingLayer } from "../platform/node/ImageFitting";
import * as AgentRuntimeApplicationLive from "../../host/AgentRuntimeLive";
import * as AppComponents from "../app-components/AppComponents";
import * as AppComponentActivation from "../app-components/AppComponentActivationLive";
import * as AppComponentFetch from "../app-components/AppComponentFetchLive";
import * as RendererIngressLive from "./RendererIngressLive";
import * as SpacesApplicationLive from "./SpacesApplicationLive";
import * as WindowApplicationLive from "./WindowApplicationLive";
import { ApplicationSettings } from "../settings/ApplicationSettings";
import { TemporaryAssets } from "../local-store/TemporaryAssets";
import * as CodexConversationPeerRuntime from "../platform/node/CodexConversationPeerRuntime";
import { live as hostShellEnvironmentLive } from "../host-runtime/HostShellEnvironment";
import { live as profilePersistedAtomsLive } from "../local-store/ProfilePersistedAtoms";
import { live as codexVisualizationStateLive } from "../codex-application/CodexVisualizationState";
import { WindowsTrayRuntime } from "../host-runtime/WindowsTrayRuntime";
import {
  WindowsTrayIntegration,
  live as windowsTrayIntegrationLive,
} from "../host-runtime/WindowsTrayIntegration";
import { isWindowsStartupActivation } from "../windows-desktop-policy";
import { live as desktopHostLease } from "../host-runtime/DesktopHostLease";
import { handsOverOnQuit } from "../host-runtime/HostHandover";
import {
  BackgroundHostPlatform,
  live as backgroundHostPlatform,
} from "../platform/node/BackgroundHostPlatform";

const runtimeError = (operation: string, cause: unknown) =>
  new MainApplicationError({ phase: "startup", operation, cause });

const applicationLogger = getLogger({ subsystem: "app" });
const relayRetrySchedule = Schedule.min([
  Schedule.exponential("1 second"),
  Schedule.spaced("30 seconds"),
]).pipe(Schedule.jittered);

/**
 * Process-scoped host services shared by Terminals, Agents and provider probes. They belong to
 * the graph, so the Terminal stack and its native PTY addon load after the startup window.
 */
const hostProcessServices = TerminalRuntimeLive.live.pipe(
  Layer.provideMerge(ProcessTelemetry.live),
  Layer.provideMerge(
    Layer.unwrap(
      Effect.gen(function* () {
        const config = yield* MainConfig;
        return hostShellEnvironmentLive({
          baseEnvironment: config.environment,
          platform: config.platform as NodeJS.Platform,
        });
      }),
    ),
  ),
);
// A failed external navigation must not tear down the desktop's other Spaces.
const reportSpaceLinkFailure = (cause: unknown) =>
  Effect.sync(() => applicationLogger.warn("Could not open Space link", { cause }));
const appComponents = AppComponents.live.pipe(
  Layer.provide(Layer.merge(AppComponentActivation.live, AppComponentFetch.live)),
  Layer.provideMerge(codexPlatform),
  Layer.provideMerge(CoreApplicationLive.live),
  Layer.provideMerge(ProductAnalyticsPlatform.live),
);
const codexApplication = CodexApplicationLive.live.pipe(Layer.provideMerge(appComponents));
const conversationGraph = ConversationApplicationLive.live.pipe(
  Layer.provideMerge(
    WindowApplicationLive.live.pipe(
      Layer.provideMerge(HostApplicationLive.live.pipe(Layer.provideMerge(codexApplication))),
    ),
  ),
  Layer.provideMerge(databaseNotificationsLive),
);
const executionGraph = AgentRuntimeApplicationLive.runtime.pipe(
  Layer.provide(
    Layer.succeed(HostDiagnostics, {
      reportAgentRuntimeStartFailure: (report) =>
        Effect.sync(() => captureAgentRuntimeStartFailure(report)),
    }),
  ),
  Layer.provide(HostDesktopToolsLive.live),
  Layer.provide(imageFittingLayer),
  Layer.provideMerge(
    Layer.merge(ReadbackRuntime.live, NodexAccountLive.live).pipe(
      Layer.provideMerge(conversationGraph),
    ),
  ),
);
const gitActions = gitActionsLive.pipe(
  Layer.provide(Layer.merge(gitActionOperationRuntimeLive, GitMessageGeneration.live)),
);
const interactionsGraph = ConversationApplicationLive.interactions.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      chatSearchLive({ workerPath: `${__dirname}/chat-search-worker.js` }),
      nativeChatSearchIndex,
      runtimeHealthMonitor,
      gitActions,
    ).pipe(Layer.provideMerge(executionGraph)),
  ),
  Layer.provideMerge(insightsLive.pipe(Layer.provideMerge(executionGraph))),
);
const protocolGraph = ConversationApplicationLive.protocol.pipe(
  Layer.provideMerge(interactionsGraph),
);
const workGraph = HostKernel.workApplication.pipe(Layer.provideMerge(protocolGraph));
const operationsGraph = ApplicationOperationsLive.live.pipe(Layer.provideMerge(workGraph));
const hostApplications = HostKernel.applications.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      Layer.effect(NativeConversationDelivery, CodexTurnCommands),
      notificationPresentation,
      nativeManagedChatFacts,
    ).pipe(Layer.provideMerge(operationsGraph)),
  ),
);
const hostTools = Layer.mergeAll(
  AgentRuntimeApplicationLive.hostTools.pipe(
    Layer.provide(
      Layer.effect(HostToolExecutor, makeHostTools.pipe(Effect.map((execute) => ({ execute })))),
    ),
  ),
  ApplicationOperationsLive.tools,
).pipe(Layer.provideMerge(hostApplications));
const sourcesGraph = HostKernel.live.pipe(Layer.provideMerge(hostTools));
const phone = MobileApplication.live.pipe(
  Layer.provide(Layer.merge(PhoneFiles.live, MobilePushRelay.live)),
);
/** A Space serves only channels the process routes, so routing starts once every route exists. */
const spaces = SpacesApplicationLive.live.pipe(Layer.provideMerge(RendererIngressLive.live));
const applicationGraph = Layer.mergeAll(windowsTrayIntegrationLive, spaces).pipe(
  Layer.provideMerge(phone),
  Layer.provideMerge(sourcesGraph),
  Layer.provide(CodexConversationPeerRuntime.live),
  Layer.provideMerge(
    codexVisualizationStateLive.pipe(Layer.provideMerge(profilePersistedAtomsLive)),
  ),
);

/** Fully acquired production desktop application graph. */
export const live: Layer.Layer<
  MainApplication,
  | ApplicationHostRuntimeError
  | BrowserApplicationError
  | BrowserProfileRuntimeError
  | BrowserUseRuntimeError
  | CoreRuntimeError
  | ExecutionHostRuntimeError
  | CodexComposerPredictionError
  | MainApplicationError,
  | SpacePageFileHosts
  | ElectronApp
  | ApplicationSettings
  | TemporaryAssets
  | ElectronDesktop
  | ElectronIpc
  | ElectronSpaceIpc
  | ElectronSyncIpc
  | ElectronSessionHost
  | ElectronWindowHost
  | FileSystem.FileSystem
  | Crypto.Crypto
  | Path.Path
  | BrowserProfileHelperPlatform
  | MainConfig
  | NativeNotificationAuthorization
  | MainCleanup
  | MainShutdown
  | ScopedCallbackRuntime
  | ApplicationInitializationRuntime
  | ApplicationWindowShellRuntime
  | AppProtocolRuntime.AppProtocolRuntime
  | WindowRuntime
  | WindowsTrayRuntime
> = Layer.effect(
  MainApplication,
  Effect.gen(function* () {
    const config = yield* MainConfig;
    const terminals = yield* TerminalSessions;
    const runtimeScope = yield* Scope.Scope;

    return yield* Effect.interruptible(
      Effect.gen(function* () {
        const initialization = yield* ApplicationInitializationRuntime;
        const settings = yield* ApplicationSettings;
        const backgroundHost = yield* BackgroundHostPlatform;
        const authority = yield* CoreAuthority;
        const hostKernel = yield* HostKernel.HostKernel;
        const shutdown = yield* MainShutdown;
        const relayHost = {
          work: yield* WorkApplication,
          sessions: yield* AgentRuntimeApplication,
          messages: yield* MemberMessages,
          attachments: yield* ChatAttachments,
          inbox: yield* InboxApplication,
          activity: yield* AgentRuntimeSessionActivity,
          agentsMap: yield* AgentsMap,
          phone: yield* MobileRpc,
          settings,
          chats: yield* ChatSearch,
        };
        let relay: { generation: string; scope: Scope.Closeable } | null = null;
        yield* SubscriptionRef.changes(authority.state).pipe(
          Stream.runForEach((state) =>
            Effect.gen(function* () {
              if (state.kind === "ready" && relay?.generation === state.generation) return;
              if (relay) yield* Scope.close(relay.scope, Exit.void);
              relay = null;
              if (state.kind !== "ready") return;
              const scope = yield* Scope.fork(runtimeScope);
              relay = { generation: state.generation, scope };
              // Member access is a capability of a live Core, not a condition for running: a relay
              // that cannot register yet (for example while Core is busy) keeps retrying in its
              // generation's Scope and never stops the application.
              const attempt = Effect.gen(function* () {
                const attemptScope = yield* Scope.fork(scope);
                yield* startHostRelay({
                  coreHome: config.nodexHome,
                  instance: randomUUID(),
                  host: relayHost,
                  // Recovery outlives the retiring relay Scope, and publishes a new generation before registration.
                  onFailure: () =>
                    authority.retry.pipe(Effect.ignore, Effect.forkIn(runtimeScope), Effect.asVoid),
                }).pipe(
                  Scope.provide(attemptScope),
                  Effect.onError(() => Scope.close(attemptScope, Exit.void)),
                );
              });
              yield* attempt.pipe(
                Effect.tapCause((cause) =>
                  Effect.sync(() =>
                    applicationLogger.warn("Member access relay could not start; retrying", {
                      cause,
                    }),
                  ),
                ),
                Effect.retry(relayRetrySchedule),
                Effect.forkIn(scope),
              );
            }),
          ),
          Effect.catchCause((cause) =>
            shutdown
              .request({ _tag: "RuntimeFatal", subsystem: "phone-relay", cause })
              .pipe(Effect.asVoid),
          ),
          Effect.forkIn(runtimeScope, { startImmediately: true }),
        );
        const projectionDelivery = yield* ProjectionDeliveryRuntime;
        const coreEventHub = yield* CoreEventHub;
        const reminderScheduler = yield* ReminderSchedulerRuntime;
        const sessionSnoozes = yield* SessionSnoozeRuntime;
        const projectWorkspace = yield* ProjectWorkspace;
        const browser = yield* BrowserApplication;
        const executionHosts = yield* ExecutionHostRuntime;
        const appUpdates = yield* AppUpdateRuntime;
        const windowsTray = yield* WindowsTrayRuntime;
        const trayIntegration = yield* WindowsTrayIntegration;
        const applicationWindows = yield* ApplicationWindowRuntime;
        const deepLinks = yield* DeepLinkRuntime;
        const sidebarSync = yield* CodexSidebarSyncRuntime;
        const managedWorktreeRetention = yield* ManagedWorktreeRetentionRuntime;
        const threadHandoffRuntime = yield* CodexThreadHandoffRuntime;
        yield* threadHandoffRuntime.prepareRecovery.pipe(
          Effect.mapError((cause) => runtimeError("handoff-recovery-protection", cause)),
        );
        const terminalEvents = yield* terminals.subscribe;
        yield* terminalEvents.pipe(
          Stream.runForEach((event) => {
            if (event.channel !== "terminal-data") return Effect.void;
            const projectSessionId = projectSessionIdFromTerminalSessionId(event.payload.sessionId);
            if (!projectSessionId) return Effect.void;
            return projectWorkspace.getProjectSession(projectSessionId).pipe(
              Effect.flatMap((session) =>
                typeof session?.projectId === "string"
                  ? browser.localServers.observePtyData(session.projectId, event.payload.data)
                  : Effect.void,
              ),
              Effect.catch((cause) =>
                Effect.sync(() =>
                  applicationLogger.warn("Failed to observe terminal local-server output", {
                    cause,
                    terminalSessionId: event.payload.sessionId,
                  }),
                ),
              ),
            );
          }),
          Effect.forkIn(runtimeScope),
        );
        yield* applicationWindows.rendererLoaded.pipe(
          Stream.runForEach(() =>
            Effect.all([deepLinks.flush, appUpdates.startAutomaticChecks], {
              concurrency: 2,
            }).pipe(Effect.asVoid),
          ),
          Effect.forkIn(runtimeScope),
          Effect.asVoid,
        );
        yield* deepLinks
          .extractFromArgv(config.argv)
          .pipe(Effect.catch((cause) => reportSpaceLinkFailure(cause).pipe(Effect.as(null))));
        yield* threadHandoffRuntime.recover().pipe(
          Effect.catch((cause) =>
            Effect.sync(() => applicationLogger.error("Task handoff recovery failed", { cause })),
          ),
          Effect.forkIn(runtimeScope, { startImmediately: true }),
          Effect.asVoid,
        );
        yield* SubscriptionRef.changes(executionHosts.activeSshHosts).pipe(
          Stream.runForEach(() => Effect.sync(sidebarSync.invalidate)),
          Effect.forkIn(runtimeScope),
          Effect.asVoid,
        );
        const initializationStartedAt = performance.now();
        const initialize = Effect.gen(function* () {
          const launch = authority.initialLaunch;
          if (!launch)
            return yield* runtimeError(
              "personal-core",
              new Error("Personal Space must own its local Core"),
            );
          applicationLogger.info("Native Core authority ready", {
            ...launch.timings,
            artifactValidationMs: Math.round(launch.timings.artifactValidationMs),
            connectMs: Math.round(launch.timings.connectMs),
            selectionMs: Math.round(launch.timings.selectionMs),
            totalMs: Math.round(launch.timings.totalMs),
          });
          let coreStreamInterruptionPublished = false;
          yield* SubscriptionRef.changes(coreEventHub.connection).pipe(
            Stream.runForEach((connection) => {
              if (connection.kind === "ready") {
                coreStreamInterruptionPublished = false;
                return Effect.void;
              }
              if (connection.kind === "backing-off") {
                if (coreStreamInterruptionPublished) return Effect.void;
                coreStreamInterruptionPublished = true;
                return projectionDelivery
                  .resetStream("reconnect")
                  .pipe(
                    Effect.andThen(
                      Effect.sync(() =>
                        applicationLogger.warn(
                          "Native Core event stream interrupted; reconnecting",
                          { error: connection.error },
                        ),
                      ),
                    ),
                  );
              }
              if (connection.kind === "failed") {
                return Effect.sync(() =>
                  applicationLogger.error("Native Core event supervisor terminated unexpectedly", {
                    error: connection.error,
                  }),
                );
              }
              return Effect.void;
            }),
            Effect.forkIn(runtimeScope),
            Effect.asVoid,
          );
          yield* deepLinks.markReady.pipe(Effect.catch(reportSpaceLinkFailure));
          yield* hostKernel.synchronize.pipe(
            Effect.mapError((cause) => runtimeError("synchronize-automations", cause)),
          );
          yield* managedWorktreeRetention.request;
          yield* Effect.all(
            [
              reminderScheduler.activate({
                openReminder: (payload) =>
                  applicationWindows.sendReminderOpen({
                    ...payload,
                    spaceId: authority.identity.libraryId,
                  }),
              }),
              sessionSnoozes.activate,
              hostKernel.activate,
            ],
            { concurrency: "unbounded", discard: true },
          );
        });
        const initializationFiber = yield* initialize.pipe(Effect.forkIn(runtimeScope));

        yield* executionHosts.reconcile().pipe(
          Effect.mapError((cause) => runtimeError("reconcile-execution-hosts", cause)),
          Effect.catch((error) =>
            Effect.sync(() =>
              applicationLogger.warn("Some configured SSH execution hosts are unavailable", {
                error,
              }),
            ),
          ),
        );
        yield* Fiber.join(initializationFiber);
        yield* initialization.markDone;
        yield* windowsTray.markApplicationReady;
        applicationLogger.info("Desktop app initialization finished", {
          durationMs: Math.round(performance.now() - initializationStartedAt),
        });
        yield* appUpdates.markApplicationReady;

        let finishUpdate: (() => void | Promise<void>) | null = null;
        let handOver = false;
        const application = MainApplication.of({
          activate: Effect.sync(applicationWindows.focusLast),
          confirmQuit: trayIntegration.confirmQuit,
          handleBootstrapEvent: (event) => {
            if (event.type === "open-url") {
              return deepLinks
                .handle(event.url)
                .pipe(Effect.catch(reportSpaceLinkFailure), Effect.asVoid);
            }
            if (isWindowsStartupActivation(config.platform, event.argv)) return Effect.void;
            return deepLinks.extractFromArgv(event.argv).pipe(
              Effect.catch((cause) => reportSpaceLinkFailure(cause).pipe(Effect.as(null))),
              Effect.tap((handled) =>
                handled
                  ? Effect.void
                  : Effect.sync(() => {
                      if (requestsExplicitNewWindow([...event.argv])) {
                        applicationWindows.requestNew();
                        return;
                      }
                      applicationWindows.focusLast();
                    }),
              ),
              Effect.asVoid,
            );
          },
          prepareShutdown: Effect.gen(function* () {
            yield* applicationWindows.prepareQuit;
            const reason = yield* shutdown.awaitRequest;
            if (reason._tag === "UserQuit" || reason._tag === "UpdateInstall") {
              finishUpdate = yield* appUpdates.prepareQuit;
            }
            const keepWorkingAfterQuit = yield* settings.snapshot().pipe(
              Effect.map((snapshot) => snapshot.agentRuntime.keepWorkingAfterQuit),
              Effect.orElseSucceed(() => false),
            );
            handOver = handsOverOnQuit({
              keepWorkingAfterQuit,
              supported: backgroundHost.supported,
              reason,
              updateInstalling: finishUpdate !== null,
            });
          }),
          // Runs after Core, producers and the Agent Runtime stopped and the Host lease is free.
          completeShutdown: Effect.gen(function* () {
            yield* Effect.tryPromise(async () => {
              await finishUpdate?.();
            }).pipe(
              Effect.catch((error) =>
                Effect.sync(() =>
                  applicationLogger.error("Could not install app update", { error }),
                ),
              ),
            );
            if (!handOver) return;
            // A Host that fails to start loses nothing: the next start continues the replies.
            yield* backgroundHost.start.pipe(
              Effect.tap(() =>
                Effect.sync(() =>
                  applicationLogger.info("Agents keep working in the background after quit"),
                ),
              ),
              Effect.catch((error) =>
                Effect.sync(() =>
                  applicationLogger.error("Could not keep Agents working after quit", { error }),
                ),
              ),
            );
          }),
          readiness: "ready",
        });
        yield* Scope.addFinalizer(
          runtimeScope,
          Effect.sync(() => {
            applicationWindows.beginApplicationQuit();
            applicationLogger.info("Nodex Main Scope closing");
          }),
        );
        return application;
      }),
    ).pipe(
      Effect.mapError((cause) =>
        Schema.is(MainApplicationError)(cause) ? cause : runtimeError("startup", cause),
      ),
    );
  }),
).pipe(
  Layer.provide(applicationGraph.pipe(Layer.provide(scopedAgentCore))),
  // Markdown loads at the base of the graph that owns every reader and writer of it.
  Layer.provide(HostMarkdown.live),
  Layer.provide(hostProcessServices),
  // The Profile's Host lease is taken first and released last: execution belongs to this Desktop
  // from before its Core starts until after its Agent Runtime and Core stopped.
  Layer.provide(desktopHostLease.pipe(Layer.provideMerge(backgroundHostPlatform))),
);
