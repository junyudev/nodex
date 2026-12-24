import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import type { PlanType } from "@nodex/codex-app-server-protocol";
import type { UsageCredits, UsageLevels, UsageWindowReading } from "@nodex/mobile-protocol";
import type { AgentBackendBinding } from "./agent-backend";
import type { SubscriptionUsageSnapshot } from "./agent-runtime-api";
import { CODEX_BINDING } from "./agents/codex";
import { agentDefinition } from "./agents/registry";
import { providerKeyMeterPreference, type ProviderKeyUsage } from "./provider-key-usage";
import {
  providerKeyPresetOfInstanceId,
  providerKeyRuntimeInstanceId,
  type ProviderKeyConnection,
} from "./provider-keys";
import {
  hasSubscriptionLimits,
  meteredSubscriptionProviders,
  subscriptionMeter,
  subscriptionUsageProvider,
} from "./subscription-usage";
import type { CodexAccountSnapshot, CodexRateLimitsSnapshot } from "./types";
import type { UsageMeterSettings } from "./usage-meter-settings";

/**
 * One account's subscription usage, normalized across Agent backends for one shared meter. Every
 * surface builds it here from what Main keeps, so a window and a phone read an account alike.
 */
export type UsageProvider = AgentBackendBinding["driver"];

export interface UsageReading extends UsageLevels {
  readonly provider: UsageProvider;
  /**
   * The one Agent instance this account belongs to, such as an API key connection, so its meter
   * shows that instance's mark; absent for an account several instances share.
   */
  readonly instanceId?: string;
  /** Identifies the account whose quota this is, so two readers of one account share a meter. */
  readonly key: string;
  readonly title: string;
  readonly account: string | null;
  readonly plan: string | null;
  readonly metered: boolean;
}

/** A window's length in the largest unit that names it: 300 minutes are 5 hours. */
export interface UsageWindowSpan {
  readonly unit: "month" | "week" | "day" | "hour" | "minute";
  readonly count: number;
}

/** The names a reading needs, in the language of whoever it is shown to. */
export interface UsageWords {
  /** A window named by its length, such as `5-hour` or `Weekly`. */
  readonly window: (span: UsageWindowSpan) => string;
  /** The plan of a Codex account billed by an OpenAI API key. */
  readonly openAiApiKey: () => string;
  /** The account behind an API key connection, by the key's last characters. */
  readonly apiKey: (hint: string) => string;
}

const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;
const MINUTES_PER_WEEK = 7 * MINUTES_PER_DAY;
const MINUTES_PER_MONTH = 30 * MINUTES_PER_DAY;
/** Calendar months run 28 to 31 days; anything shorter is counted in weeks. */
const MINUTES_PER_MONTH_MIN = 28 * MINUTES_PER_DAY;

export function usageWindowSpan(durationMins?: number | null): UsageWindowSpan | null {
  if (!durationMins || durationMins <= 0) return null;
  const minutes = Math.round(durationMins);
  const count = (unit: number) => Math.max(1, Math.round(minutes / unit));
  if (minutes >= MINUTES_PER_MONTH_MIN) return { unit: "month", count: count(MINUTES_PER_MONTH) };
  if (minutes >= MINUTES_PER_WEEK) return { unit: "week", count: count(MINUTES_PER_WEEK) };
  if (minutes >= MINUTES_PER_DAY) return { unit: "day", count: count(MINUTES_PER_DAY) };
  if (minutes >= MINUTES_PER_HOUR) return { unit: "hour", count: count(MINUTES_PER_HOUR) };
  return { unit: "minute", count: minutes };
}

function windowLabel(durationMins: number | null | undefined, words: UsageWords): string | null {
  const span = usageWindowSpan(durationMins);
  return span && words.window(span);
}

const CHATGPT_PLAN_LABELS: Readonly<Record<PlanType, string | null>> = {
  free: "Free",
  go: "Go",
  plus: "Plus",
  pro: "Pro",
  prolite: "Pro Lite",
  promax: "Pro Max",
  sci: "Academic Researchers",
  sci_plus: "Academic Researchers Plus",
  team: "Team",
  business: "Business",
  self_serve_business_prolite: "Business",
  self_serve_business_usage_based: "Business",
  enterprise: "Enterprise",
  ent26: "Enterprise",
  hc_consumption: "Healthcare",
  law: "Law",
  finserv: "Financial Services",
  enterprise_cbp_automation: "Enterprise",
  enterprise_cbp_usage_based: "Enterprise",
  edu: "Edu",
  edu_plus: "Edu Plus",
  edu_pro: "Edu Pro",
  unknown: null,
};

/** Plans whose credits are the person's own; a workspace's balance is a pool shared with others. */
const PERSONAL_CREDIT_PLANS: ReadonlySet<string> = new Set<PlanType>([
  "free",
  "go",
  "plus",
  "prolite",
  "pro",
  "promax",
]);

function codexCredits(
  planType: string,
  credits: CodexRateLimitsSnapshot["credits"],
): UsageCredits | null {
  if (!credits?.hasCredits || !PERSONAL_CREDIT_PLANS.has(planType)) return null;
  if (credits.unlimited) return "unlimited";
  const balance = Number(credits.balance);
  return Number.isFinite(balance) && balance > 0 ? balance : null;
}

/** Names a ChatGPT plan for display, title-casing plans this build does not know yet. */
export function formatChatGptPlan(planType: string): string {
  const known: Readonly<Record<string, string | null>> = CHATGPT_PLAN_LABELS;
  const label = Object.hasOwn(known, planType)
    ? known[planType]
    : planType
        .split("_")
        .filter(Boolean)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(" ");
  return label ? `ChatGPT ${label}` : "ChatGPT";
}

function codexWindow(
  id: string,
  window: CodexRateLimitsSnapshot["primary"],
  words: UsageWords,
): UsageWindowReading | null {
  const label = windowLabel(window?.windowDurationMins, words);
  if (!window || !label) return null;
  return {
    id,
    label,
    usedPercent: window.usedPercent,
    resetsAt: window.resetsAt ?? null,
    durationMins: window.windowDurationMins ?? null,
    scope: "account",
  };
}

/** The signed-in Codex account's usage, or null while no account is known. */
export function codexUsageReading(
  snapshot: CodexAccountSnapshot | null,
  words: UsageWords,
): UsageReading | null {
  const account = snapshot?.account;
  if (!snapshot || !account) return null;
  if (account.type === "apiKey") {
    return {
      provider: CODEX_BINDING.driver,
      key: "codex:api-key",
      title: "Codex",
      account: null,
      plan: words.openAiApiKey(),
      metered: false,
      windows: [],
      observedAt: null,
      readFailed: false,
      credits: null,
      balance: null,
    };
  }
  const limits = snapshot.rateLimits;
  return {
    provider: CODEX_BINDING.driver,
    key: `codex:${account.email}`,
    title: "Codex",
    account: account.email,
    plan: formatChatGptPlan(account.planType),
    metered: true,
    windows: [
      codexWindow("primary", limits?.primary, words),
      codexWindow("secondary", limits?.secondary, words),
    ].filter((window) => window !== null),
    observedAt: snapshot.rateLimitsUpdatedAt ?? null,
    readFailed: snapshot.rateLimitsReadFailed ?? false,
    credits: codexCredits(account.planType, limits?.credits),
    balance: null,
  };
}

type RuntimeProvider = AgentRuntimeOperations["providers.read"]["output"][number];

function epochMs(iso: string | undefined): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

/** A runtime Agent's catalog usage, retaining only the limits and account identity it reports. */
export function runtimeUsageReading(
  provider: RuntimeProvider,
  readFailed: boolean,
  words: UsageWords,
): UsageReading {
  const definition = agentDefinition(provider.driver);
  const meter = definition.usageMeter;
  const kind = subscriptionUsageProvider(provider) ?? (definition.driver || provider.driver);
  const limits = provider.usageLimits;
  const auth = provider.auth;
  const windows = (limits?.windows ?? []).map((window): UsageWindowReading => {
    const scope =
      !meter?.accountWindows || meter.accountWindows.includes(window.id) ? "account" : "model";
    return {
      id: window.id,
      label:
        !meter?.keepWindowLabels && scope === "account"
          ? (windowLabel(window.windowDurationMins, words) ?? window.label)
          : window.label,
      usedPercent: window.usedPercent,
      resetsAt: epochMs(window.resetsAt),
      durationMins: window.windowDurationMins ?? null,
      scope,
      ...(meter?.separateQuotas ? { quota: window.id.replace(/-(?:5h|weekly)$/, "") } : {}),
    };
  });
  const accountIdentity =
    auth.email || auth.workspaceId ? `${auth.email ?? ""}|${auth.workspaceId ?? ""}` : null;
  const identity =
    accountIdentity ?? limits?.credentialFingerprint ?? `instance:${provider.instanceId}`;
  return {
    provider: kind,
    key: `${kind}:${identity}`,
    title:
      (meter?.keepProfileLabel ? provider.displayName : undefined) ??
      meter?.label ??
      provider.displayName ??
      definition.label,
    account: auth.email ?? (limits?.creditBalance ? (auth.label ?? null) : null),
    plan: limits?.creditBalance?.plan ?? auth.label ?? null,
    metered: meter ? hasSubscriptionLimits(provider) : true,
    windows,
    observedAt: windows.length > 0 || limits?.creditBalance ? epochMs(limits?.checkedAt) : null,
    readFailed: readFailed || limits?.unavailable?.reason === "probeFailed",
    // The Agent catalog reports windows only; the signed-in account's own reading has credits.
    credits: null,
    balance: limits?.creditBalance
      ? {
          amount: limits.creditBalance.remaining,
          currency: null,
          remainingPercent: limits.creditBalance.total
            ? Math.min(100, (100 * limits.creditBalance.remaining) / limits.creditBalance.total)
            : null,
        }
      : null,
  };
}

/** One subscription account's meter and the Agents that read it. */
export interface SubscriptionUsageAccount {
  readonly reading: UsageReading;
  readonly instanceIds: readonly string[];
}

/**
 * One meter per subscription account in Main's snapshot. Agents that read one account
 * collapse into its freshest reading; a read that failed marks every reading it kept.
 */
export function subscriptionUsageAccounts(
  snapshot: SubscriptionUsageSnapshot | null | undefined,
  words: UsageWords,
): readonly SubscriptionUsageAccount[] {
  const readFailed = snapshot?.status === "unavailable";
  const byAccount = new Map<string, SubscriptionUsageAccount>();
  for (const provider of meteredSubscriptionProviders(snapshot?.providers)) {
    const reading = runtimeUsageReading(provider, readFailed, words);
    const existing = byAccount.get(reading.key);
    if (!existing) {
      byAccount.set(reading.key, { reading, instanceIds: [provider.instanceId] });
      continue;
    }
    const fresher =
      (reading.observedAt ?? -1) > (existing.reading.observedAt ?? -1) ? reading : existing.reading;
    byAccount.set(reading.key, {
      reading: { ...fresher, title: subscriptionMeter(fresher.provider)?.label ?? fresher.title },
      instanceIds: [...existing.instanceIds, provider.instanceId],
    });
  }
  return [...byAccount.values()];
}

/** The subscription accounts whose meters the Profile shows, in the order it shows them. */
export function shownSubscriptionAccounts(
  accounts: readonly SubscriptionUsageAccount[],
  meters: UsageMeterSettings,
): readonly SubscriptionUsageAccount[] {
  return accounts
    .filter(({ reading }) => meters[reading.provider] !== false)
    .toSorted((left, right) => left.reading.provider.localeCompare(right.reading.provider));
}

/** The enabled connections whose provider reported usage for their key, each with that usage. */
export function reportedProviderKeys(
  connections: readonly ProviderKeyConnection[],
  reported: readonly ProviderKeyUsage[],
): readonly { readonly connection: ProviderKeyConnection; readonly usage: ProviderKeyUsage }[] {
  return reported.flatMap((usage) => {
    const connection = connections.find(({ id, enabled }) => enabled && id === usage.connectionId);
    return connection ? [{ connection, usage }] : [];
  });
}

/**
 * A connection's usage as one account meter: its own mark and name, the key it reads with, a
 * plan's windows and the balance against its last top-up.
 */
export function providerKeyUsageReading(
  connection: ProviderKeyConnection,
  usage: ProviderKeyUsage,
  words: UsageWords,
): UsageReading {
  return {
    provider: connection.agent,
    instanceId: providerKeyRuntimeInstanceId(connection),
    key: providerKeyMeterPreference(connection.id),
    title: connection.displayName,
    account: connection.keyHint ? words.apiKey(connection.keyHint) : null,
    plan: null,
    metered: true,
    windows: usage.windows.map((window) => ({
      id: window.id,
      label: windowLabel(window.durationMins, words) ?? window.id,
      usedPercent: window.usedPercent,
      resetsAt: window.resetsAt,
      durationMins: window.durationMins,
      scope: "account",
    })),
    observedAt: usage.observedAt,
    readFailed: usage.readFailed,
    credits: null,
    balance: usage.balance,
  };
}

/** The brand mark of a reading's account: its one connection's, else its Agent's; null without one. */
export function usageMark(reading: Pick<UsageReading, "provider" | "instanceId">): string | null {
  const preset = reading.instanceId ? providerKeyPresetOfInstanceId(reading.instanceId) : null;
  const driver = subscriptionMeter(reading.provider)?.driver ?? reading.provider;
  return preset ?? agentDefinition(driver).icon ?? null;
}
