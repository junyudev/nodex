import { describe } from "vite-plus/test";
import { ASYNC_WAIT_TIMEOUT_MS } from "../../../config/test-timeouts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { assert, it } from "@effect/vitest";
import type { CodexServerNotification } from "../codex-runtime/CodexApplicationProtocol";
import { makeRemoteHostedPipPreferences } from "../remote-hosted-pip-preference-store";
import {
  RemoteHostedPipRuntime,
  RemoteHostedPipNativeSessionResolutionError,
  testLayer,
  type RemoteHostedPipCodexOccurrence,
  type RemoteHostedPipNativePort,
  type RuntimeDesktopActivityTarget,
} from "./RemoteHostedPipRuntime";

import * as PubSub from "effect/PubSub";
import type { BrowserSidebarEvent } from "../browser/BrowserSidebarEventHub";
import { BrowserUseRuntime, testLayer as testLayerBrowserUseRuntime } from "./BrowserUseRuntime";
import { BrowserApplication } from "../browser-application/BrowserApplication";
import { BrowserProfileRuntime } from "./BrowserProfileRuntime";
import { BrowserPresentationRuntime, live } from "./BrowserPresentationRuntime";
import { BrowserSiteStatusRuntime } from "./BrowserSiteStatusRuntime";

describe("RemoteHostedPipRuntime", () => {
  const notification = (value: unknown): CodexServerNotification =>
    value as CodexServerNotification;

  const browserNotification = (
    threadId: string,
    browserId: string,
    surface: Record<string, unknown>,
    turnId = "turn-1",
  ): CodexServerNotification =>
    notification({
      method: "item/completed",
      params: {
        item: {
          id: `item-${browserId}`,
          result: {
            _meta: {
              "codex/toolSurface": {
                backend: "iab",
                browserId,
                kind: "browserUse",
                ...surface,
              },
            },
          },
          server: "node_repl",
          type: "mcpToolCall",
        },
        threadId,
        turnId,
      },
    });

  const computerNotification = (
    method: "item/completed" | "item/started",
    threadId: string,
    turnId = "turn-1",
  ): CodexServerNotification =>
    notification({
      method,
      params: {
        item: { id: "computer-1", server: "computer-use", type: "mcpToolCall" },
        threadId,
        turnId,
      },
    });

  const occurrence = (
    value: CodexServerNotification,
    overrides: Partial<RemoteHostedPipCodexOccurrence> = {},
  ): RemoteHostedPipCodexOccurrence => ({
    generation: 1,
    hostId: "physical-local",
    notification: value,
    occurrenceId: "occurrence-1",
    occurrenceToken: 1,
    ...overrides,
  });

  const pngDataUrl = (width = 1, height = 1): string => {
    const bytes = Buffer.alloc(24);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes, 0);
    bytes.write("IHDR", 12, "ascii");
    bytes.writeUInt32BE(width, 16);
    bytes.writeUInt32BE(height, 20);
    return `data:image/png;base64,${bytes.toString("base64")}`;
  };

  const settleWorker = Effect.gen(function* () {
    for (let index = 0; index < 8; index += 1) yield* Effect.yieldNow;
  });

  const makeHarness = Effect.fn("RemoteHostedPipRuntimeTest.makeHarness")(function* (input?: {
    readonly isChromeExtensionConnected?: (
      browserFamily: string,
      extensionInstanceId: string,
    ) => boolean;
    readonly native?: Partial<RemoteHostedPipNativePort>;
    readonly resolveChromeBrowserIconPath?: (browserFamily: string) => string | null;
    readonly resolve?: (
      threadId: string,
    ) => Effect.Effect<string | null, RemoteHostedPipNativeSessionResolutionError>;
  }) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "nodex-remote-pip-"));
    const preferences = makeRemoteHostedPipPreferences(path.join(root, "preferences.json"));
    const scope = yield* Scope.make();
    yield* Scope.addFinalizer(
      scope,
      Effect.sync(() => fs.rmSync(root, { force: true, recursive: true })),
    );
    const context = yield* Layer.buildWithScope(
      testLayer({
        browserUseStateSignals: Stream.empty,
        legacy: {
          getAlwaysHide: preferences.readAlwaysHide,
          handleBrowserUseStateSnapshot: () => undefined,
          setAlwaysHide: (value) => {
            preferences.writeAlwaysHide(value);
          },
        },
        ...(input?.isChromeExtensionConnected
          ? { isChromeExtensionConnected: input.isChromeExtensionConnected }
          : {}),
        localHostId: "physical-local",
        preferences,
        ...(input?.native ? { native: input.native } : {}),
        ...(input?.resolveChromeBrowserIconPath
          ? { resolveChromeBrowserIconPath: input.resolveChromeBrowserIconPath }
          : {}),
        ...(input?.resolve ? { resolveNativeSession: input.resolve } : {}),
      }),
      scope,
    );
    return { runtime: Context.get(context, RemoteHostedPipRuntime), scope };
  });

  it.effect("admits only the captured physical local host and durable local Codex owner", () =>
    Effect.gen(function* () {
      const upserts: string[] = [];
      const resolutions: string[] = [];
      const { runtime, scope } = yield* makeHarness({
        native: {
          upsertBrowserPresentation: (input) => {
            upserts.push(input.presentationId);
            return Effect.succeed(true);
          },
        },
        resolve: (threadId) =>
          Effect.sync(() => {
            resolutions.push(threadId);
            return threadId === "acp-thread" ? null : "core-session";
          }),
      });
      const image = { screenshot: { tabId: "1", url: pngDataUrl() } };

      yield* runtime.observeCodexOccurrence(
        occurrence(browserNotification("thread-1", "browser-1", image), { hostId: "local" }),
      );
      yield* runtime.observeCodexOccurrence(
        occurrence(browserNotification("acp-thread", "browser-1", image)),
      );
      yield* runtime.observeCodexOccurrence(
        occurrence(browserNotification("thread-1", "browser-1", image), { generation: 2 }),
      );
      yield* settleWorker;
      yield* runtime.observeCodexOccurrence(
        occurrence(browserNotification("thread-1", "browser-1", image), {
          generation: 2,
          occurrenceToken: 2,
        }),
      );
      yield* runtime.observeCodexOccurrence(
        occurrence(browserNotification("thread-1", "stale", image), { generation: 1 }),
      );
      yield* settleWorker;

      assert.deepEqual(resolutions, ["acp-thread", "thread-1"]);
      assert.deepEqual(upserts, [
        'browser:["thread-1","browser-1","1"]',
        'browser:["thread-1","browser-1","1"]',
      ]);
      assert.deepEqual(yield* runtime.resolveBrowserPresentation(upserts[0]!), {
        backend: "iab",
        browserFamily: null,
        browserId: "browser-1",
        extensionInstanceId: null,
        presentationId: upserts[0],
        tabId: "1",
        threadId: "thread-1",
      });
      assert.deepEqual((yield* runtime.snapshot).activeTaskIds, ["thread-1"]);
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.effect("a stale native Turn cannot complete or revive its replacement", () =>
    Effect.gen(function* () {
      const { runtime, scope } = yield* makeHarness();
      const completed = (id: string) =>
        occurrence(
          notification({
            method: "turn/completed",
            params: { threadId: "thread-1", turn: { id, status: "completed" } },
          }),
        );

      yield* runtime.observeCodexOccurrence(
        occurrence(computerNotification("item/started", "thread-1", "old")),
      );
      yield* runtime.observeCodexOccurrence(
        occurrence(browserNotification("thread-1", "browser-2", { openTabIds: ["1"] }, "new")),
      );
      yield* runtime.observeCodexOccurrence(completed("old"));
      assert.deepEqual((yield* runtime.snapshot).activeTaskIds, ["thread-1"]);

      yield* runtime.observeCodexOccurrence(completed("new"));
      yield* runtime.observeCodexOccurrence(
        occurrence(computerNotification("item/started", "thread-1", "old")),
      );
      assert.deepEqual((yield* runtime.snapshot).activeTaskIds, []);
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.effect(
    "retires a disconnected generation and never reactivates it from late occurrences",
    () =>
      Effect.gen(function* () {
        const invalidated: string[] = [];
        const { runtime, scope } = yield* makeHarness({
          native: {
            invalidateBrowserPresentation: (id) => {
              invalidated.push(id);
              return Effect.succeed(true);
            },
          },
        });
        yield* runtime.observeCodexOccurrence(
          occurrence(
            browserNotification("thread-1", "browser-1", {
              screenshot: { tabId: "1", url: pngDataUrl() },
            }),
          ),
        );
        yield* settleWorker;
        yield* runtime.retireLocalCodexHost("connection-lost");
        yield* runtime.observeCodexOccurrence(
          occurrence(browserNotification("thread-1", "browser-2", { openTabIds: ["2"] })),
        );

        assert.deepEqual((yield* runtime.snapshot).activeTaskIds, []);
        assert.deepEqual(invalidated, ['browser:["thread-1","browser-1","1"]']);
        assert.isNull(yield* runtime.resolveBrowserPresentation(invalidated[0]!));
        yield* Scope.close(scope, Exit.void);
      }),
  );

  it.effect(
    "records bounded content-free diagnostics for images rejected before native decode",
    () =>
      Effect.gen(function* () {
        let nativeUpsertCount = 0;
        const { runtime, scope } = yield* makeHarness({
          native: {
            upsertBrowserPresentation: () =>
              Effect.sync(() => {
                nativeUpsertCount += 1;
                return true;
              }),
          },
        });
        yield* runtime.observeCodexOccurrence(
          occurrence(
            browserNotification("thread-sensitive", "browser-1", {
              screenshot: { tabId: "1", url: "data:image/gif;base64,R0lGODlh" },
            }),
          ),
        );
        yield* settleWorker;

        assert.strictEqual(nativeUpsertCount, 0);
        const entries = yield* runtime.diagnosticSnapshot;
        assert.deepEqual(
          entries.map(({ operation, result, source }) => ({ operation, result, source })),
          [{ operation: "validate-image", result: "unsupported-mime", source: "browser-use" }],
        );
        assert.notProperty(entries[0] ?? {}, "taskId");
        assert.match(entries[0]?.taskHash ?? "", /^[a-f0-9]{16}$/u);
        yield* Scope.close(scope, Exit.void);
      }),
  );

  it.effect("does not hold the causal state lock while native image decode is pending", () =>
    Effect.gen(function* () {
      const nativeStarted = yield* Deferred.make<void>();
      const releaseNative = yield* Deferred.make<boolean>();
      const { runtime, scope } = yield* makeHarness({
        native: {
          upsertBrowserPresentation: () =>
            Deferred.succeed(nativeStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseNative)),
            ),
        },
      });
      yield* runtime.observeCodexOccurrence(
        occurrence(
          browserNotification("thread-1", "browser-1", {
            screenshot: { tabId: "1", url: pngDataUrl() },
          }),
        ),
      );
      yield* Deferred.await(nativeStarted);

      yield* runtime
        .observeCodexOccurrence(occurrence(computerNotification("item/started", "thread-2")))
        .pipe(Effect.timeout(ASYNC_WAIT_TIMEOUT_MS));
      assert.deepEqual((yield* runtime.snapshot).activeTaskIds, ["thread-1", "thread-2"]);

      yield* Deferred.succeed(releaseNative, false);
      yield* settleWorker;
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.effect("routes and releases a presentation by its exact connected Chrome instance", () =>
    Effect.gen(function* () {
      const connectedChecks: Array<{ browserFamily: string; extensionInstanceId: string }> = [];
      const invalidated: string[] = [];
      const upserts: Array<{
        appIconPath: string | null;
        dataUrl: string;
        presentationId: string;
      }> = [];
      const { runtime, scope } = yield* makeHarness({
        isChromeExtensionConnected: (browserFamily, extensionInstanceId) => {
          connectedChecks.push({ browserFamily, extensionInstanceId });
          return browserFamily === "chrome" && extensionInstanceId === "profile-a";
        },
        native: {
          invalidateBrowserPresentation: (presentationId) => {
            invalidated.push(presentationId);
            return Effect.succeed(true);
          },
          upsertBrowserPresentation: ({ appIconPath, dataUrl, presentationId }) => {
            upserts.push({ appIconPath, dataUrl, presentationId });
            return Effect.succeed(true);
          },
        },
        resolveChromeBrowserIconPath: (browserFamily) =>
          browserFamily === "chrome" ? "/verified/chrome.png" : null,
      });
      const firstImage = pngDataUrl(1, 1);
      const latestImage = pngDataUrl(2, 1);
      yield* runtime.observeCodexOccurrence(
        occurrence(
          browserNotification("thread-1", "browser-1", {
            backend: "chrome",
            browserFamily: "chrome",
            extensionInstanceId: "profile-a",
            screenshot: { tabId: "7", url: firstImage },
          }),
        ),
      );
      yield* runtime.observeCodexOccurrence(
        occurrence(
          browserNotification("thread-1", "browser-1", {
            backend: "chrome",
            browserFamily: "chrome",
            extensionInstanceId: "profile-a",
            screenshot: { tabId: "7", url: latestImage },
          }),
          { occurrenceToken: 2 },
        ),
      );
      yield* settleWorker;

      assert.strictEqual(upserts.at(-1)?.dataUrl, latestImage);
      assert.strictEqual(upserts.at(-1)?.appIconPath, "/verified/chrome.png");
      const target = yield* runtime.resolveBrowserPresentation(upserts.at(-1)!.presentationId);
      assert.deepEqual(target, {
        backend: "chrome",
        browserFamily: "chrome",
        browserId: "browser-1",
        extensionInstanceId: "profile-a",
        presentationId: upserts.at(-1)!.presentationId,
        tabId: "7",
        threadId: "thread-1",
      });
      assert.strictEqual((yield* runtime.snapshot).retainedPresentationCount, 1);

      yield* runtime.releaseChromeExtensionInstance({
        browserFamily: "edge",
        extensionInstanceId: "profile-a",
      });
      assert.deepEqual(
        yield* runtime.resolveBrowserPresentation(upserts.at(-1)!.presentationId),
        target,
      );
      yield* runtime.releaseChromeExtensionInstance({
        browserFamily: "chrome",
        extensionInstanceId: "profile-a",
      });
      assert.deepEqual(invalidated, [upserts.at(-1)!.presentationId]);
      assert.isNull(yield* runtime.resolveBrowserPresentation(upserts.at(-1)!.presentationId));
      assert.strictEqual((yield* runtime.snapshot).retainedPresentationCount, 0);
      assert.isAtLeast(connectedChecks.length, 4);
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.effect("keeps CDP screenshots display-only without registering a click target", () =>
    Effect.gen(function* () {
      const upserts: string[] = [];
      const { runtime, scope } = yield* makeHarness({
        native: {
          upsertBrowserPresentation: ({ presentationId }) => {
            upserts.push(presentationId);
            return Effect.succeed(true);
          },
        },
      });

      yield* runtime.observeCodexOccurrence(
        occurrence(
          browserNotification("thread-1", "browser-1", {
            backend: "cdp",
            screenshot: { tabId: "7", url: pngDataUrl() },
          }),
        ),
      );
      yield* settleWorker;

      assert.strictEqual(upserts.length, 1);
      assert.strictEqual((yield* runtime.snapshot).retainedPresentationCount, 1);
      assert.isNull(yield* runtime.resolveBrowserPresentation(upserts[0]!));
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.effect("rejects Chrome surfaces without an exact connected family and instance", () =>
    Effect.gen(function* () {
      const upserts: string[] = [];
      const { runtime, scope } = yield* makeHarness({
        isChromeExtensionConnected: (browserFamily, extensionInstanceId) =>
          browserFamily === "chrome" && extensionInstanceId === "profile-a",
        native: {
          upsertBrowserPresentation: ({ presentationId }) => {
            upserts.push(presentationId);
            return Effect.succeed(true);
          },
        },
      });
      for (const [browserFamily, extensionInstanceId, browserId] of [
        ["edge", "profile-a", "wrong-family"],
        ["chrome", "profile-b", "wrong-instance"],
        ["chrome", "profile-a", "connected"],
      ] as const) {
        yield* runtime.observeCodexOccurrence(
          occurrence(
            browserNotification("thread-1", browserId, {
              backend: "chrome",
              browserFamily,
              extensionInstanceId,
              screenshot: { tabId: "7", url: pngDataUrl() },
            }),
          ),
        );
      }
      yield* settleWorker;

      assert.strictEqual(upserts.length, 1);
      assert.strictEqual(upserts[0], 'browser:["thread-1","connected","7"]');
      assert.deepEqual((yield* runtime.snapshot).activeTaskIds, ["thread-1"]);
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.effect("accepts terminal Chrome cleanup after the exact instance disconnects", () =>
    Effect.gen(function* () {
      let connected = true;
      const invalidated: string[] = [];
      const upserts: string[] = [];
      const { runtime, scope } = yield* makeHarness({
        isChromeExtensionConnected: () => connected,
        native: {
          invalidateBrowserPresentation: (presentationId) => {
            invalidated.push(presentationId);
            return Effect.succeed(true);
          },
          upsertBrowserPresentation: ({ presentationId }) => {
            upserts.push(presentationId);
            return Effect.succeed(true);
          },
        },
      });
      const chromeSurface = {
        backend: "chrome",
        browserFamily: "chrome",
        extensionInstanceId: "profile-a",
      } as const;
      yield* runtime.observeCodexOccurrence(
        occurrence(
          browserNotification("thread-1", "browser-1", {
            ...chromeSurface,
            screenshot: { tabId: "7", url: pngDataUrl() },
          }),
        ),
      );
      yield* settleWorker;
      assert.strictEqual((yield* runtime.snapshot).retainedPresentationCount, 1);

      connected = false;
      yield* runtime.observeCodexOccurrence(
        occurrence(
          browserNotification("thread-1", "browser-1", {
            ...chromeSurface,
            sessionEnded: true,
          }),
          { occurrenceToken: 2 },
        ),
      );

      assert.deepEqual(invalidated, [upserts[0]]);
      assert.isNull(yield* runtime.resolveBrowserPresentation(upserts[0]!));
      assert.deepEqual((yield* runtime.snapshot).activeTaskIds, []);
      assert.strictEqual((yield* runtime.snapshot).retainedPresentationCount, 0);
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.effect("retires settled Codex cohorts without synthesizing native completion", () =>
    Effect.gen(function* () {
      const completed: string[] = [];
      const invalidated: string[] = [];
      const { runtime, scope } = yield* makeHarness({
        native: {
          completeThread: (threadId) => {
            completed.push(threadId);
            return Effect.succeed(true);
          },
          invalidateBrowserPresentation: (presentationId) => {
            invalidated.push(presentationId);
            return Effect.succeed(true);
          },
        },
      });
      yield* runtime.setTaskVisibility("thread-1", "hidden");
      yield* runtime.setTaskVisibility("thread-2", "hidden");
      yield* runtime.observeCodexOccurrence(
        occurrence(
          browserNotification("thread-1", "browser-1", {
            screenshot: { tabId: "1", url: pngDataUrl() },
          }),
        ),
      );
      yield* runtime.observeCodexOccurrence(
        occurrence(computerNotification("item/started", "thread-2")),
      );
      yield* settleWorker;

      yield* runtime.retireTasks({
        action: "archive",
        threadIds: ["thread-1", "thread-2"],
      });

      const archived = yield* runtime.snapshot;
      assert.deepEqual(archived.activeTaskIds, []);
      assert.strictEqual(archived.retainedPresentationCount, 0);
      assert.deepEqual(archived.taskVisibilities, {
        "thread-1": "hidden",
        "thread-2": "hidden",
      });
      assert.deepEqual(completed, []);
      assert.deepEqual(invalidated, ['browser:["thread-1","browser-1","1"]']);

      yield* runtime.observeCodexOccurrence(
        occurrence(browserNotification("thread-1", "browser-1", { openTabIds: ["1"] })),
      );
      assert.deepEqual((yield* runtime.snapshot).activeTaskIds, []);
      yield* runtime.observeCodexOccurrence(
        occurrence(
          browserNotification(
            "thread-1",
            "browser-1",
            {
              screenshot: { tabId: "1", url: pngDataUrl() },
            },
            "turn-2",
          ),
          { occurrenceToken: 2 },
        ),
      );
      yield* runtime.observeCodexOccurrence(
        occurrence(computerNotification("item/started", "thread-2", "turn-2"), {
          occurrenceToken: 2,
        }),
      );
      yield* settleWorker;
      yield* runtime.retireTasks({
        action: "delete",
        threadIds: ["thread-1", "thread-2"],
      });

      const deleted = yield* runtime.snapshot;
      assert.deepEqual(deleted.activeTaskIds, []);
      assert.strictEqual(deleted.retainedPresentationCount, 0);
      assert.deepEqual(deleted.taskVisibilities, {});
      assert.deepEqual(completed, []);
      assert.deepEqual(invalidated, [
        'browser:["thread-1","browser-1","1"]',
        'browser:["thread-1","browser-1","1"]',
      ]);
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.effect("persists one visibility batch with one monotonic, idempotent revision", () =>
    Effect.gen(function* () {
      const { runtime, scope } = yield* makeHarness();
      const initial = yield* runtime.snapshot;
      yield* runtime.setTaskVisibilities(["thread-1", "thread-2"], "hidden");
      const hidden = yield* runtime.snapshot;
      yield* runtime.setTaskVisibilities(["thread-1", "thread-2"], "hidden");
      const duplicate = yield* runtime.snapshot;
      yield* runtime.deleteTaskVisibility("thread-1");
      const deleted = yield* runtime.snapshot;

      assert.strictEqual(hidden.revision, initial.revision + 1);
      assert.deepEqual(hidden.taskVisibilities, {
        "thread-1": "hidden",
        "thread-2": "hidden",
      });
      assert.strictEqual(duplicate.revision, hidden.revision);
      assert.isAbove(deleted.revision, duplicate.revision);
      assert.deepEqual(deleted.taskVisibilities, { "thread-2": "hidden" });
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.effect(
    "Runtime activity uses the root Thread for visibility and the Desktop session for native content",
    () =>
      Effect.gen(function* () {
        const upserts: string[] = [];
        const invalidations: [string, string][] = [];
        const { runtime, scope } = yield* makeHarness({
          native: {
            upsertBrowserPresentation: ({ threadId }) =>
              Effect.sync(() => {
                upserts.push(threadId);
                return true;
              }),
            invalidateTurn: (threadId, turnId) =>
              Effect.sync(() => {
                invalidations.push([threadId, turnId]);
                return true;
              }),
          },
        });
        const taskId = "thread:root";
        const target: RuntimeDesktopActivityTarget = {
          source: {
            kind: "runtime",
            runtimeId: "runtime",
            generation: "lease-a",
            threadId: taskId,
            runId: "run:one",
            attemptId: "attempt:one",
          },
          desktopSessionId: "desktop-session",
          turnId: "desktop-turn",
          turnKey: "desktop-turn",
        };
        const begin = (target: RuntimeDesktopActivityTarget, current = true) =>
          runtime.observeRuntimeActivity(
            { ...target, taskId, kind: "turn-started", sessionId: "session" },
            () => current,
          );
        const browser = (target: RuntimeDesktopActivityTarget, dataUrl: string) =>
          runtime.observeRuntimeActivity(
            {
              ...target,
              taskId,
              kind: "browser-use",
              surface: {
                backend: "iab",
                browserId: "browser-a",
                openTabIds: ["1"],
                screenshot: { tabId: "1", url: dataUrl },
              },
            },
            () => true,
          );
        const computer = runtime.observeRuntimeActivity(
          {
            ...target,
            taskId,
            kind: "computer-use",
            active: true,
            itemId: "computer",
          },
          () => true,
        );
        yield* browser(target, pngDataUrl());
        assert.deepEqual((yield* runtime.snapshot).activeTaskIds, []);
        yield* begin(target);
        yield* browser(target, pngDataUrl(8193, 1));
        yield* settleWorker;
        assert.isEmpty(upserts);
        yield* browser(target, pngDataUrl());
        yield* settleWorker;
        assert.deepEqual(upserts, [target.desktopSessionId]);
        assert.deepEqual((yield* runtime.snapshot).activeTaskIds, [taskId]);
        assert.include(
          yield* runtime.resolveBrowserPresentation('browser:["thread:root","browser-a","1"]'),
          { threadId: target.desktopSessionId, tabId: "1" },
        );
        assert.deepEqual(yield* runtime.activeChatPreviews, { session: "shown" });
        yield* runtime.setChatPreviewVisibility(target.desktopSessionId, "hidden");
        assert.deepEqual((yield* runtime.snapshot).taskVisibilities, {});
        yield* runtime.setNativeTaskVisibilities([target.desktopSessionId], "hidden");
        assert.deepEqual(yield* runtime.activeChatPreviews, { session: "hidden" });
        yield* runtime.setChatPreviewVisibility("session", "shown");
        assert.deepEqual((yield* runtime.snapshot).taskVisibilities, { [taskId]: "shown" });
        assert.deepEqual(yield* runtime.activeChatPreviews, { session: "shown" });

        yield* runtime.observeCodexOccurrence(
          occurrence(computerNotification("item/started", "native-thread")),
        );
        yield* runtime.retireLocalCodexHost("connection-lost");
        assert.deepEqual((yield* runtime.snapshot).activeTaskIds, [taskId]);
        yield* computer;
        yield* runtime.retireRuntimeLease(target.source.runtimeId, target.source.generation);
        assert.deepEqual(invalidations, [
          ["native-thread", "turn-1"],
          [target.desktopSessionId, target.turnId],
        ]);
        assert.deepEqual((yield* runtime.snapshot).activeTaskIds, []);
        assert.strictEqual((yield* runtime.snapshot).retainedPresentationCount, 0);
        assert.deepEqual(yield* runtime.activeChatPreviews, {});
        yield* begin(target, false);
        yield* browser(target, pngDataUrl());
        assert.deepEqual((yield* runtime.snapshot).activeTaskIds, []);

        const replacement = {
          ...target,
          source: { ...target.source, generation: "lease-b", attemptId: "attempt:two" },
          turnId: "new-turn",
          turnKey: "new-turn",
        };
        yield* begin(replacement);
        yield* browser(replacement, pngDataUrl());
        yield* runtime.observeRuntimeActivity(
          { ...target, kind: "turn-ended", completed: true },
          () => true,
        );
        assert.deepEqual((yield* runtime.snapshot).activeTaskIds, [taskId]);
        yield* runtime.retireTasks({ action: "archive", threadIds: [taskId] });
        yield* browser(replacement, pngDataUrl());
        assert.deepEqual((yield* runtime.snapshot).activeTaskIds, []);
        assert.deepEqual((yield* runtime.snapshot).taskVisibilities, { [taskId]: "shown" });
        yield* runtime.retireTasks({ action: "delete", threadIds: [taskId] });
        assert.deepEqual((yield* runtime.snapshot).taskVisibilities, {});
        yield* Scope.close(scope, Exit.void);
      }),
  );
});

describe("BrowserUseRuntime", () => {
  const testLayer = testLayerBrowserUseRuntime;
  it.effect("owns Browser Use routing, turn lifecycle, and physical registry with its Scope", () =>
    Effect.gen(function* () {
      const events: string[] = [];
      let registryReleased = 0;
      let chromeProviderReady = false;
      const browserEvents = yield* PubSub.unbounded<BrowserSidebarEvent>();
      const registry = {
        availableBackends: () => ["iab"] as const,
        captureRoute: (route: { codexSessionId: string }) =>
          Effect.sync(() => void events.push(`capture:${route.codexSessionId}`)),
        focusPresentation: ({ tabId }: { tabId: number }) =>
          Effect.sync(() => {
            events.push(`focus:${tabId}`);
            return true;
          }),
        notifyCursorArrived: () => Effect.sync(() => void events.push("cursor")),
        releaseOwner: () => Effect.sync(() => void events.push("release-owner")),
        releaseSession: (sessionId: string) =>
          Effect.sync(() => void events.push(`release-session:${sessionId}`)),
        endSessionActivity: () => Effect.void,
        turnLost: () => Effect.void,
        turnEnded: ({ turnId }: { turnId: string }) =>
          Effect.sync(() => void events.push(`turn-ended:${turnId}`)),
        turnStarted: ({ turnId }: { turnId: string }) =>
          Effect.sync(() => void events.push(`turn-started:${turnId}`)),
      };
      const scope = yield* Scope.make();
      const context = yield* Layer.buildWithScope(
        testLayer({
          browserEvents: Stream.fromPubSub(browserEvents),
          chromeProviderReady: () => chromeProviderReady,
          makeRegistry: Effect.addFinalizer(() =>
            Effect.sync(() => {
              registryReleased += 1;
            }),
          ).pipe(Effect.as(registry)),
          releaseCredentialOwner: () =>
            Effect.sync(() => void events.push("release-credential-owner")),
        }),
        scope,
      );
      const runtime = Context.get(context, BrowserUseRuntime);

      assert.deepEqual(runtime.availableBackends(), ["iab"]);
      chromeProviderReady = true;
      assert.deepEqual(runtime.availableBackends(), ["iab", "chrome"]);
      chromeProviderReady = false;
      yield* runtime.captureRoute({
        browserConversationId: "conversation",
        browserViewScopeId: "scope",
        codexSessionId: "session",
        ownerWebContentsId: 1,
        projectId: null,
      });
      yield* runtime.promoteRoute({
        browserConversationId: "conversation",
        browserViewScopeId: "scope",
        codexSessionId: "promoted-session",
        projectId: "project",
      });
      assert.isTrue(yield* runtime.focusPresentation({ sessionId: "promoted-session", tabId: 7 }));
      yield* runtime.turnStarted({ sessionId: "promoted-session", turnId: "turn-1" });
      yield* runtime.turnEnded({ sessionId: "promoted-session", turnId: "turn-1" });
      yield* runtime.releaseSession("promoted-session");
      yield* PubSub.publish(browserEvents, {
        kind: "browserUseOwnerReleased",
        value: { ownerWebContentsId: 1 },
      });
      yield* PubSub.publish(browserEvents, {
        kind: "browserUseCursorArrived",
        value: {
          browserConversationId: "conversation",
          browserViewScopeId: "scope",
          browserTabId: "tab",
          moveSequence: 1,
          ownerWebContentsId: 1,
        },
      });
      yield* Effect.yieldNow;
      assert.includeMembers(events, [
        "capture:session",
        "capture:promoted-session",
        "focus:7",
        "cursor",
        "release-credential-owner",
        "release-owner",
        "release-session:promoted-session",
        "turn-ended:turn-1",
        "turn-started:turn-1",
      ]);
      assert.isTrue(
        Exit.isFailure(
          yield* Effect.exit(
            runtime.promoteRoute({
              browserConversationId: "conversation",
              browserViewScopeId: "scope",
              codexSessionId: "released-session",
              projectId: "project",
            }),
          ),
        ),
      );

      yield* Scope.close(scope, Exit.void);
      assert.strictEqual(registryReleased, 1);
    }),
  );
});

describe("BrowserPresentationRuntime", () => {
  it.effect(
    "coordinates Browser policy, downloads, and route capture through final capabilities",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const baseCommands: string[] = [];
          const capturedSessions: string[] = [];
          let downloadClears = 0;
          const browser = BrowserApplication.of({
            applyCommand: (command: { readonly type: string }) =>
              Effect.sync(() => {
                baseCommands.push(command.type);
                return { ok: true as const };
              }),
            clearBrowsingData: () => Effect.succeed({ ok: true as const }),
            projection: {
              getTab: () => ({ url: "https://blocked.example/" }),
            },
          } as unknown as BrowserApplication["Service"]);
          const context = yield* Layer.build(
            live.pipe(
              Layer.provide(
                Layer.mergeAll(
                  Layer.succeed(BrowserApplication, browser),
                  Layer.succeed(
                    BrowserProfileRuntime,
                    BrowserProfileRuntime.of({
                      credentials: {} as never,
                      download: {
                        clearHistory: Effect.sync(() => {
                          downloadClears += 1;
                        }),
                      } as never,
                      extensions: {} as never,
                      localServerPreferences: {} as never,
                      policy: {} as never,
                      profileImport: {} as never,
                      siteInfo: {} as never,
                    }),
                  ),
                  Layer.succeed(
                    BrowserSiteStatusRuntime,
                    BrowserSiteStatusRuntime.of({
                      cachedCommentModeBlocked: () => true,
                      isCommentModeBlocked: () => Effect.succeed(true),
                    }),
                  ),
                  Layer.succeed(
                    BrowserUseRuntime,
                    BrowserUseRuntime.of({
                      readConnectedBrowsers: Effect.succeed([]),
                      availableBackends: () => [],
                      captureRoute: (route) =>
                        Effect.sync(() => {
                          capturedSessions.push(route.codexSessionId);
                        }),
                      focusPresentation: () => Effect.succeed(false),
                      promoteRoute: () => Effect.void,
                      releaseSession: () => Effect.void,
                      endSessionActivity: () => Effect.void,
                      turnLost: () => Effect.void,
                      turnEnded: () => Effect.void,
                      turnStarted: () => Effect.void,
                    }),
                  ),
                ),
              ),
            ),
          );
          const runtime = Context.get(context, BrowserPresentationRuntime);

          assert.deepEqual(
            yield* runtime.applyCommand({
              type: "set-interaction-mode",
              browserConversationId: "conversation",
              browserViewScopeId: "scope",
              browserTabId: "tab",
              mode: "comment",
            }),
            { ok: false, message: "Comment mode is unavailable for this site." },
          );
          assert.deepEqual(baseCommands, []);

          assert.deepEqual(
            yield* runtime.applyCommand(
              {
                type: "capture-browser-use-route",
                browserConversationId: "conversation",
                browserViewScopeId: "scope",
                codexSessionId: "session",
                projectId: "project",
              },
              { ownerWebContentsId: 7 },
            ),
            { ok: true },
          );
          assert.deepEqual(capturedSessions, ["session"]);

          assert.deepEqual(yield* runtime.clearBrowsingData("downloads"), { ok: true });
          assert.strictEqual(downloadClears, 1);
        }),
      ),
  );
});
