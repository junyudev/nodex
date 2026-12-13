import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import {
  EMPTY_MINI_COVERAGE,
  miniVisibility,
  NO_MINI_PREVIEWS,
  type MiniCoverage,
  type MiniSeen,
} from "../../shared/mini";
import { isAgentExecutionThreadId } from "../../shared/agent-runtime-api";
import type { ReadbackEvent } from "../../shared/readback";
import { APP_RENDERER_URL } from "../../shared/app-renderer-policy";
import { DEFAULT_CODEX_HOST_ID } from "../../shared/codex-host";
import type { CodexUserInputAutoResolutionConversation as Conversation } from "../../shared/codex-user-input-auto-resolution";
import type {
  CommandKeybindingRejection,
  CommandKeymapState,
} from "../../shared/command-keybindings";
import { MainConfig } from "../app/MainConfig";
import { readCodexLinkedRootSession } from "../codex-application/CodexLinkedRootSession";
import { CodexRendererPresentationRegistry } from "../codex-application/CodexRendererPresentationRegistry";
import { CoreModuleResponseError } from "../core-client/core-client";
import { CoreModules } from "../core-runtime/CoreModules";
import type { RemoteHostedPipHostLayout } from "../../shared/remote-hosted-pip";
import { RemoteHostedPipRuntime } from "../host-runtime/RemoteHostedPipRuntime";
import { ElectronDesktop } from "../platform/electron/ElectronDesktop";
import type { MiniPlacement } from "../settings/application-settings-persistence";
import { loadNativeClipboardBridge } from "../platform/electron/native-clipboard";
import {
  ApplicationSettings,
  type ApplicationSettingsConflictError,
  type ApplicationSettingsError,
} from "../settings/ApplicationSettings";
import { WindowRuntime } from "../window-runtime/WindowRuntime";
import { MiniWindowController } from "./mini-window-controller";
import { GlobalMiniShortcut } from "./global-mini-shortcut";

export class MiniRuntimeError extends Schema.TaggedError<MiniRuntimeError>()("MiniRuntimeError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {}

export interface MiniRuntimeService {
  /**
   * What Mini stands in for while it rests on the unlocked desktop: on screen, or off screen
   * resting `When active`, since their news is what brings it on screen.
   */
  readonly restingCoverage: () => MiniCoverage;
  /** Shows or takes back a Readback on Mini; false when Mini cannot take it now. */
  readonly presentReadback: (event: ReadbackEvent) => boolean;
  readonly panel: MiniWindowController | null;
  /** Whether the Profile shows Mini over other apps. */
  readonly shown: Effect.Effect<boolean, ApplicationSettingsError>;
  /** Shows Mini over other apps, or hides it until its shortcut asks for it. */
  readonly setShown: (
    shown: boolean,
  ) => Effect.Effect<void, ApplicationSettingsError | ApplicationSettingsConflictError>;
  readonly requestPreviewDock: Effect.Effect<
    void,
    ApplicationSettingsError | ApplicationSettingsConflictError
  >;
  readonly setPreviewsDocked: (
    docked: boolean,
  ) => Effect.Effect<void, ApplicationSettingsError | ApplicationSettingsConflictError>;
  readonly syncCommandKeymap: (
    state: CommandKeymapState,
  ) => Effect.Effect<CommandKeybindingRejection | null, MiniRuntimeError>;
  readonly restoreCommandKeymap: (
    state: CommandKeymapState,
  ) => Effect.Effect<void, MiniRuntimeError>;
  readonly decorateKeymap: (state: CommandKeymapState) => CommandKeymapState;
  readonly withDialog: <A>(senderId: number, open: () => Promise<A>) => Promise<A>;
}

export class MiniRuntime extends Context.Service<MiniRuntime, MiniRuntimeService>()(
  "nodex/main/mini/MiniRuntime",
) {}

const readSeenSession = Effect.fn("MiniRuntime.readSeenSession")(
  function* (core: CoreModules["Service"], { hostId, conversationId }: Conversation) {
    if (!isAgentExecutionThreadId(conversationId)) {
      const session = yield* readCodexLinkedRootSession(core, { hostId, threadId: conversationId });
      return session && !session.decisionRun ? session.id : null;
    }

    // Runtime conversations use the desktop's local presentation namespace.
    if (hostId !== DEFAULT_CODEX_HOST_ID) return null;
    const { value } = yield* core.workspace.read({
      kind: "agent_runtime_session_binding_by_thread",
      runtime_thread_id: conversationId,
    });
    if (value.kind !== "agent_runtime_session_binding" || !value.binding) return null;
    const binding = value.binding;
    if (binding.side_chat_source_session_id) return null;

    const { value: current } = yield* core.workspace.read(
      { kind: "session", session_id: binding.session_id },
      undefined,
      binding.project_id ?? null,
    );
    if (current.kind !== "session" || current.session.decision_run_kind) return null;
    const execution = current.session.execution_ref;
    return execution?.thread_id === conversationId && execution.runtime_id === binding.runtime_id
      ? current.session.id
      : null;
  },
  Effect.catch((error) =>
    error.cause instanceof CoreModuleResponseError &&
    (error.cause.coreError.code === "conflict" || error.cause.coreError.code === "not_found")
      ? Effect.succeed(null)
      : Effect.logWarning("Could not resolve a chat seen on this desktop", error).pipe(
          Effect.as(null),
        ),
  ),
);

export const live = (preloadPath: string) =>
  Layer.effect(
    MiniRuntime,
    Effect.gen(function* () {
      const config = yield* MainConfig;
      const settings = yield* ApplicationSettings;
      const windows = yield* WindowRuntime;
      const supported = config.platform === "darwin" || config.platform === "win32";
      if (!supported) {
        return MiniRuntime.of({
          panel: null,
          shown: Effect.succeed(false),
          setShown: () => Effect.void,
          requestPreviewDock: Effect.void,
          setPreviewsDocked: () => Effect.void,
          restingCoverage: () => EMPTY_MINI_COVERAGE,
          presentReadback: () => false,
          syncCommandKeymap: () => Effect.succeed(null),
          restoreCommandKeymap: () => Effect.void,
          decorateKeymap: (state) => state,
          withDialog: (_, open) => open(),
        });
      }

      const initial = yield* settings.snapshot().pipe(Effect.orDie);
      const desktop = yield* ElectronDesktop;
      const previews = yield* RemoteHostedPipRuntime;
      const presentation = yield* CodexRendererPresentationRegistry;
      const core = yield* CoreModules;
      let resolvedSeen: { foreground: readonly Conversation[]; seen: MiniSeen } | null = null;
      let screenLocked = false;
      for (const locked of [true, false]) {
        yield* desktop.onPowerEvent(
          locked ? "lock-screen" : "unlock-screen",
          Effect.sync(() => {
            screenLocked = locked;
          }),
        );
      }
      // Each drop can update a different display, so persist them in order. Drops come one per
      // gesture; should saving ever fall this far behind, only the oldest positions are lost.
      const placements = yield* Queue.sliding<MiniPlacement>(32);
      yield* Effect.addFinalizer(() => Queue.shutdown(placements));
      yield* Queue.take(placements).pipe(
        Effect.flatMap((input) => settings.update({ type: "update-mini-placement", input })),
        Effect.catch((error) => Effect.logWarning("Could not save Mini placement", error)),
        Effect.forever,
        Effect.forkScoped({ startImmediately: true }),
      );
      const miniFocusProbe =
        config.platform === "darwin" &&
        !config.isPackaged &&
        config.environment.NODEX_DEV_MINI_SIGNAL === "1";
      const hostLayouts = yield* Queue.sliding<{
        webContentsId: number;
        layout: RemoteHostedPipHostLayout | null;
      }>(1);
      yield* Effect.addFinalizer(() => Queue.shutdown(hostLayouts));
      yield* Effect.forever(
        Queue.take(hostLayouts).pipe(
          Effect.flatMap(({ webContentsId, layout }) =>
            previews.reportHostLayout(webContentsId, layout),
          ),
        ),
      ).pipe(Effect.forkScoped({ startImmediately: true }));
      const panel = yield* Effect.acquireRelease(
        Effect.sync(
          () =>
            new MiniWindowController({
              windows,
              preloadPath,
              rendererUrl: config.rendererUrl ?? APP_RENDERER_URL,
              miniFocusProbe,
              // A renderer that arrives during a lookup waits for the current snapshot.
              seenChats: () =>
                resolvedSeen && resolvedSeen.foreground === presentation.foregroundConversations()
                  ? resolvedSeen.seen
                  : null,
              visibility: miniVisibility(initial.mini),
              placement: initial.miniPlacement,
              onHostLayout: (webContentsId, layout) => {
                Queue.offerUnsafe(hostLayouts, { webContentsId, layout });
              },
              savePlacement: (placement) => {
                Queue.offerUnsafe(placements, placement);
              },
              native:
                config.platform === "darwin"
                  ? loadNativeClipboardBridge({
                      packaged: config.isPackaged,
                      resourcesPath: config.resourcesPath,
                      appPath: config.projectRootPath,
                      architecture: config.arch,
                    })
                  : null,
            }),
        ),
        (controller) => Effect.sync(() => controller.dispose()),
      );
      yield* presentation.foregroundConversationChanges.pipe(
        Stream.filter((foreground) => foreground === presentation.foregroundConversations()),
        Stream.switchMap((foreground) =>
          Stream.fromEffect(
            Effect.forEach(foreground, (conversation) => readSeenSession(core, conversation), {
              concurrency: 4,
            }).pipe(Effect.map((ids) => ({ foreground, ids }))),
          ),
        ),
        Stream.runForEach(({ foreground, ids }) =>
          Effect.sync(() => {
            // A presentation can change before the Stream sees its next snapshot.
            if (foreground !== presentation.foregroundConversations()) return;
            const sessionIds = [...new Set(ids.filter((id) => id !== null))].sort();
            resolvedSeen = { foreground, seen: { sessionIds } };
            panel.refreshSeenChats();
          }),
        ),
        Effect.interruptible,
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* settings.miniVisibilityChanges.pipe(
        Stream.runForEach((visibility) =>
          Effect.sync(() => panel.apply({ kind: "presence", update: { visibility } })),
        ),
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* previews.revisions.pipe(
        Stream.runForEach(() =>
          previews.snapshot.pipe(
            Effect.flatMap((snapshot) =>
              snapshot.taskVisibilityActionAvailable
                ? previews.activeChatPreviews
                : Effect.succeed(NO_MINI_PREVIEWS.chats),
            ),
            Effect.tap((chats) => Effect.sync(() => panel.setPreviewChats(chats))),
          ),
        ),
        Effect.forkScoped({ startImmediately: true }),
      );
      const dockRequest = yield* FiberHandle.make<void>();
      const setShown = (shown: boolean) =>
        settings.update({ type: "update-mini", input: { shown } }).pipe(Effect.asVoid);
      const showMini = setShown(true);
      const requestPreviewDock = Effect.gen(function* () {
        yield* showMini;
        yield* Effect.sync(() =>
          panel.apply({ kind: "presence", update: { previewDockRequested: true } }),
        );
        // Native layout normally acknowledges the handoff. Bound the temporary presence if it
        // can't attach, for example when the task ends before the renderer reports a layout.
        yield* FiberHandle.run(
          dockRequest,
          Effect.sleep("5 seconds").pipe(
            Effect.andThen(
              Effect.sync(() =>
                panel.apply({ kind: "presence", update: { previewDockRequested: false } }),
              ),
            ),
          ),
        );
      });
      const pressed = (): void => panel.apply({ kind: "shortcut" });
      // An isolated development instance can exercise the real handler without Accessibility
      // access to synthesize a system-wide keystroke.
      if (miniFocusProbe) {
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            process.on("SIGUSR2", pressed);
          }),
          () =>
            Effect.sync(() => {
              process.off("SIGUSR2", pressed);
            }),
        );
      }
      const shortcut = yield* Effect.acquireRelease(
        Effect.sync(() => new GlobalMiniShortcut(pressed)),
        (owner) => Effect.sync(() => owner.dispose()),
      );
      yield* Effect.sync(() => panel.start());
      const syncCommandKeymap = (state: CommandKeymapState) =>
        Effect.try({
          try: () => shortcut.sync(state),
          catch: (cause) => new MiniRuntimeError({ operation: "register-shortcut", cause }),
        });
      yield* syncCommandKeymap(initial.commandKeymap).pipe(
        Effect.catch((error) => Effect.logWarning("Could not register the Mini shortcut", error)),
      );
      return MiniRuntime.of({
        panel,
        shown: settings.snapshot().pipe(Effect.map((snapshot) => snapshot.mini.shown)),
        setShown,
        requestPreviewDock,
        setPreviewsDocked: (docked) =>
          Effect.gen(function* () {
            const extendPresence = yield* Effect.sync(() => panel.setPreviewsDocked(docked));
            if (extendPresence) yield* showMini;
          }),
        restingCoverage: () => (screenLocked ? EMPTY_MINI_COVERAGE : panel.restingCoverage()),
        presentReadback: (event) => panel.presentReadback(event),
        syncCommandKeymap,
        restoreCommandKeymap: (state) => syncCommandKeymap(state).pipe(Effect.asVoid),
        decorateKeymap: (state) => shortcut.decorate(state),
        withDialog: (senderId, open) => panel.withDialog(senderId, open),
      });
    }),
  );
