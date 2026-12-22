/**
 * A prepaid balance as of its last top-up and now. A balance has no full mark of its own, so its
 * meter measures what is left of the last top-up; a top-up refills it.
 */
export interface BalanceGauge {
  readonly baseline: number;
  readonly balance: number;
}

/** A rise smaller than this, such as a refunded request, is not a top-up. */
const TOP_UP_FLOOR = 0.125;

export function nextBalanceGauge(previous: BalanceGauge | null, balance: number): BalanceGauge {
  const refilled = !previous || previous.baseline <= 0 || balance > previous.balance + TOP_UP_FLOOR;
  return { baseline: refilled ? Math.max(balance, 0) : previous.baseline, balance };
}

/** What is left of the last top-up, as a whole percentage. */
export const balanceGaugePercent = (gauge: BalanceGauge): number =>
  gauge.baseline > 0
    ? Math.round(Math.max(0, Math.min(1, gauge.balance / gauge.baseline)) * 100)
    : 0;
