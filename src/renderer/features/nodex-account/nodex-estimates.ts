import type { IntlShape } from "@/lib/i18n";
import {
  formatLocalEstimate,
  nodexLocalCurrency,
  type NodexLocalCurrency,
} from "@/lib/nodex-money";
import type { NodexAccountSnapshot } from "../../../shared/nodex-account";

/** A dollar amount in the person's own currency, marked as the estimate it is: `≈ ¥66.61`. */
export const approximateInLocal = (usd: number, local: NodexLocalCurrency, intl: IntlShape) =>
  intl.formatMessage(
    { id: "account.nodexEstimates.approximately", defaultMessage: "≈ {amount}" },
    { amount: formatLocalEstimate(usd, local, intl.locale) },
  );

/** What the wallet holds in the person's own currency; nothing when there's no rate or no money. */
export function approximateBalance(
  snapshot: NodexAccountSnapshot | undefined,
  intl: IntlShape,
): string | null {
  const local = nodexLocalCurrency(snapshot?.modelStatus, intl.locale);
  const balance = snapshot?.credit?.balance;
  return local && balance !== undefined && balance > 0
    ? approximateInLocal(balance, local, intl)
    : null;
}
