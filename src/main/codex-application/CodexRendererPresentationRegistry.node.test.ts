import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { make } from "./CodexRendererPresentationRegistry";

it.effect("retains foreground presentation until a client's last surface closes", () =>
  Effect.gen(function* () {
    const registry = yield* make;
    registry.setClientForegrounded("renderer-a", true);
    assert.isFalse(registry.isPresentedInForeground("thread-a"));
    registry.setPresented("thread-a", "renderer-a", "surface-one", true);
    registry.setPresented("thread-a", "renderer-a", "surface-two", true);
    registry.setPresented("thread-a", "renderer-b", "surface-three", true);
    registry.setPresented("thread-a", "renderer-a", "surface-one", false);
    assert.isTrue(registry.isPresentedInForeground("thread-a"));
    assert.strictEqual(registry.resolvePresentedSurfaceClient("thread-a"), "renderer-b");
    registry.setPresented("thread-a", "renderer-a", "surface-two", false);
    assert.isFalse(registry.isPresentedInForeground("thread-a"));
    assert.isTrue(registry.isClientPresenting("thread-a", "renderer-b"));
    assert.deepEqual(registry.setClientForegrounded("renderer-b", true), [
      { hostId: "local", conversationId: "thread-a" },
    ]);
    assert.isTrue(registry.isPresentedInForeground("thread-a"));
  }),
);

it.effect("a locked screen puts no window in front of the person until it unlocks", () =>
  Effect.gen(function* () {
    const registry = yield* make;
    registry.setClientForegrounded("renderer-a", true);
    registry.setPresented("thread-a", "renderer-a", "surface-a", true);
    registry.setPresented("thread-b", "renderer-b", "surface-b", true);
    assert.deepEqual(registry.setScreenLocked(true), [
      { hostId: "local", conversationId: "thread-a" },
    ]);
    assert.isFalse(registry.hasForegroundClient());
    assert.isFalse(registry.isPresentedInForeground("thread-a"));
    // Focus that changes behind the lock takes effect once it opens.
    registry.setClientForegrounded("renderer-b", true);
    registry.setClientForegrounded("renderer-a", false);
    assert.isFalse(registry.isPresentedInForeground("thread-b"));
    assert.deepEqual(registry.setScreenLocked(true), []);
    assert.deepEqual(registry.setScreenLocked(false), [
      { hostId: "local", conversationId: "thread-b" },
    ]);
    assert.isTrue(registry.isPresentedInForeground("thread-b"));
    assert.isFalse(registry.isPresentedInForeground("thread-a"));
  }),
);

it.effect(
  "retires one client's surfaces and admits a later connection with the same identity",
  () =>
    Effect.gen(function* () {
      const registry = yield* make;
      registry.setClientForegrounded("renderer-a", true);
      registry.setPresented("thread-a", "renderer-a", "surface-a", true);
      registry.setPresented("thread-b", "renderer-a", "surface-b", true);
      registry.setPresented("thread-a", "renderer-b", "surface-c", true);
      assert.deepEqual(registry.handleClientDisposed("renderer-a"), [
        { hostId: "local", conversationId: "thread-a" },
        { hostId: "local", conversationId: "thread-b" },
      ]);
      assert.isFalse(registry.hasForegroundClient());
      assert.isFalse(registry.isClientPresenting("thread-b", "renderer-a"));
      assert.isTrue(registry.isClientPresenting("thread-a", "renderer-b"));
      assert.isFalse(registry.setPresented("thread-a", "renderer-a", "stale", true).accepted);
      assert.deepEqual(registry.handleClientDisposed("renderer-a"), []);

      registry.handleClientConnected("renderer-a");
      assert.isFalse(registry.hasForegroundClient());
      assert.isFalse(registry.isClientPresenting("thread-a", "renderer-a"));
      registry.setClientForegrounded("renderer-a", true);
      assert.deepEqual(registry.setPresented("thread-a", "renderer-a", "new-surface", true), {
        accepted: true,
        presentedInForeground: true,
      });
      registry.handleClientConnected("renderer-a");
      assert.isTrue(registry.isClientPresenting("thread-a", "renderer-a"));
    }),
);

it.effect("closes presentation admission and clears all queries with its owning Scope", () =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const registry = yield* make.pipe(Effect.provideService(Scope.Scope, scope));
    registry.setClientForegrounded("renderer-a", true);
    registry.setPresented("thread-a", "renderer-a", "surface-a", true);
    yield* Scope.close(scope, Exit.void);
    registry.handleClientConnected("renderer-a");
    registry.handleClientConnected("renderer-b");
    assert.isFalse(registry.setPresented("thread-a", "renderer-b", "new-surface", true).accepted);
    assert.deepEqual(registry.setClientForegrounded("renderer-b", true), []);
    assert.deepEqual(registry.handleClientDisposed("renderer-a"), []);
    assert.isFalse(registry.hasForegroundClient());
    assert.isFalse(registry.isPresentedInForeground("thread-a"));
    assert.isFalse(registry.isClientPresenting("thread-a", "renderer-a"));
    assert.isNull(registry.resolvePresentedSurfaceClient("thread-a"));
  }),
);

it.effect("keeps presentation identity separate for matching threads on different hosts", () =>
  Effect.gen(function* () {
    const registry = yield* make;
    registry.setClientForegrounded("renderer-a", true);
    registry.setPresented("thread", "renderer-a", "surface", true, "local");
    assert.isTrue(registry.isPresentedInForeground("thread", "local"));
    assert.isFalse(registry.isPresentedInForeground("thread", "remote"));
    assert.isFalse(registry.isClientPresenting("thread", "renderer-a", "remote"));
    registry.setPresented("thread", "renderer-a", "surface", true, "remote");
    registry.clearConversation("thread", "local");
    assert.isFalse(registry.isPresentedInForeground("thread", "local"));
    assert.isTrue(registry.isPresentedInForeground("thread", "remote"));
    assert.deepEqual(registry.handleClientDisposed("renderer-a"), [
      { hostId: "remote", conversationId: "thread" },
    ]);
  }),
);

it.effect("publishes the desktop foreground set through presentation and window changes", () =>
  Effect.gen(function* () {
    const registry = yield* make;
    const snapshots = yield* Queue.unbounded<ReturnType<typeof registry.foregroundConversations>>();
    yield* registry.foregroundConversationChanges.pipe(
      Stream.runForEach((snapshot) => Queue.offer(snapshots, snapshot)),
      Effect.forkScoped({ startImmediately: true }),
    );
    const take = Queue.take(snapshots);
    assert.deepEqual(yield* take, []);

    const local = { hostId: "local", conversationId: "thread" };
    const remote = { hostId: "remote", conversationId: "thread" };
    registry.setClientForegrounded("renderer-a", true);
    registry.setPresented("thread", "renderer-a", "primary", true);
    registry.setPresented("thread", "renderer-b", "primary", true, "remote");
    const first = yield* take;
    assert.deepEqual(first, [local]);

    registry.setPresented("thread", "renderer-a", "secondary", true);
    registry.setPresented("thread", "renderer-a", "primary", false);
    assert.strictEqual(registry.foregroundConversations(), first);

    // A burst still leaves every observer with the current set, including a late subscriber.
    registry.setScreenLocked(true);
    registry.setClientForegrounded("renderer-b", true);
    registry.setClientForegrounded("renderer-a", false);
    registry.setScreenLocked(false);
    registry.handleClientDisposed("renderer-b");
    assert.deepEqual(yield* take, []);
    assert.deepEqual(yield* take, [remote]);
    assert.deepEqual(yield* take, []);

    registry.setClientForegrounded("renderer-a", true);
    assert.deepEqual(yield* take, [local]);
    const late = yield* Stream.runHead(registry.foregroundConversationChanges);
    assert.deepEqual(Option.getOrUndefined(late), [local]);

    registry.setPresented("thread", "renderer-a", "secondary", false);
    assert.deepEqual(yield* take, []);
    registry.setPresented("thread", "renderer-a", "primary", true);
    assert.deepEqual(yield* take, [local]);
    registry.clearConversation("thread");
    assert.deepEqual(yield* take, []);
  }),
);
