import { describe, it, assert } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@nodex/runtime-contracts";
import { createModelCapabilities } from "@nodex/runtime-shared/model";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderHost from "./ProviderHost.ts";
import { makeManagedServerProvider, type PreparedProviderSnapshot } from "./managedProvider.ts";

const emptyCapabilities = createModelCapabilities({ optionDescriptors: [] });
const fastModeCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "fastMode",
      label: "Fast Mode",
      type: "boolean",
    },
  ],
});

interface TestSettings {
  readonly enabled: boolean;
}

const maintenanceCapabilities = {
  provider: ProviderDriverKind.make("codex"),
  packageName: "@openai/codex",
  update: {
    command: "npm install -g @openai/codex@latest",

    executable: "npm",

    args: ["install", "-g", "@openai/codex@latest"],

    lockKey: "npm-global",
  },
} as const;

const initialSnapshot: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: null,
  status: "warning",
  auth: { status: "unknown" },
  checkedAt: "2026-04-10T00:00:00.000Z",
  message: "Checking provider availability...",
  models: [],
  slashCommands: [],
  skills: [],
};

const refreshedSnapshot: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-04-10T00:00:01.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

const enrichedSnapshot: ServerProvider = {
  ...refreshedSnapshot,
  checkedAt: "2026-04-10T00:00:02.000Z",
  models: [
    {
      slug: "composer-2",
      name: "Composer 2",
      isCustom: false,
      capabilities: fastModeCapabilities,
    },
  ],
};

const refreshedSnapshotSecond: ServerProvider = {
  ...refreshedSnapshot,
  checkedAt: "2026-04-10T00:00:03.000Z",
  message: "Refreshed provider availability again.",
};

/** A host whose settings never change, with someone at a Nodex window unless the test says otherwise. */
function layerProviderHost(input: {
  readonly awaitSomeoneAtWindow: Effect.Effect<void>;
  readonly settings?: Pick<ProviderHost.ProviderHost["Service"], "settings">["settings"];
}) {
  return Layer.succeed(
    ProviderHost.ProviderHost,
    ProviderHost.ProviderHost.of({
      paths: {
        cwd: process.cwd(),
        baseDir: "/nodex",
        stateDir: "/nodex/userdata",
        providerStatusCacheDir: "/nodex/caches",
        attachmentsDir: "/nodex/userdata/attachments",
      },
      settings: input.settings ?? {
        get: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        withSnapshot: (use) => use(DEFAULT_SERVER_SETTINGS),
        changes: Stream.empty,
        subscribe: Effect.succeed(Stream.empty),
      },
      awaitSomeoneAtWindow: input.awaitSomeoneAtWindow,
      resolveAttachmentPath: () => null,
      resolveSeparateOriginalPath: () => null,
      credentials: () => Effect.die("unused"),
    }),
  );
}

const layerAlwaysRunTest = layerProviderHost({ awaitSomeoneAtWindow: Effect.void });

const enrichedSnapshotSecond: ServerProvider = {
  ...refreshedSnapshotSecond,
  checkedAt: "2026-04-10T00:00:04.000Z",
  models: [
    {
      slug: "gpt-5.4",
      name: "GPT-5.4",
      isCustom: false,
      capabilities: emptyCapabilities,
    },
  ],
};

describe("makeManagedServerProvider", () => {
  it.effect(
    "runs the initial provider check in the background and streams the refreshed snapshot",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const checkCalls = yield* Ref.make(0);
          const releaseCheck = yield* Deferred.make<void>();
          const provider = yield* makeManagedServerProvider<TestSettings>({
            resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
            getSettings: Effect.succeed({ enabled: true }),
            streamSettings: Stream.empty,
            haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
            initialSnapshot: () => Effect.succeed(initialSnapshot),
            checkProvider: Ref.update(checkCalls, (count) => count + 1).pipe(
              Effect.flatMap(() => Deferred.await(releaseCheck)),
              Effect.as(refreshedSnapshot),
            ),
            refreshInterval: "1 hour",
          });

          const initial = yield* provider.getSnapshot;
          assert.deepStrictEqual(initial, {
            ...initialSnapshot,
            installed: false,
            checkPending: true,
          });

          const updatesFiber = yield* Stream.take(provider.streamChanges, 1).pipe(
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* Effect.yieldNow;
          assert.strictEqual(yield* Ref.get(checkCalls), 1);

          yield* Deferred.succeed(releaseCheck, undefined);

          const updates = Array.from(yield* Fiber.join(updatesFiber));
          const latest = yield* provider.getSnapshot;

          assert.deepStrictEqual(updates, [refreshedSnapshot]);
          assert.deepStrictEqual(latest, refreshedSnapshot);
          assert.strictEqual(yield* Ref.get(checkCalls), 1);
        }),
      ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect("does not enrich a disabled provider's snapshot", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let enrichmentCalls = 0;
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: false }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          refreshOnInterval: false,
          initialSnapshot: () => Effect.succeed({ ...initialSnapshot, enabled: false }),
          checkProvider: Effect.succeed({ ...refreshedSnapshot, enabled: false }),
          enrichSnapshot: () => {
            enrichmentCalls += 1;
            return Effect.void;
          },
        });

        yield* provider.refresh;

        assert.strictEqual(enrichmentCalls, 0);
      }),
    ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect("waits for someone at a Nodex window, then checks an overdue provider at once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const checkCalls = yield* Ref.make(0);
        const returned = yield* Deferred.make<void>();
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Ref.update(checkCalls, (count) => count + 1).pipe(
            Effect.as(refreshedSnapshot),
          ),
          refreshInterval: "1 minute",
        }).pipe(
          Effect.provide(layerProviderHost({ awaitSomeoneAtWindow: Deferred.await(returned) })),
        );

        yield* provider.awaitChecked;
        yield* TestClock.adjust("10 minutes");
        assert.strictEqual(yield* Ref.get(checkCalls), 1);

        // A check someone asked for starts the interval over, so nothing is due on return.
        yield* provider.refresh;
        assert.strictEqual(yield* Ref.get(checkCalls), 2);
        yield* TestClock.adjust("59 seconds");
        yield* Deferred.succeed(returned, undefined);
        yield* TestClock.adjust("0 seconds");
        assert.strictEqual(yield* Ref.get(checkCalls), 2);
        yield* TestClock.adjust("1 second");
        assert.strictEqual(yield* Ref.get(checkCalls), 3);
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("checks at once when someone returns after the interval has passed", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const checkCalls = yield* Ref.make(0);
        const returned = yield* Deferred.make<void>();
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Ref.update(checkCalls, (count) => count + 1).pipe(
            Effect.as(refreshedSnapshot),
          ),
          refreshInterval: "1 minute",
        }).pipe(
          Effect.provide(layerProviderHost({ awaitSomeoneAtWindow: Deferred.await(returned) })),
        );

        yield* provider.awaitChecked;
        yield* TestClock.adjust("10 minutes");
        yield* Deferred.succeed(returned, undefined);
        yield* TestClock.adjust("0 seconds");
        assert.strictEqual(yield* Ref.get(checkCalls), 2);
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("a scheduled check publishes only once its models are read, and confirms a miss", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const provisional: ServerProvider = { ...refreshedSnapshot, modelsProvisional: true };
        const answers = yield* Ref.make<ReadonlyArray<ServerProvider>>([
          refreshedSnapshot,
          enrichedSnapshotSecond,
          provisional,
          provisional,
        ]);
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Effect.succeed({
            snapshot: { ...provisional, status: "warning" as const },
            complete: Ref.modify(answers, ([next, ...rest]) => [next!, rest] as const),
          }),
          refreshInterval: "5 minutes",
        });
        yield* provider.awaitChecked;
        yield* provider.awaitModels;
        const published: ServerProvider[] = [];
        yield* provider.streamChanges.pipe(
          Stream.runForEach((snapshot) => Effect.sync(() => published.push(snapshot))),
          Effect.forkChild({ startImmediately: true }),
        );

        yield* TestClock.adjust("5 minutes");
        assert.deepStrictEqual(published, [enrichedSnapshotSecond]);
        // The next one could not read models: ready state stays until a recheck agrees.
        yield* TestClock.adjust("5 minutes");
        assert.strictEqual(published.length, 1);
        yield* TestClock.adjust("30 seconds");
        assert.deepStrictEqual(published, [enrichedSnapshotSecond, provisional]);
      }),
    ).pipe(Effect.provide(Layer.mergeAll(layerAlwaysRunTest, TestClock.layer()))),
  );

  it.effect("a refresh keeps the confirmed list until the account's models are read again", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const account = { status: "authenticated", email: "person@example.com" } as const;
        const first: ServerProvider = { ...enrichedSnapshot, auth: account };
        const second: ServerProvider = { ...enrichedSnapshotSecond, auth: account };
        const other = { ...account, email: "other@example.com" };
        const check = yield* Ref.make<ServerProvider | PreparedProviderSnapshot>(first);
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Ref.get(check),
          refreshInterval: "1 hour",
        });
        yield* provider.awaitChecked;
        const published: ServerProvider[] = [];
        yield* provider.streamChanges.pipe(
          Stream.runForEach((snapshot) => Effect.sync(() => published.push(snapshot))),
          Effect.forkChild({ startImmediately: true }),
        );
        const staged = (auth: ServerProvider["auth"], complete: Effect.Effect<ServerProvider>) => ({
          snapshot: { ...refreshedSnapshot, auth, modelsProvisional: true as const },
          complete,
        });

        const catalog = yield* Deferred.make<ServerProvider>();
        yield* Ref.set(check, staged(account, Deferred.await(catalog)));
        yield* provider.refresh;
        const reader = yield* provider.awaitModels.pipe(Effect.forkChild({ startImmediately: true }));
        assert.deepStrictEqual(yield* provider.getSnapshot, first);
        assert.isUndefined(reader.pollUnsafe());
        yield* Deferred.succeed(catalog, second);
        yield* Fiber.join(reader);
        assert.deepStrictEqual(yield* provider.getSnapshot, second);
        assert.deepStrictEqual(published, [second]);

        // Another account's list says nothing about this one, so it never stays up for it.
        yield* Ref.set(check, staged(other, Effect.never));
        yield* provider.refresh;
        assert.strictEqual((yield* provider.getSnapshot).auth.email, other.email);
        assert.deepStrictEqual((yield* provider.getSnapshot).models, []);
      }),
    ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect("keeps the plan the service last named until it names one again", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const signedInAs = (auth: Partial<ServerProvider["auth"]>): ServerProvider => ({
          ...refreshedSnapshot,
          auth: {
            status: "authenticated",
            type: "chatgpt",
            email: "ada@example.test",
            label: "ChatGPT Free",
            ...auth,
          },
        });
        const next = yield* Ref.make(signedInAs({ plan: "plus", label: "ChatGPT Plus" }));
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: () => false,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Ref.get(next),
          refreshOnInterval: false,
        });
        const planAfter = (snapshot: ServerProvider) =>
          Ref.set(next, snapshot).pipe(
            Effect.andThen(provider.refresh),
            Effect.map(({ auth }) => [auth.plan, auth.label]),
          );
        yield* provider.awaitChecked;
        // The local sign-in still names the plan it was issued under.
        assert.deepStrictEqual(yield* planAfter(signedInAs({})), ["plus", "ChatGPT Plus"]);
        assert.deepStrictEqual(
          yield* planAfter(signedInAs({ plan: "free", label: "ChatGPT Free" })),
          ["free", "ChatGPT Free"],
        );
        assert.deepStrictEqual(yield* planAfter(signedInAs({ email: "grace@example.test" })), [
          undefined,
          "ChatGPT Free",
        ]);
        // One address can belong to several workspaces, each with its own plan.
        const inTeam = { plan: "team", label: "ChatGPT Team", workspaceId: "team" };
        yield* planAfter(signedInAs(inTeam));
        assert.deepStrictEqual(yield* planAfter(signedInAs({ workspaceId: "team" })), [
          "team",
          "ChatGPT Team",
        ]);
        assert.deepStrictEqual(yield* planAfter(signedInAs({ workspaceId: "personal" })), [
          undefined,
          "ChatGPT Free",
        ]);
      }),
    ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect("disables periodic provider refreshes when the explicit interval is zero", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const checkCalls = yield* Ref.make(0);
        const initialCheckDone = yield* Deferred.make<void>();
        yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Ref.updateAndGet(checkCalls, (count) => count + 1).pipe(
            Effect.tap(() => Deferred.succeed(initialCheckDone, undefined).pipe(Effect.ignore)),
            Effect.as(refreshedSnapshot),
          ),
          refreshInterval: 0,
        });

        yield* Deferred.await(initialCheckDone);
        yield* TestClock.adjust("5 minutes");
        yield* Effect.yieldNow;

        assert.strictEqual(yield* Ref.get(checkCalls), 1);
      }),
    ).pipe(Effect.provide(Layer.mergeAll(layerAlwaysRunTest, TestClock.layer()))),
  );

  it.effect("keeps manual refresh when interval refresh is disabled", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const checkCalls = yield* Ref.make(0);
        const initialCheckDone = yield* Deferred.make<void>();
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Ref.updateAndGet(checkCalls, (count) => count + 1).pipe(
            Effect.tap((count) =>
              count === 1
                ? Deferred.succeed(initialCheckDone, undefined).pipe(Effect.ignore)
                : Effect.void,
            ),
            Effect.as(refreshedSnapshot),
          ),
          refreshInterval: "1 second",
          refreshOnInterval: false,
        });

        yield* Deferred.await(initialCheckDone);
        yield* TestClock.adjust("5 minutes");
        yield* Effect.yieldNow;
        assert.strictEqual(yield* Ref.get(checkCalls), 1);

        yield* provider.refresh;
        assert.strictEqual(yield* Ref.get(checkCalls), 2);
      }),
    ).pipe(Effect.provide(Layer.mergeAll(layerAlwaysRunTest, TestClock.layer()))),
  );

  it.effect("wakes a sleeping provider refresh loop when its interval changes", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const initialServerSettings = {
          ...DEFAULT_SERVER_SETTINGS,
          providerHealthRefreshInterval: Duration.hours(1),
        };
        const serverSettingsRef = yield* Ref.make(initialServerSettings);
        const serverSettingsChanges = yield* PubSub.unbounded<typeof initialServerSettings>();
        const hostSettings: ProviderHost.ProviderHost["Service"]["settings"] = {
          get: Ref.get(serverSettingsRef),
          withSnapshot: (use) => Ref.get(serverSettingsRef).pipe(Effect.flatMap(use)),
          changes: Stream.empty,
          subscribe: PubSub.subscribe(serverSettingsChanges).pipe(
            Effect.map((subscription) => Stream.fromSubscription(subscription)),
          ),
        };
        const checkCalls = yield* Ref.make(0);
        const initialCheckDone = yield* Deferred.make<void>();
        const periodicCheckDone = yield* Deferred.make<void>();

        yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Ref.updateAndGet(checkCalls, (count) => count + 1).pipe(
            Effect.tap((count) =>
              count === 1
                ? Deferred.succeed(initialCheckDone, undefined).pipe(Effect.ignore)
                : Deferred.succeed(periodicCheckDone, undefined).pipe(Effect.ignore),
            ),
            Effect.as(refreshedSnapshot),
          ),
        }).pipe(
          Effect.provide(
            layerProviderHost({ awaitSomeoneAtWindow: Effect.void, settings: hostSettings }),
          ),
        );

        yield* Deferred.await(initialCheckDone);
        const nextServerSettings = {
          ...initialServerSettings,
          providerHealthRefreshInterval: Duration.seconds(1),
        };
        yield* Ref.set(serverSettingsRef, nextServerSettings);
        yield* PubSub.publish(serverSettingsChanges, nextServerSettings);
        yield* Effect.yieldNow;

        yield* TestClock.adjust("999 millis");
        assert.strictEqual(yield* Ref.get(checkCalls), 1);
        yield* TestClock.adjust("1 millis");
        yield* Deferred.await(periodicCheckDone);
        assert.strictEqual(yield* Ref.get(checkCalls), 2);
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("reruns the provider check when streamed settings change", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const settingsRef = yield* Ref.make<TestSettings>({ enabled: true });
        const settingsChanges = yield* PubSub.unbounded<TestSettings>();
        const checkCalls = yield* Ref.make(0);
        const releaseInitialCheck = yield* Deferred.make<void>();
        const releaseSettingsCheck = yield* Deferred.make<void>();
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Ref.get(settingsRef),
          streamSettings: Stream.fromPubSub(settingsChanges),
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Ref.updateAndGet(checkCalls, (count) => count + 1).pipe(
            Effect.flatMap((count) =>
              count === 1
                ? Deferred.await(releaseInitialCheck).pipe(Effect.as(refreshedSnapshot))
                : Deferred.await(releaseSettingsCheck).pipe(Effect.as(refreshedSnapshotSecond)),
            ),
          ),
          refreshInterval: "1 hour",
        });

        const updatesFiber = yield* Stream.take(provider.streamChanges, 2).pipe(
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;

        yield* Deferred.succeed(releaseInitialCheck, undefined);
        yield* Ref.set(settingsRef, { enabled: false });
        yield* PubSub.publish(settingsChanges, { enabled: false });
        yield* Deferred.succeed(releaseSettingsCheck, undefined);

        const updates = Array.from(yield* Fiber.join(updatesFiber));
        const latest = yield* provider.getSnapshot;

        assert.deepStrictEqual(updates, [refreshedSnapshot, refreshedSnapshotSecond]);
        assert.deepStrictEqual(latest, refreshedSnapshotSecond);
        assert.strictEqual(yield* Ref.get(checkCalls), 2);
      }),
    ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect("can update settings and disable periodic checks without probing again", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const settingsChanges = yield* PubSub.unbounded<TestSettings>();
        const checkCalls = yield* Ref.make(0);
        const initialCheckDone = yield* Deferred.make<void>();
        const enrichmentCalls = yield* Ref.make(0);
        yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.fromPubSub(settingsChanges),
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          checkProviderOnSettingsChange: () => false,
          refreshOnInterval: false,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Ref.updateAndGet(checkCalls, (count) => count + 1).pipe(
            Effect.tap(() => Deferred.succeed(initialCheckDone, undefined).pipe(Effect.ignore)),
            Effect.as(refreshedSnapshot),
          ),
          enrichSnapshot: () => Ref.update(enrichmentCalls, (count) => count + 1),
          refreshInterval: "1 second",
        });

        yield* Deferred.await(initialCheckDone);
        yield* PubSub.publish(settingsChanges, { enabled: false });
        yield* Effect.yieldNow;
        yield* TestClock.adjust("1 second");
        yield* Effect.yieldNow;

        assert.strictEqual(yield* Ref.get(checkCalls), 1);
        assert.strictEqual(yield* Ref.get(enrichmentCalls), 2);
      }),
    ).pipe(Effect.provide(Layer.mergeAll(layerAlwaysRunTest, TestClock.layer()))),
  );

  it.effect("streams supplemental snapshot updates after the base provider check completes", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const releaseEnrichment = yield* Deferred.make<void>();
        const releaseCheck = yield* Deferred.make<void>();
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Deferred.await(releaseCheck).pipe(Effect.as(refreshedSnapshot)),
          enrichSnapshot: ({ publishSnapshot }) =>
            Deferred.await(releaseEnrichment).pipe(
              Effect.flatMap(() => publishSnapshot(enrichedSnapshot)),
            ),
          refreshInterval: "1 hour",
        });

        const updatesFiber = yield* Stream.take(provider.streamChanges, 2).pipe(
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;

        yield* Deferred.succeed(releaseCheck, undefined);

        yield* Deferred.succeed(releaseEnrichment, undefined);

        const updates = Array.from(yield* Fiber.join(updatesFiber));
        const latest = yield* provider.getSnapshot;

        assert.deepStrictEqual(updates, [refreshedSnapshot, enrichedSnapshot]);
        assert.deepStrictEqual(latest, enrichedSnapshot);
      }),
    ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  /** A check that publishes `readiness` first and its model reads once `releaseCatalog` opens. */
  const stagedProvider = Effect.fnUntraced(function* (readiness: ServerProvider) {
    const releaseCheck = yield* Deferred.make<void>();
    const releaseCatalog = yield* Deferred.make<void>();
    const closed = yield* Deferred.make<void>();
    const provider = yield* makeManagedServerProvider<TestSettings>({
      resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
      getSettings: Effect.succeed({ enabled: true }),
      streamSettings: Stream.empty,
      haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
      initialSnapshot: () => Effect.succeed(initialSnapshot),
      checkProvider: Effect.gen(function* () {
        yield* Effect.addFinalizer(() => Deferred.succeed(closed, undefined).pipe(Effect.asVoid));
        yield* Deferred.await(releaseCheck);
        return {
          snapshot: readiness,
          complete: Deferred.await(releaseCatalog).pipe(Effect.as(enrichedSnapshot)),
        };
      }),
      refreshInterval: "1 hour",
    });
    const updates = yield* provider.streamChanges.pipe(
      Stream.take(2),
      Stream.runCollect,
      Effect.forkChild({ startImmediately: true }),
    );
    const firstUpdate = yield* provider.streamChanges.pipe(
      Stream.take(1),
      Stream.runCollect,
      Effect.forkChild({ startImmediately: true }),
    );
    const firstCheck = yield* provider.awaitChecked.pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    assert.strictEqual((yield* provider.getSnapshot).checkPending, true);
    yield* Deferred.succeed(releaseCheck, undefined);
    assert.deepStrictEqual(yield* Fiber.join(firstUpdate), [readiness]);
    // Let the first check run as far as it can before its model reads answer.
    yield* Effect.forEach(Array.from({ length: 20 }), () => Effect.yieldNow, { discard: true });
    return { provider, releaseCatalog, closed, updates, firstCheck };
  });

  it.effect("finishes a staged first check without model choices once its model reads answer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { provider, releaseCatalog, closed, updates, firstCheck } =
          yield* stagedProvider(refreshedSnapshot);
        assert.deepStrictEqual(yield* provider.getSnapshot, refreshedSnapshot);
        assert.isFalse(yield* Deferred.isDone(closed));
        assert.isUndefined(firstCheck.pollUnsafe());
        yield* Deferred.succeed(releaseCatalog, undefined);
        yield* Fiber.join(firstCheck);
        assert.deepStrictEqual(yield* provider.getSnapshot, enrichedSnapshot);
        assert.deepStrictEqual(yield* Fiber.join(updates), [refreshedSnapshot, enrichedSnapshot]);
        yield* Deferred.await(closed);
      }),
    ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect("finishes a staged first check whose readiness already offers model choices", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cached = { ...refreshedSnapshot, models: enrichedSnapshotSecond.models };
        const { releaseCatalog, closed, updates, firstCheck } = yield* stagedProvider(cached);
        yield* Fiber.join(firstCheck);
        assert.isFalse(yield* Deferred.isDone(closed));
        yield* Deferred.succeed(releaseCatalog, undefined);
        assert.deepStrictEqual(yield* Fiber.join(updates), [cached, enrichedSnapshot]);
        yield* Deferred.await(closed);
      }),
    ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect("waits for model discovery on a check after signing in", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const signedOut: ServerProvider = {
          ...refreshedSnapshot,
          status: "warning",
          auth: { status: "unauthenticated" },
        };
        const currentCheck = yield* Ref.make<ServerProvider | PreparedProviderSnapshot>(signedOut);
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Ref.get(currentCheck),
          refreshInterval: "1 hour",
        });
        yield* provider.awaitChecked;
        assert.deepStrictEqual(yield* provider.getSnapshot, signedOut);

        const catalog = yield* Deferred.make<ServerProvider>();
        yield* Ref.set(currentCheck, {
          snapshot: refreshedSnapshot,
          complete: Deferred.await(catalog),
        });
        yield* provider.refresh;
        const reader = yield* provider.awaitChecked.pipe(Effect.forkChild({ startImmediately: true }));
        assert.strictEqual((yield* provider.getSnapshot).auth.status, "authenticated");
        assert.isUndefined(reader.pollUnsafe());

        yield* Deferred.succeed(catalog, enrichedSnapshot);
        yield* Fiber.join(reader);
        assert.deepStrictEqual((yield* provider.getSnapshot).models, enrichedSnapshot.models);
      }),
    ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect("ignores stale enrichment callbacks after a newer refresh advances generation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const publishCallbacks: Array<(snapshot: ServerProvider) => Effect.Effect<void>> = [];
        const refreshCount = yield* Ref.make(0);
        const firstCallbackReady = yield* Deferred.make<void>();
        const secondCallbackReady = yield* Deferred.make<void>();
        const allowFirstRefresh = yield* Deferred.make<void>();
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Ref.updateAndGet(refreshCount, (count) => count + 1).pipe(
            Effect.flatMap((count) =>
              count === 1
                ? Deferred.await(allowFirstRefresh).pipe(Effect.as(refreshedSnapshot))
                : Effect.succeed(refreshedSnapshotSecond),
            ),
          ),
          enrichSnapshot: ({ publishSnapshot }) =>
            Effect.gen(function* () {
              publishCallbacks.push(publishSnapshot);
              if (publishCallbacks.length === 1) {
                yield* Deferred.succeed(firstCallbackReady, undefined).pipe(Effect.ignore);
              } else if (publishCallbacks.length === 2) {
                yield* Deferred.succeed(secondCallbackReady, undefined).pipe(Effect.ignore);
              }
            }),
          refreshInterval: "1 hour",
        });

        const updatesFiber = yield* Stream.take(provider.streamChanges, 3).pipe(
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;

        yield* Deferred.succeed(allowFirstRefresh, undefined);
        yield* Deferred.await(firstCallbackReady);

        yield* provider.refresh;
        yield* Deferred.await(secondCallbackReady);

        yield* publishCallbacks[0]!(enrichedSnapshot);
        yield* publishCallbacks[1]!(enrichedSnapshotSecond);

        const updates = Array.from(yield* Fiber.join(updatesFiber));
        const latest = yield* provider.getSnapshot;

        assert.deepStrictEqual(updates, [
          refreshedSnapshot,
          refreshedSnapshotSecond,
          enrichedSnapshotSecond,
        ]);
        assert.deepStrictEqual(latest, enrichedSnapshotSecond);
      }),
    ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect("keeps an offered update while the same version is checked again", () =>
    Effect.gen(function* () {
      const version = yield* Ref.make("1.0.0");
      const versionAdvisory = {
        status: "behind_latest",
        currentVersion: "1.0.0",
        latestVersion: "1.1.0",
        updateCommand: "codex update",
        canUpdate: true,
        checkedAt: null,
        message: null,
      } as const;
      const enriched = yield* Deferred.make<void>();
      const provider = yield* makeManagedServerProvider<TestSettings>({
        resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
        getSettings: Effect.succeed({ enabled: true }),
        streamSettings: Stream.empty,
        haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
        initialSnapshot: () => Effect.succeed(initialSnapshot),
        checkProvider: Effect.map(Ref.get(version), (version) => ({
          ...refreshedSnapshot,
          version,
        })),
        // The registry answers once; later checks are still waiting for it.
        enrichSnapshot: ({ snapshot, publishSnapshot }) =>
          Effect.gen(function* () {
            if (yield* Deferred.isDone(enriched)) return;
            yield* publishSnapshot({ ...snapshot, versionAdvisory });
            yield* Deferred.succeed(enriched, undefined);
          }),
        refreshInterval: 0,
      });
      yield* Deferred.await(enriched);
      assert.deepStrictEqual((yield* provider.refresh).versionAdvisory, versionAdvisory);
      yield* Ref.set(version, "1.1.0");
      assert.isUndefined((yield* provider.refresh).versionAdvisory);
    }).pipe(Effect.scoped, Effect.provide(layerAlwaysRunTest)),
  );

  it.effect("applies runtime usage updates onto the published snapshot", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Effect.succeed({
            ...refreshedSnapshot,
            usageLimits: {
              checkedAt: "2026-04-10T00:00:01.000Z",
              windows: [
                { id: "five_hour", kind: "session", label: "Session", usedPercent: 10 },
                {
                  id: "seven_day",
                  kind: "weekly",
                  label: "Weekly",
                  usedPercent: 20,
                  resetsAt: "2026-04-17T00:00:00.000Z",
                },
              ],
            },
          } satisfies ServerProvider),
          refreshInterval: "1 hour",
        });
        yield* Stream.take(provider.streamChanges, 1).pipe(Stream.runDrain);

        const updatesFiber = yield* Stream.take(provider.streamChanges, 1).pipe(
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;

        // Percent-only weekly update: keeps the probe's reset time.
        yield* provider.applyUsageLimits({
          checkedAt: "2026-04-10T00:05:00.000Z",
          windows: [{ id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 25 }],
        });
        // No windows: nothing to merge, nothing published.
        yield* provider.applyUsageLimits({ checkedAt: "2026-04-10T00:06:00.000Z", windows: [] });

        const [update] = Array.from(yield* Fiber.join(updatesFiber));
        assert.deepStrictEqual(update?.usageLimits, {
          checkedAt: "2026-04-10T00:05:00.000Z",
          windows: [
            { id: "five_hour", kind: "session", label: "Session", usedPercent: 10 },
            {
              id: "seven_day",
              kind: "weekly",
              label: "Weekly",
              usedPercent: 25,
              resetsAt: "2026-04-17T00:00:00.000Z",
            },
          ],
        });
        assert.deepStrictEqual(yield* provider.getSnapshot, update);
      }),
    ).pipe(Effect.provide(layerAlwaysRunTest)),
  );

  it.effect("keeps live usage windows across a failed probe and a stale enrichment", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const releaseEnrichment = yield* Deferred.make<void>();
        const refreshCount = yield* Ref.make(0);
        const probedLimits = {
          checkedAt: "2026-04-10T00:00:01.000Z",
          windows: [{ id: "primary", kind: "session", label: "Session", usedPercent: 10 }],
        } as const;
        const provider = yield* makeManagedServerProvider<TestSettings>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: Effect.succeed({ enabled: true }),
          streamSettings: Stream.empty,
          haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
          initialSnapshot: () => Effect.succeed(initialSnapshot),
          checkProvider: Ref.updateAndGet(refreshCount, (count) => count + 1).pipe(
            Effect.map((count) =>
              count === 1
                ? {
                    ...refreshedSnapshot,
                    auth: { ...refreshedSnapshot.auth, workspaceId: "ws-a" },
                    usageLimits: probedLimits,
                  }
                : {
                    ...refreshedSnapshotSecond,
                    ...(count === 3
                      ? { auth: { ...refreshedSnapshotSecond.auth, workspaceId: "ws-b" } }
                      : {}),
                    usageLimits: {
                      checkedAt: "2026-04-10T00:00:03.000Z",
                      windows: [],
                      unavailable: { reason: "probeFailed" },
                    },
                  },
            ),
          ),
          enrichSnapshot: ({ snapshot, publishSnapshot }) =>
            Deferred.await(releaseEnrichment).pipe(
              Effect.flatMap(() =>
                publishSnapshot({
                  ...enrichedSnapshot,
                  ...snapshot,
                  models: enrichedSnapshot.models,
                }),
              ),
            ),
          refreshInterval: "1 hour",
        });
        yield* Stream.take(provider.streamChanges, 1).pipe(Stream.runDrain);

        const liveWindow = {
          id: "primary",
          kind: "session",
          label: "Session",
          usedPercent: 60,
        } as const;
        yield* provider.applyUsageLimits({
          checkedAt: "2026-04-10T00:00:02.000Z",
          windows: [liveWindow],
        });

        // Enrichment computed from the pre-update snapshot lands afterwards.
        yield* Deferred.succeed(releaseEnrichment, undefined);
        const enriched = yield* Stream.take(provider.streamChanges, 1).pipe(
          Stream.runCollect,
          Effect.map((chunk) => Array.from(chunk)[0]!),
        );
        assert.deepStrictEqual(enriched.models, enrichedSnapshot.models);
        assert.deepStrictEqual(enriched.usageLimits?.windows, [liveWindow]);

        // A probe that could not read usage keeps the last good windows, dated by their own
        // reading and marked as not refreshed.
        const refreshed = yield* provider.refresh;
        assert.strictEqual(refreshed.message, refreshedSnapshotSecond.message);
        assert.deepStrictEqual(refreshed.usageLimits?.windows, [liveWindow]);
        assert.strictEqual(refreshed.usageLimits?.checkedAt, "2026-04-10T00:00:02.000Z");
        assert.strictEqual(refreshed.usageLimits?.unavailable?.reason, "probeFailed");
        // ...and the workspace they were read for.
        assert.strictEqual(refreshed.auth.workspaceId, "ws-a");

        // A failed read for another workspace does not inherit those windows.
        const switched = yield* provider.refresh;
        assert.strictEqual(switched.auth.workspaceId, "ws-b");
        assert.strictEqual(switched.usageLimits?.unavailable?.reason, "probeFailed");
      }),
    ).pipe(Effect.provide(layerAlwaysRunTest)),
  );
});
