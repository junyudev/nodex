import { isHostedChat } from "@/lib/hosted-chat";
import { usageWords, type UsageReading } from "@/lib/usage-meter";
import {
  providerKeyRuntimeInstanceId,
  type ProviderKeyConnection,
} from "../../../shared/provider-keys";
import type { ProviderKeyUsage } from "../../../shared/provider-key-usage";
import { providerKeyUsageReading, reportedProviderKeys } from "../../../shared/usage-readings";
import { useProviderKeyUsage } from "./use-provider-key-usage";
import { useProviderKeys } from "./use-provider-keys";

/** One enabled connection whose provider reported usage for its key. */
export interface ProviderKeyUsageAccount {
  readonly connection: ProviderKeyConnection;
  readonly usage: ProviderKeyUsage;
  readonly reading: UsageReading;
}

export interface ProviderKeyUsageAccounts {
  readonly accounts: readonly ProviderKeyUsageAccount[];
  /** The meter reading of a runtime instance that is one of these connections. */
  readonly readingOf: (instanceId: string) => UsageReading | null;
  /** Asks the provider again, no more than once a minute per connection. */
  readonly refresh: (connectionId?: string) => Promise<unknown>;
}

/** API key connections as usage accounts, shared by the rail, the Inbox's plan and Settings. */
export function useProviderKeyUsageAccounts(): ProviderKeyUsageAccounts | null {
  const usage = useProviderKeyUsage();
  const keys = useProviderKeys(undefined, { enabled: !isHostedChat() });
  if (!usage) return null;
  const accounts = reportedProviderKeys(
    keys.settings?.connections ?? [],
    usage.snapshot?.connections ?? [],
  ).map((entry): ProviderKeyUsageAccount => ({
    ...entry,
    reading: providerKeyUsageReading(entry.connection, entry.usage, usageWords),
  }));
  return {
    accounts,
    readingOf: (instanceId) =>
      accounts.find(({ connection }) => providerKeyRuntimeInstanceId(connection) === instanceId)
        ?.reading ?? null,
    refresh: usage.refresh,
  };
}
