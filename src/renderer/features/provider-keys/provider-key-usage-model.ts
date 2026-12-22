import { getIntl, type IntlShape } from "@/lib/i18n";
import { formatUsageBalance } from "@/lib/usage-meter";
import type { ProviderKeyUsage } from "../../../shared/provider-key-usage";

/** A connection's balance for its settings row, such as `¥2.90 left`; null without one. */
export function providerKeyBalanceLabel(
  usage: ProviderKeyUsage | undefined,
  intl: IntlShape = getIntl(),
): string | null {
  if (!usage?.balance) return null;
  return usage.balance.amount <= 0
    ? intl.formatMessage({
        id: "providerKeys.providerKeyUsage.balanceUsedUp",
        defaultMessage: "Balance used up",
      })
    : intl.formatMessage(
        { id: "providerKeys.providerKeyUsage.balanceLeft", defaultMessage: "{balance} left" },
        { balance: formatUsageBalance(usage.balance, intl.locale) },
      );
}
