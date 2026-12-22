import type { UsageAccount } from "@nodex/mobile-protocol";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HostInvocation } from "../../host/HostInvocation";
import { PhoneUsage } from "../../host/mobile/PhoneUsage";
import {
  describeCreditGauge,
  nodexCreditGauge,
  type NodexAccountSnapshot,
} from "../../shared/nodex-account";
import { providerKeyMeterPreference } from "../../shared/provider-key-usage";
import {
  codexUsageReading,
  providerKeyUsageReading,
  reportedProviderKeys,
  shownSubscriptionAccounts,
  subscriptionUsageAccounts,
  usageMark,
  type UsageReading,
  type UsageWords,
} from "../../shared/usage-readings";
import { AgentRuntimeSubscriptionUsage } from "../agent-runtime/AgentRuntimeSubscriptionUsage";
import { CodexAccount } from "../codex-application/CodexAccount";
import { CoreApplicationAgent } from "../core-runtime/CoreApplicationAgent";
import { CoreModules } from "../core-runtime/CoreModules";
import { NodexAccount } from "../nodex-account/NodexAccount";
import { ProviderKeyUsage } from "../provider-keys/ProviderKeyUsage";
import { ApplicationSettings } from "../settings/ApplicationSettings";

const EVERY_ONE = { month: "Monthly", week: "Weekly", day: "Daily" } as const;

/** The phone app speaks English, whatever the desktop's display language is. */
const englishWords: UsageWords = {
  window: ({ unit, count }) =>
    count === 1 && unit in EVERY_ONE
      ? EVERY_ONE[unit as keyof typeof EVERY_ONE]
      : `${count}-${unit}`,
  openAiApiKey: () => "OpenAI API key",
  apiKey: (hint) => `API key ••••${hint}`,
};

/** Only what a ring and its row draw; how this computer tells accounts apart stays here. */
const phoneAccount = (reading: UsageReading): UsageAccount => ({
  mark: usageMark(reading) ?? "agent",
  title: reading.title,
  account: reading.account,
  plan: reading.plan,
  windows: reading.windows.map((window) => ({ ...window })),
  observedAt: reading.observedAt,
  readFailed: reading.readFailed,
  credits: reading.credits,
  balance: reading.balance && { ...reading.balance },
  separateQuotas: reading.separateQuotas,
});

/** Nodex credits, metered like the rail does: only for an account that has held some. */
function nodexCreditAccount(snapshot: NodexAccountSnapshot): readonly UsageAccount[] {
  if (snapshot.status !== "signed-in" || !snapshot.creditBaseline) return [];
  const gauge = nodexCreditGauge(snapshot);
  const level = gauge && describeCreditGauge(gauge);
  return [
    {
      mark: "nodex",
      title: "Nodex",
      account: snapshot.account?.email ?? null,
      plan: null,
      windows: [],
      observedAt: null,
      readFailed: false,
      credits: null,
      balance: gauge &&
        level && {
          // A fraction of a credit is never shown as something left to spend.
          amount: Math.max(0, Math.trunc(gauge.balance)),
          currency: null,
          remainingPercent: level.percent,
          severity: level.severity,
        },
    },
  ];
}

/**
 * The rail's meters as this computer's owner sees them on a phone: the same accounts, in the
 * order they stand up from the rail's foot, without the ones their settings turn off.
 */
export const live = Layer.effect(
  PhoneUsage,
  Effect.gen(function* () {
    const core = yield* CoreModules;
    const settings = yield* ApplicationSettings;
    const codex = yield* CodexAccount;
    const subscriptions = yield* AgentRuntimeSubscriptionUsage;
    const providerKeys = yield* ProviderKeyUsage;
    const nodex = yield* NodexAccount;

    const read = Effect.gen(function* () {
      const { usageMeters: meters, providerKeys: keys } = yield* settings.snapshot();
      const codexReading = codexUsageReading(
        yield* SubscriptionRef.get(codex.snapshot),
        englishWords,
      );
      const subscribed = shownSubscriptionAccounts(
        subscriptionUsageAccounts(yield* SubscriptionRef.get(subscriptions.snapshot), englishWords),
        meters,
      );
      const connected = reportedProviderKeys(
        keys.connections,
        (yield* providerKeys.read).connections,
      ).filter(({ connection }) => meters[providerKeyMeterPreference(connection.id)] !== false);
      const fromTop = [
        ...connected.map(({ connection, usage }) =>
          phoneAccount(providerKeyUsageReading(connection, usage, englishWords)),
        ),
        ...subscribed.map(({ reading }) => phoneAccount(reading)),
        // An account billed by use has no level to show at a glance.
        ...(meters.codex && codexReading?.metered ? [phoneAccount(codexReading)] : []),
        ...(meters.nodexCredit ? nodexCreditAccount(yield* nodex.read) : []),
      ];
      return fromTop.reverse();
    });

    /** Each starts with what it holds now, so an open channel hears the current readings first. */
    const sources: readonly Stream.Stream<unknown>[] = [
      SubscriptionRef.changes(codex.snapshot),
      SubscriptionRef.changes(subscriptions.snapshot),
      providerKeys.changes,
      nodex.changes,
      settings.usageMeterSettingsChanges,
      settings.providerKeySettingsChanges,
    ];
    const changes = Stream.mergeAll(sources, { concurrency: "unbounded" }).pipe(
      Stream.groupedWithin(64, "250 millis"),
      // Settings that cannot be read right now leave the phone with what it already shows.
      Stream.mapEffect(() => Effect.option(read)),
      Stream.filter(Option.isSome),
      Stream.map(({ value }) => value),
      Stream.changesWith((left, right) => JSON.stringify(left) === JSON.stringify(right)),
    );

    /** The Member this computer acts as; read as the computer itself, not as the phone. */
    const ownerId = core.library.read({ kind: "local_member" }).pipe(
      Effect.map(({ value }) => (value.kind === "local_member" ? value.value.id : null)),
      Effect.provideService(HostInvocation, null),
      Effect.provideService(CoreApplicationAgent, null),
    );

    return PhoneUsage.of({
      accounts: (memberId) =>
        Stream.unwrap(
          ownerId.pipe(
            Effect.map((owner) => (owner === memberId ? changes : Stream.empty)),
            // Without knowing whose computer this is, its accounts stay on it.
            Effect.catch((cause) =>
              Effect.logWarning("Could not tell whose usage a phone may show", { cause }).pipe(
                Effect.as(Stream.empty),
              ),
            ),
          ),
        ),
    });
  }),
);
