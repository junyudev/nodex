import type * as Context from "effect/Context";
import { CoreAuthority } from "../core-runtime/CoreAuthority";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { assert, it } from "@effect/vitest";
import { fail } from "../../host/automation-application/AutomationExecutionError";
import { SpaceNotificationActionSchema } from "../../shared/schemas/desktop-notification";
import type {
  DesktopNotificationActionInvocation,
  DesktopNotificationActionPayload,
  DesktopNotificationPayload,
} from "../../shared/types";
import {
  CodexApplicationEventHub,
  type CodexApplicationEvent,
} from "../codex-application/CodexApplicationEventHub";
import { CodexRendererPresentationRegistry } from "../codex-application/CodexRendererPresentationRegistry";
import { MiniRuntime } from "../mini/MiniRuntime";
import { live as workbenchDelivery } from "./WorkbenchNotificationDelivery";
import { ApplicationWindowRuntime } from "../window-runtime/ApplicationWindowRuntime";
import { WindowRuntime } from "../window-runtime/WindowRuntime";
import { DesktopNotificationRuntime } from "./DesktopNotificationRuntime";
import { RendererClientRuntime } from "./RendererClientRuntime";
import { UserPresence } from "../../host/UserPresence";
import {
  ApplicationSettings,
  make as makeApplicationSettings,
} from "../settings/ApplicationSettings";
import { CoreModules } from "../core-runtime/CoreModules";
import { live } from "./CodexThreadNotificationRuntime";
import { chatNotificationRole } from "../../host/work-observation/notification-session";

const stubService = <I, S>(key: Context.Key<I, S>, methods: Partial<NoInfer<S>>) =>
  Layer.succeed(key, methods as S);

const setup = Effect.gen(function* () {
  const shown: {
    notification: DesktopNotificationPayload;
    origin: unknown;
    click: (action: DesktopNotificationActionPayload) => void;
  }[] = [];
  const dispatched = yield* Deferred.make<DesktopNotificationActionInvocation>();
  const handled = yield* Deferred.make<void>();
  const applicationEvents = yield* PubSub.unbounded<CodexApplicationEvent>();
  const rendererReady = yield* PubSub.unbounded<number>();
  const state = {
    initialized: false,
    foreground: false,
    existing: false,
    focused: false,
    windowOpened: false,
  };
  const settingsRoot = mkdtempSync(path.join(tmpdir(), "nodex-notification-settings-"));
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => rmSync(settingsRoot, { recursive: true, force: true })),
  );
  const settings = yield* makeApplicationSettings({
    environment: {},
    hostHomeDirectory: settingsRoot,
    settingsPath: path.join(settingsRoot, "config.toml"),
  });
  const workbench = {
    isDestroyed: () => false,
    isMinimized: () => false,
    show: () => {},
    focus: () => {
      state.focused = true;
    },
    webContents: { id: 1 },
  };
  yield* Layer.build(
    live.pipe(
      Layer.provide(workbenchDelivery),
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(CoreAuthority, {
            identity: { libraryId: "personal" },
          } as CoreAuthority["Service"]),
          Layer.succeed(CoreModules, {
            workspace: {
              read: (request: { kind: string }) =>
                Effect.succeed({
                  value:
                    request.kind === "decision_run"
                      ? { kind: "decision_run", decision_run: null }
                      : { kind: "managed_chat", managed: null },
                }),
            },
          } as never),
          Layer.succeed(CodexApplicationEventHub, {
            events: Stream.fromPubSub(applicationEvents),
            publish: (event: CodexApplicationEvent) => {
              PubSub.publishUnsafe(applicationEvents, event);
            },
          } as never),
          Layer.succeed(ApplicationSettings, settings),
          stubService(MiniRuntime, {
            restingCoverage: () => ({ chats: ["covered-session"], turns: [], showing: false }),
          }),
          stubService(CodexRendererPresentationRegistry, {
            hasForegroundClient: () => state.foreground,
            resolvePresentedSurfaceClient: () => null,
          }),
          stubService(UserPresence, { isSeen: () => false }),
          stubService(DesktopNotificationRuntime, {
            show: (notification, origin, click) => {
              shown.push({ notification, origin, click });
            },
            dismiss: () => {
              Deferred.doneUnsafe(handled, Effect.void);
            },
          }),
          stubService(ApplicationWindowRuntime, {
            focusPersonal: () => {
              state.windowOpened = true;
              return workbench as never;
            },
            rendererLoaded: Stream.fromPubSub(rendererReady),
          }),
          stubService(RendererClientRuntime, {
            getClientIdForWebContentsId: () => "renderer-1",
            sendToClient: (_clientId, _channel, invocation) => {
              Deferred.doneUnsafe(
                dispatched,
                Effect.succeed(invocation as DesktopNotificationActionInvocation),
              );
              return true;
            },
          }),
          stubService(WindowRuntime, {
            events: Stream.never,
            getLastFocused: () => (state.existing ? (workbench as never) : null),
            isRendererInitialized: () => state.initialized,
          }),
        ),
      ),
    ),
  );
  // Wait until all preceding events have passed through the notification stream.
  const drain = PubSub.publish(applicationEvents, {
    kind: "conversationSeen",
    value: "other-thread",
  }).pipe(Effect.andThen(Deferred.await(handled)));
  return { settings, state, shown, dispatched, applicationEvents, rendererReady, workbench, drain };
});

it.effect.each([
  { turnMode: "off", foreground: false, expected: 0 },
  { turnMode: "background", foreground: true, expected: 0 },
  { turnMode: "background", foreground: false, expected: 1 },
  { turnMode: "unseen", foreground: true, expected: 1 },
  { turnMode: "always", foreground: true, expected: 1 },
] as const)(
  "Automation Problems respect $turnMode with Workbench foregrounded=$foreground",
  ({ turnMode, foreground, expected }) =>
    Effect.gen(function* () {
      const { settings, state, shown, dispatched, applicationEvents, drain } = yield* setup;
      yield* settings.update({
        type: "update-thread-notifications",
        input: { turnMode, questionsEnabled: false },
      });
      state.foreground = foreground;
      state.existing = foreground;
      const automationId = "daily:qa&checks";
      yield* PubSub.publish(applicationEvents, {
        kind: "automationProblemOpened",
        value: {
          automationId,
          name: "Daily QA",
          failure: fail("model_off", { agent: "Codex", model: "Test" }).failure,
        },
      });
      yield* drain;
      assert.lengthOf(shown, expected);
      if (!expected) return;
      const item = shown[0]!;
      assert.equal(item.notification.body, "Test is off in Settings → Agents");
      // Even when no window was open at delivery, reuse the window present at click time.
      state.existing = true;
      state.initialized = true;
      item.click({ notificationId: item.notification.id, actionId: null, actionType: "open" });
      assert.isFalse(state.windowOpened);
      assert.isTrue(state.focused);
      const invocation = SpaceNotificationActionSchema.parse(yield* Deferred.await(dispatched));
      assert.include(invocation, { spaceId: "personal", automationId });
    }),
);

it.effect(
  "shows uncovered chat attention in the background and opens it after Workbench is ready",
  () =>
    Effect.gen(function* () {
      const { state, shown, dispatched, applicationEvents, rendererReady, workbench, drain } =
        yield* setup;
      const approval = (sessionId: string) =>
        PubSub.publish(applicationEvents, {
          kind: "threadNotification",
          value: {
            type: "approval-requested",
            hostId: "local",
            conversation: {
              conversationId: `thread-for-${sessionId}`,
              runtimeSessionId: sessionId,
              title: "Approval",
              threadSource: null,
              parentThreadId: null,
              source: null,
              sideConversationParentNavigationPath: null,
            },
            requestId: sessionId,
            turnId: "turn-1",
            prompt: null,
          },
        });
      yield* approval("covered-session");
      yield* approval("uncovered-session");
      yield* drain;
      assert.lengthOf(shown, 1);
      const [item] = shown;
      assert.isNull(item!.origin);
      assert.isFalse(state.windowOpened);
      const click = {
        notificationId: item!.notification.id,
        actionId: null,
        actionType: "open",
      } as const;
      item!.click(click);
      assert.isTrue(state.windowOpened);
      assert.isFalse(yield* Deferred.isDone(dispatched));
      state.initialized = true;
      yield* PubSub.publish(rendererReady, workbench.webContents.id);
      const invocation = yield* Deferred.await(dispatched);
      assert.include(invocation, {
        spaceId: "personal",
        conversationId: "thread-for-uncovered-session",
        navigationPath: "session:uncovered-session/thread:thread-for-uncovered-session",
        requestId: "uncovered-session",
      });
    }),
);

it.effect(
  "classifies decision runs separately from managed chats and ordinary chat attention",
  () =>
    Effect.gen(function* () {
      const core = (managed: readonly string[]) =>
        ({
          workspace: {
            read: (request: { readonly kind: string; readonly session_id?: string }) =>
              Effect.succeed({
                value:
                  request.kind === "decision_run"
                    ? {
                        kind: "decision_run",
                        decision_run: request.session_id === "decision" ? {} : null,
                      }
                    : {
                        kind: "managed_chat",
                        managed: managed.includes(request.session_id ?? "") ? {} : null,
                      },
              }),
          },
        }) as never;
      assert.equal(yield* chatNotificationRole(core([]), "decision"), "decision");
      assert.equal(yield* chatNotificationRole(core(["work"]), "work"), "managed");
      assert.equal(yield* chatNotificationRole(core([]), "chat"), "chat");
    }),
);
