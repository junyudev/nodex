import { assert, it } from "@effect/vitest";
import type { UsageAccount } from "@nodex/mobile-protocol";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { HostInvocation } from "../../host/HostInvocation";
import { PhoneUsage } from "../../host/mobile/PhoneUsage";
import type { SubscriptionUsageSnapshot } from "../../shared/agent-runtime-api";
import type { NodexAccountSnapshot } from "../../shared/nodex-account";
import type { ProviderKeyUsageSnapshot } from "../../shared/provider-key-usage";
import type { ProviderKeyConnection } from "../../shared/provider-keys";
import type { CodexAccountSnapshot } from "../../shared/types";
import {
  DEFAULT_USAGE_METER_SETTINGS,
  type UsageMeterSettings,
} from "../../shared/usage-meter-settings";
import { AgentRuntimeSubscriptionUsage } from "../agent-runtime/AgentRuntimeSubscriptionUsage";
import { CodexAccount } from "../codex-application/CodexAccount";
import { CoreModules } from "../core-runtime/CoreModules";
import { NodexAccount } from "../nodex-account/NodexAccount";
import { ProviderKeyUsage } from "../provider-keys/ProviderKeyUsage";
import { ApplicationSettings } from "../settings/ApplicationSettings";
import { live } from "./PhoneUsageLive";

const OWNER = "owner";
const connection: ProviderKeyConnection = {
  id: "deep",
  preset: "deepseek",
  agent: "codex",
  endpoint: "international",
  baseUrl: null,
  displayName: "DeepSeek",
  mark: null,
  enabled: true,
  models: [{ id: "deepseek-flash", name: "DeepSeek" }],
  keyHint: "3f2a",
};
const codexAccount: CodexAccountSnapshot = {
  status: "ready",
  account: { type: "chatgpt", email: "owner@example.com", planType: "pro" },
  requiresOpenAiAuth: true,
  rateLimits: {
    primary: { usedPercent: 38, windowDurationMins: 300, resetsAt: 9_000_000 },
    secondary: { usedPercent: 10, windowDurationMins: 10_080, resetsAt: 90_000_000 },
  },
  rateLimitsUpdatedAt: 1_000,
};
const claude = {
  instanceId: "claude",
  driver: "claudeAgent",
  displayName: "Claude",
  enabled: true,
  installed: true,
  auth: { status: "authenticated", email: "owner@example.com", label: "Claude Max" },
  usageLimits: {
    checkedAt: new Date(2_000).toISOString(),
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent: 20,
        windowDurationMins: 300,
      },
    ],
  },
};
const providers = [
  {
    ...claude,
    instanceId: "antigravity",
    driver: "antigravity",
    displayName: "Antigravity",
    auth: { ...claude.auth, type: "oauth-personal", label: "" },
  },
  claude,
] as unknown as NonNullable<SubscriptionUsageSnapshot["providers"]>;

/** Every read a phone must never cause is a defect here. */
const forbidden = Effect.die("A phone must never read a provider");

/** Lets every source reach the coalescing window, then closes it. */
const settle = Effect.forEach(Array.from({ length: 30 }), () => Effect.yieldNow, {
  discard: true,
}).pipe(Effect.andThen(TestClock.adjust("1 second")));

const fixture = Effect.gen(function* () {
  const codex = yield* SubscriptionRef.make(codexAccount);
  const subscriptions = yield* SubscriptionRef.make<SubscriptionUsageSnapshot>({
    status: "ready",
    providers,
    reason: null,
  });
  const keys = yield* SubscriptionRef.make<ProviderKeyUsageSnapshot>({
    connections: [
      {
        connectionId: connection.id,
        observedAt: 3_000,
        readFailed: false,
        balance: { amount: 2.9, currency: "CNY", remainingPercent: 29 },
        windows: [],
      },
    ],
  });
  const nodex = yield* SubscriptionRef.make<NodexAccountSnapshot>({
    revision: 1,
    configured: true,
    status: "signed-in",
    account: {
      issuer: "https://login.example.com",
      subject: "owner",
      email: "owner@example.com",
      name: null,
      imageUrl: null,
    },
    connection: "available",
    persistence: "secure",
    error: null,
    creditsPerUsd: 25,
    credit: { balance: 4, unit: "USD" },
    creditBaseline: 8,
  });
  const meters = yield* SubscriptionRef.make<UsageMeterSettings>(DEFAULT_USAGE_METER_SETTINGS);
  const services = Layer.mergeAll(
    Layer.succeed(CoreModules, {
      library: {
        read: () =>
          Effect.gen(function* () {
            // The answer is about this computer, so the phone's own proof must not be asked with.
            assert.isNull(yield* HostInvocation);
            return { value: { kind: "local_member", value: { id: OWNER } } };
          }),
      },
    } as unknown as CoreModules["Service"]),
    Layer.succeed(CodexAccount, {
      snapshot: codex,
      refresh: forbidden,
      readUsageLimits: forbidden,
    } as unknown as CodexAccount["Service"]),
    Layer.succeed(AgentRuntimeSubscriptionUsage, {
      snapshot: subscriptions,
      refresh: forbidden,
      reread: forbidden,
      logoutClaude: () => forbidden,
    }),
    Layer.succeed(ProviderKeyUsage, {
      read: SubscriptionRef.get(keys),
      changes: SubscriptionRef.changes(keys),
      refresh: () => forbidden,
    }),
    Layer.succeed(NodexAccount, {
      read: SubscriptionRef.get(nodex),
      changes: SubscriptionRef.changes(nodex),
      refresh: forbidden,
      refreshModels: forbidden,
    } as unknown as NodexAccount["Service"]),
    Layer.succeed(ApplicationSettings, {
      snapshot: () =>
        Effect.map(SubscriptionRef.get(meters), (usageMeters) => ({
          usageMeters,
          providerKeys: { connections: [connection] },
        })),
      usageMeterSettingsChanges: SubscriptionRef.changes(meters),
      providerKeySettingsChanges: Stream.empty,
    } as unknown as ApplicationSettings["Service"]),
  );
  const usage = yield* PhoneUsage.pipe(Effect.provide(live.pipe(Layer.provide(services))));
  const watch = Effect.fnUntraced(function* (memberId: string) {
    const sent: (readonly UsageAccount[])[] = [];
    yield* usage.accounts(memberId).pipe(
      Stream.runForEach((accounts) => Effect.sync(() => sent.push(accounts))),
      Effect.provideService(HostInvocation, "phone-proof"),
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* settle;
    return sent;
  });
  return { codex, meters, watch };
});

it.effect("sends the rail's cached readings to the owner's phone and follows them", () =>
  Effect.gen(function* () {
    const { codex, meters, watch } = yield* fixture;
    const sent = yield* watch(OWNER);
    assert.equal(sent.length, 1);
    assert.deepEqual(
      sent[0]?.map(({ mark, title, account, windows, balance }) => [
        mark,
        title,
        account,
        windows.map(({ label, usedPercent }) => `${label} ${usedPercent}`),
        balance && [balance.amount, balance.currency, balance.remainingPercent, balance.severity],
      ]),
      [
        ["nodex", "Nodex", "owner@example.com", [], [100, null, 50, "normal"]],
        ["openai", "Codex", "owner@example.com", ["5-hour 38", "Weekly 10"], null],
        ["claude", "Claude", "owner@example.com", ["5-hour 20"], null],
        ["antigravity", "Antigravity", "owner@example.com", ["Session 20"], null],
        ["deepseek", "DeepSeek", "API key ••••3f2a", [], [2.9, "CNY", 29, undefined]],
      ],
    );

    yield* SubscriptionRef.set(codex, { ...codexAccount, rateLimitsReadFailed: true });
    yield* settle;
    assert.isTrue(sent.at(-1)?.[1]?.readFailed);

    // Turning a meter off on the desktop takes it off the phone.
    yield* SubscriptionRef.set(meters, {
      ...DEFAULT_USAGE_METER_SETTINGS,
      codex: false,
      claude: false,
    });
    yield* settle;
    assert.deepEqual(
      sent.at(-1)?.map(({ title }) => title),
      ["Nodex", "Antigravity", "DeepSeek"],
    );
  }).pipe(Effect.scoped),
);

it.effect("never tells another Member's phone what this computer is signed in to", () =>
  Effect.gen(function* () {
    const { codex, watch } = yield* fixture;
    const owner = yield* watch(OWNER);
    const sent = yield* watch("guest");
    yield* SubscriptionRef.set(codex, { ...codexAccount, rateLimitsUpdatedAt: 5_000 });
    yield* settle;
    assert.equal(owner.length, 2);
    assert.deepEqual(sent, []);
  }).pipe(Effect.scoped),
);
