import type { AppLocale } from "../../shared/i18n/locales";
import type { NodexModelStatus } from "../../shared/nodex-account";

/**
 * The money a display language's readers pay with, when it isn't the wallet's own dollars.
 * English reads dollars directly, so it has no entry and never sees an estimate.
 */
const LOCAL_CURRENCY: Readonly<Partial<Record<AppLocale, string>>> = { "zh-CN": "CNY" };

/** The person's own currency at the server's reference rate. */
export interface NodexLocalCurrency {
  /** ISO 4217 code. */
  readonly code: string;
  /** Units of this currency per US dollar. */
  readonly perUsd: number;
  /** When the server observed the rate. */
  readonly asOf: Date;
}

/** Null when the language reads dollars or the server has no fresh rate for its currency. */
export function nodexLocalCurrency(
  status: Pick<NodexModelStatus, "exchangeRates"> | null | undefined,
  locale: string,
): NodexLocalCurrency | null {
  const code = LOCAL_CURRENCY[locale as AppLocale];
  const rates = status?.exchangeRates;
  const perUsd = code === undefined ? undefined : rates?.rates[code];
  return code !== undefined && rates && perUsd !== undefined
    ? { code, perUsd, asOf: new Date(rates.asOf) }
    : null;
}

/** Dollars where money changes hands; a whole amount stays whole. */
export const formatUsd = (amount: number, locale: string): string =>
  new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(amount);

const localMoney = (amount: number, local: NodexLocalCurrency, locale: string): string =>
  new Intl.NumberFormat(locale, {
    style: "currency",
    currency: local.code,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    trailingZeroDisplay: "stripIfInteger",
  }).format(amount);

/** A dollar amount estimated in local currency, such as `¥66.61`; a whole amount drops its cents. */
export const formatLocalEstimate = (usd: number, local: NodexLocalCurrency, locale: string) =>
  localMoney(usd * local.perUsd, local, locale);

/** One unit of local currency, such as `¥1`, for stating a rate. */
export const formatLocalUnit = (local: NodexLocalCurrency, locale: string) =>
  localMoney(1, local, locale);

/** Credits one unit of local currency buys, to two decimals: `3.75`. */
export const formatCreditsPerLocalUnit = (
  creditsPerUsd: number,
  local: NodexLocalCurrency,
  locale: string,
): string =>
  new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(creditsPerUsd / local.perUsd);

/** A per-token price in local currency keeps a third decimal below one unit: `¥0.067`, `¥13.32`. */
export const formatLocalPrice = (
  usd: number,
  local: NodexLocalCurrency,
  locale: string,
): string => {
  const amount = usd * local.perUsd;
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: local.code,
    minimumFractionDigits: 2,
    maximumFractionDigits: amount < 1 ? 3 : 2,
  }).format(amount);
};

/** The reference rate itself, to four decimals: `¥6.6605`. */
export const formatLocalRate = (local: NodexLocalCurrency, locale: string): string =>
  new Intl.NumberFormat(locale, {
    style: "currency",
    currency: local.code,
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(local.perUsd);
