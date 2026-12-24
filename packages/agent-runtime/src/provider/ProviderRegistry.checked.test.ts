import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@nodex/runtime-contracts";
import type { ProviderDriver, ProviderInstance } from "@nodex/provider-core/server/driver";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@nodex/provider-core/server/maintenanceResolver";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Schema from "effect/Schema";
import { ProviderInstanceRegistryMutator } from "./ProviderInstanceRegistryMutator.ts";

import * as ServerConfig from "../config.ts";
import * as ModelManifest from "./ModelManifest.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

const unchecked: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: false,
  checkPending: true,
  version: null,
  status: "warning",
  auth: { status: "unknown" },
  checkedAt: "2026-10-16T00:00:00.000Z",
  message: "Codex provider status has not been checked in this session yet.",
  models: [],
  slashCommands: [],
  skills: [],
};
const { checkPending: _pending, ...uncheckedFields } = unchecked;
const checked: ServerProvider = {
  ...uncheckedFields,
  installed: true,
  version: "0.145.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-10-16T00:00:01.000Z",
  message: undefined,
  models: [{ slug: "gpt-5.5", name: "GPT-5.5", isCustom: false, capabilities: null }],
};

const instanceOf = (
  provider: ServerProvider,
  current: Ref.Ref<ServerProvider>,
  awaitChecked: Effect.Effect<void>,
) =>
  ({
    instanceId: provider.instanceId,
    driverKind: provider.driver,
    continuationIdentity: {
      driverKind: provider.driver,
      continuationKey: `${provider.instanceId}:test`,
    },
    displayName: undefined,
    enabled: true,
    snapshot: {
      resolveMaintenance: () =>
        Effect.succeed(
          makeManualOnlyProviderMaintenanceCapabilities({
            provider: provider.driver,
            packageName: null,
          }),
        ),
      getSnapshot: Ref.get(current),
      awaitChecked,
      awaitModels: Effect.void,
      refresh: Ref.get(current),
      // The result must be read even when no change notification arrives.
      streamChanges: Stream.empty,
      applyUsageLimits: () => Effect.void,
    },
    orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
    textGeneration: {} as ProviderInstance["textGeneration"],
  }) satisfies ProviderInstance;

const registryOf = (instances: ReadonlyArray<ProviderInstance>) =>
  ProviderRegistry.layer.pipe(
    Layer.provide(
      Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: (id) =>
          Effect.succeed(instances.find((instance) => instance.instanceId === id)),
        listInstances: Effect.succeed(instances),
        listUnavailable: Effect.succeed([]),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.flatMap(PubSub.unbounded<void>(), PubSub.subscribe),
      }),
    ),
  );

const environment = Layer.mergeAll(
  ModelManifest.layerTest,
  ServerConfig.layerTest(process.cwd(), { prefix: "nodex-provider-checked-" }),
).pipe(Layer.provideMerge(NodeServices.layer));

it.effect("a checked read waits for the first status check instead of a placeholder", () =>
  Effect.gen(function* () {
    const current = yield* Ref.make(unchecked);
    const firstCheck = yield* Deferred.make<void>();
    const instance = instanceOf(unchecked, current, Deferred.await(firstCheck));
    yield* Effect.gen(function* () {
      const registry = yield* ProviderRegistry.ProviderRegistry;
      assert.strictEqual((yield* registry.getProviders)[0]?.installed, false);
      const reader = yield* registry.getCheckedProviders.pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      assert.isUndefined(reader.pollUnsafe());
      yield* Ref.set(current, checked);
      yield* Deferred.succeed(firstCheck, undefined);
      const providers = yield* Fiber.join(reader);
      assert.strictEqual(providers[0]?.status, "ready");
      assert.deepStrictEqual(
        providers[0]?.models.map(({ slug }) => slug),
        ["gpt-5.5"],
      );
    }).pipe(Effect.provide(registryOf([instance])), Effect.scoped);
  }).pipe(Effect.provide(environment)),
);

it.effect("a checked read that runs out of wait time returns the pending row", () =>
  Effect.gen(function* () {
    const instance = instanceOf(unchecked, yield* Ref.make(unchecked), Effect.never);
    yield* Effect.gen(function* () {
      const registry = yield* ProviderRegistry.ProviderRegistry;
      const reader = yield* registry.getCheckedProviders.pipe(Effect.forkChild);
      yield* TestClock.adjust("20 seconds");
      const [provider] = yield* Fiber.join(reader);
      assert.strictEqual(provider?.checkPending, true);
      assert.strictEqual(provider?.installed, false);
      assert.strictEqual(provider?.status, "warning");
    }).pipe(Effect.provide(registryOf([instance])), Effect.scoped);
  }).pipe(Effect.provide(environment)),
);

it.effect("a read of named Agents does not wait for another Agent's check", () =>
  Effect.gen(function* () {
    const slow: ServerProvider = {
      ...unchecked,
      instanceId: ProviderInstanceId.make("claude-default"),
      driver: ProviderDriverKind.make("claudeAgent"),
    };
    const codex = instanceOf(checked, yield* Ref.make(checked), Effect.void);
    const claude = instanceOf(slow, yield* Ref.make(slow), Effect.never);
    yield* Effect.gen(function* () {
      const registry = yield* ProviderRegistry.ProviderRegistry;
      const providers = yield* registry.getCheckedProvidersFor(["codex"]);
      assert.deepStrictEqual(
        providers.map(({ instanceId, status }) => [instanceId, status]),
        [["codex", "ready"]],
      );
    }).pipe(Effect.provide(registryOf([codex, claude])), Effect.scoped);
  }).pipe(Effect.provide(environment)),
);

it.effect("a fresh refresh of one Agent checks it again from scratch and leaves the others", () =>
  Effect.gen(function* () {
    const claudeChecked: ServerProvider = {
      ...checked,
      instanceId: ProviderInstanceId.make("claude-default"),
      driver: ProviderDriverKind.make("claudeAgent"),
    };
    const steps = yield* Ref.make<ReadonlyArray<string>>([]);
    const record = (step: string) => Ref.update(steps, (all) => [...all, step]);
    const instrumented = (provider: ServerProvider) => {
      const base = instanceOf(provider, undefined as never, Effect.void);
      return {
        ...base,
        snapshot: {
          ...base.snapshot,
          getSnapshot: Effect.succeed(provider),
          refresh: record(`${provider.instanceId}:check`).pipe(Effect.as(provider)),
        },
        invalidateCaches: record(`${provider.instanceId}:invalidate`),
        refreshUsage: record(`${provider.instanceId}:usage`),
      } satisfies ProviderInstance;
    };
    yield* Effect.gen(function* () {
      const registry = yield* ProviderRegistry.ProviderRegistry;
      yield* registry.getCheckedProviders;
      yield* registry.refreshInstance(claudeChecked.instanceId, { fresh: true });
      const checkedAgain = ["claude-default:invalidate", "claude-default:check"];
      assert.deepStrictEqual(yield* Ref.getAndSet(steps, []), checkedAgain);
      // Usage alone is a cheaper read, but it cannot answer for the models.
      const usage = { fresh: true, readUsage: true };
      yield* registry.refreshInstance(claudeChecked.instanceId, usage);
      assert.deepStrictEqual(yield* Ref.getAndSet(steps, []), ["claude-default:usage"]);
      yield* registry.refreshInstance(claudeChecked.instanceId, { ...usage, awaitModels: true });
      assert.deepStrictEqual(yield* Ref.get(steps), checkedAgain);
    }).pipe(
      Effect.provide(registryOf([instrumented(checked), instrumented(claudeChecked)])),
      Effect.scoped,
    );
  }).pipe(Effect.provide(environment)),
);

it.effect(
  "publishes an unavailable executable without constructing its driver and admits it after activation",
  () =>
    Effect.gen(function* () {
      const current = yield* Ref.make(checked);
      let created = 0;
      const driver: ProviderDriver<{}> = {
        configSchema: Schema.Struct({}),
        driverKind: checked.driver,
        metadata: { displayName: "Codex", supportsMultipleInstances: true },
        defaultConfig: () => ({}),
        create: () =>
          Effect.sync(() => {
            created++;
            return instanceOf(checked, current, Effect.void);
          }),
      };
      const installed = { driver: checked.driver, enabled: true, displayName: "Codex", config: {} };
      yield* Effect.gen(function* () {
        const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
        const [absent] = yield* instances.listUnavailable;
        assert.strictEqual(created, 0);
        assert.deepInclude(absent, {
          enabled: true,
          installed: false,
          availability: "unavailable",
          installationSource: { kind: "component", id: "codex" },
          componentUnavailableReason: "not-installed",
          message: "Codex is not installed.",
        });
        const mutator = yield* ProviderInstanceRegistryMutator;
        yield* mutator.reconcile({ [checked.instanceId]: installed });
        assert.strictEqual(created, 1);
        assert.deepEqual(yield* instances.listUnavailable, []);
        assert.deepEqual(
          yield* (yield* instances.getInstance(checked.instanceId))!.snapshot.getSnapshot,
          checked,
        );
      }).pipe(
        Effect.provide(
          ProviderInstanceRegistry.layer({
            drivers: [driver],
            configMap: {
              [checked.instanceId]: {
                ...installed,
                componentUnavailable: {
                  installationSource: { kind: "component", id: "codex" },
                  reason: "not-installed",
                  message: "Codex is not installed.",
                },
              },
            },
          }),
        ),
      );
    }),
);
