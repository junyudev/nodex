import { join } from "node:path";
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { followAccountPlan, make } from "./AgentRuntimeProviderCatalog";

const providers = [
  { instanceId: "codex", driver: "codex", models: [{ slug: "model-a", name: "Model A" }] },
] as unknown as AgentRuntimeOperations["providers.read"]["output"];

it.effect("a stopped engine serves the catalog it last served under the same declaration", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = join(yield* fs.makeTempDirectoryScoped({ prefix: "nodex-catalog-" }), "engine");
    const declared = { identity: "declared", running: false };
    const open = make({
      home,
      identity: Effect.sync(() => declared.identity),
      running: Effect.sync(() => declared.running),
    });
    const first = yield* open;
    // A Profile that never ran execution has nothing to serve.
    assert.isNull(yield* first.lastKnown);
    yield* first.record(providers);
    assert.deepEqual(yield* first.lastKnown, providers);
    // The next launch serves the same rows from disk.
    const relaunched = yield* open;
    assert.deepEqual(yield* relaunched.lastKnown, providers);
    // A running engine answers live, though observers that must not reach it keep the copy.
    declared.running = true;
    assert.isNull(yield* relaunched.lastKnown);
    assert.deepEqual(yield* relaunched.saved, providers);
    declared.running = false;
    // A changed engine build or provider declaration needs a live read.
    declared.identity = "changed";
    assert.isNull(yield* relaunched.lastKnown);
    assert.isNull(yield* relaunched.saved);
    assert.isNull(yield* (yield* open).lastKnown);
    // A damaged snapshot never reaches a picker.
    yield* fs.writeFileString(join(home, "provider-catalog.json"), "{not a catalog");
    assert.isNull(yield* (yield* open).lastKnown);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps a live account failure out of the stopped catalog", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-catalog-retry-" });
    const open = make({
      home,
      identity: Effect.succeed("declared"),
      running: Effect.succeed(false),
    });
    const catalog = yield* open;
    const [codex] = providers;
    yield* catalog.record([
      {
        ...codex!,
        status: "error",
        issue: "account-unavailable",
        auth: { status: "authenticated", type: "chatgpt" },
        message: "Could not reach account",
      },
    ]);
    const [saved] = (yield* (yield* open).lastKnown) ?? [];
    assert.strictEqual(saved?.checkPending, true);
    assert.strictEqual(saved?.installed, false);
    assert.strictEqual(saved?.status, "warning");
    assert.deepStrictEqual(saved?.auth, { status: "unknown" });
    assert.isUndefined(saved?.issue);
    assert.isUndefined(saved?.message);
    assert.deepStrictEqual(saved?.models, codex?.models);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("reads an account's models again until they describe the plan it has now", () =>
  Effect.gen(function* () {
    const readUnder = (plan: string, row: object = {}) =>
      [
        { ...providers[0], enabled: true, auth: { status: "authenticated", plan }, ...row },
      ] as unknown as typeof providers;
    const plan = yield* SubscriptionRef.make<string | null>(null);
    const agent = { kept: readUnder("free"), answer: readUnder("free"), reachable: false };
    let reads = 0;
    yield* followAccountPlan({
      instanceId: "codex",
      plans: SubscriptionRef.changes(plan),
      kept: Effect.sync(() => agent.kept),
      read: Effect.suspend(() => {
        reads += 1;
        if (!agent.reachable) return Effect.fail("offline");
        agent.kept = agent.answer;
        return Effect.succeed(agent.answer);
      }),
    }).pipe(Effect.forkScoped({ startImmediately: true }));
    const nowOn = (next: string | null) =>
      SubscriptionRef.set(plan, next).pipe(Effect.andThen(TestClock.adjust("0 seconds")));

    // The kept models already describe this plan.
    yield* nowOn("free");
    assert.strictEqual(reads, 0);
    // The upgrade is noticed while Codex is out of reach, then while it still lists the old plan.
    yield* nowOn("plus");
    assert.strictEqual(reads, 1);
    agent.reachable = true;
    yield* TestClock.adjust("30 seconds");
    assert.strictEqual(reads, 2);
    agent.answer = readUnder("plus", { modelsProvisional: true });
    yield* TestClock.adjust("1 minute");
    assert.strictEqual(reads, 3);
    agent.answer = readUnder("plus");
    yield* TestClock.adjust("2 minutes");
    assert.strictEqual(reads, 4);
    yield* TestClock.adjust("1 hour");
    assert.strictEqual(reads, 4);
    // Signing out ends the attempts; an account nobody answers for is not asked forever.
    agent.reachable = false;
    yield* nowOn("pro");
    assert.strictEqual(reads, 5);
    yield* nowOn(null);
    yield* TestClock.adjust("1 hour");
    assert.strictEqual(reads, 5);
    yield* nowOn("pro");
    yield* TestClock.adjust("1 day");
    assert.strictEqual(reads, 11);
  }).pipe(Effect.scoped),
);
