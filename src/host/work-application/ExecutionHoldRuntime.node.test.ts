import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { TestClock } from "effect/testing";
import type { AgentRuntimeConnectionState } from "../../shared/agent-runtime-api";
import { AgentRuntimeApplication } from "../../main/agent-runtime/AgentRuntimeApplication";
import { AgentRuntimeSupervisor } from "../../main/agent-runtime/AgentRuntimeSupervisor";
import { DatabaseNotifierRuntime, headless } from "../../main/host-runtime/DatabaseNotifierRuntime";
import { live } from "./ExecutionHoldRuntime";
import { makeExecutionHoldReconciler } from "./reconcile-execution-holds";

it.effect("keeps a 600-binding Runtime idle after hold changes", () =>
  Effect.gen(function* () {
    const state = yield* SubscriptionRef.make<AgentRuntimeConnectionState>({
      status: "ready",
      generation: "first",
    });
    const bindings = Array.from({ length: 600 }, (_, i) => ({
      session_id: `chat-${i}`,
      runtime_thread_id: `thread-${i}`,
    }));
    const bySession = new Map(bindings.map((binding) => [binding.session_id, binding]));
    const sessionByThread = new Map(
      bindings.map((binding) => [binding.runtime_thread_id, binding.session_id]),
    );
    const policy = new Map<string, string>();
    const read: string[] = [];
    const applied: [string, string | null][] = [];
    const fences = new Set<string>();
    let rounds = 0;
    let sweeps = 0;
    let pages = 0;
    let pendingPause = false;
    const reconcile = makeExecutionHoldReconciler();
    const scope = yield* Effect.scope;
    const notifications = yield* Layer.buildWithScope(headless, scope).pipe(
      Effect.map(Context.get(DatabaseNotifierRuntime)),
    );
    const sessionChanged = (sessionId: string) =>
      notifications.notifyProjectSessionInvalidation({
        changeType: "update",
        summaryScopes: [{ kind: "project", projectId: "project-a" }],
        detailInvalidation: { kind: "sessions", sessionIds: [sessionId] },
      });
    const assertIdleMinute = Effect.gen(function* () {
      const previous = { rounds, pages, targets: read.length, commands: applied.length };
      yield* TestClock.adjust("1 minute");
      assert.deepEqual({ rounds, pages, targets: read.length, commands: applied.length }, previous);
    });
    yield* Layer.buildWithScope(
      live.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(DatabaseNotifierRuntime, notifications),
            Layer.mock(AgentRuntimeSupervisor, {
              connectionChanges: SubscriptionRef.changes(state),
            }),
            Layer.mock(AgentRuntimeApplication, {
              worktreeChats: {
                consumers: () => Effect.die("unexpected worktree read"),
                location: () => Effect.die("unexpected worktree read"),
                archive: () => Effect.die("unexpected archive"),
                resumeAfterRestore: () => Effect.die("unexpected worktree restore"),
              },
              reconcileExecutionHolds: (target) =>
                Effect.gen(function* () {
                  rounds += 1;
                  if (target.kind === "all") sweeps += 1;
                  const connection = yield* SubscriptionRef.get(state);
                  if (connection.status !== "ready") return [];
                  return yield* reconcile(target, {
                    generation: connection.generation,
                    listBindings: (after) =>
                      Effect.sync(() => {
                        pages += 1;
                        const start = Number(after ?? 0);
                        const end = start + 100;
                        return {
                          bindings: bindings.slice(start, end),
                          next: end < bindings.length ? String(end) : null,
                        };
                      }),
                    readBinding: (sessionId) => Effect.sync(() => bySession.get(sessionId) ?? null),
                    holdRevision: (sessionId) =>
                      Effect.sync(() => {
                        read.push(sessionId);
                        return policy.get(sessionId) ?? null;
                      }),
                    readFence: (threadId) => Effect.sync(() => ({ fenced: fences.has(threadId) })),
                    applyFence: (threadId, revision) =>
                      Effect.gen(function* () {
                        applied.push([threadId, revision]);
                        if (revision === null) fences.delete(threadId);
                        else fences.add(threadId);
                        // A command can change execution-derived Session details downstream.
                        const sessionId = sessionByThread.get(threadId);
                        if (sessionId) yield* sessionChanged(sessionId);
                        if (!pendingPause) return true;
                        pendingPause = false;
                        return false;
                      }),
                  }).pipe(Effect.orDie);
                }),
            }),
          ),
        ),
      ),
      scope,
    );

    yield* TestClock.adjust("1 millis");
    yield* TestClock.adjust("100 millis");
    assert.strictEqual(sweeps, 1);
    assert.strictEqual(pages, 6);
    assert.lengthOf(read, 600);
    assert.isEmpty(applied);

    read.length = 0;
    yield* sessionChanged("chat-0");
    yield* assertIdleMinute;
    yield* assertIdleMinute;
    assert.isEmpty(read);
    assert.strictEqual(sweeps, 1);

    policy.set("chat-2", "parent");
    pendingPause = true;
    const changed = notifications.notifyExecutionHoldInvalidation({
      kind: "sessions",
      session_ids: ["chat-2"],
    });
    yield* changed;
    yield* changed;
    yield* TestClock.adjust("1 millis");
    yield* TestClock.adjust("100 millis");
    assert.deepEqual(read, ["chat-2"]);
    assert.deepEqual(applied, [["thread-2", "parent"]]);
    yield* TestClock.adjust("250 millis");
    assert.deepEqual(read, ["chat-2", "chat-2"]);
    assert.deepEqual(applied, [
      ["thread-2", "parent"],
      ["thread-2", "parent"],
    ]);
    assert.strictEqual(sweeps, 1);

    policy.set("chat-2", "parent:child");
    yield* changed;
    yield* TestClock.adjust("1 millis");
    yield* TestClock.adjust("100 millis");
    assert.lengthOf(applied, 2);
    policy.delete("chat-2");
    yield* changed;
    yield* TestClock.adjust("1 millis");
    yield* TestClock.adjust("100 millis");
    assert.lengthOf(applied, 3);
    assert.deepEqual(applied.at(-1), ["thread-2", null]);
    yield* assertIdleMinute;
    yield* assertIdleMinute;

    fences.add("thread-1"); // Simulate an admission racing a policy release.
    yield* SubscriptionRef.set(state, { status: "unresponsive", generation: "first" });
    yield* TestClock.adjust("1 millis");
    yield* SubscriptionRef.set(state, { status: "ready", generation: "first" });
    yield* TestClock.adjust("1 millis");
    yield* TestClock.adjust("100 millis");
    assert.strictEqual(sweeps, 2);
    assert.strictEqual(pages, 12);
    assert.deepEqual(applied.at(-1), ["thread-1", null]);

    const beforeRepair = read.length;
    yield* TestClock.adjust("6 minutes");
    assert.strictEqual(sweeps, 3);
    assert.strictEqual(pages, 18);
    assert.lengthOf(read, beforeRepair + 600);
    assert.lengthOf(applied, 4);
    yield* assertIdleMinute;
  }),
);
