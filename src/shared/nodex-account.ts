import type { UsageSeverity } from "@nodex/mobile-protocol";
import { z } from "zod";
import { balanceGaugePercent, type BalanceGauge } from "./balance-gauge";

/** Public identity only; Clerk credentials remain in the Profile's Main process. */
export const NodexAccountIdentitySchema = z
  .object({
    issuer: z.string().url(),
    subject: z.string().min(1).max(1024),
    email: z.string().max(1024).nullable(),
    name: z.string().max(1024).nullable(),
    imageUrl: z.string().max(4096).nullable(),
  })
  .strict();
export type NodexAccountIdentity = z.infer<typeof NodexAccountIdentitySchema>;

export const NODEX_ACCOUNT_ERROR_CODES = [
  "not-configured",
  "configuration",
  "network",
  "oauth-denied",
  "oauth-invalid-response",
  "oauth-timeout",
  "secure-storage",
  "invalid-grant",
  "identity-changed",
  "browser-open",
  "revocation-failed",
] as const;
export type NodexAccountErrorCode = (typeof NODEX_ACCOUNT_ERROR_CODES)[number];

const tokenPrice = z.number().finite().nonnegative().nullable();
const NodexTokenPricesSchema = z.object({
  input: tokenPrice,
  cacheRead: tokenPrice,
  cacheWrite: tokenPrice,
  output: tokenPrice,
});
export type NodexTokenPrices = z.infer<typeof NodexTokenPricesSchema>;

const pricingNotes = z.array(z.string().min(1).max(300)).max(8);

/** What the gateway charges, resolved on the server; the desktop only formats it. */
export const NodexModelPricingSchema = z.object({
  currency: z.literal("USD"),
  perTokens: z.number().int().positive(),
  notes: pricingNotes,
  /** The same notes in another display language, keyed by locale; `notes` is the fallback. */
  localizedNotes: z.record(z.string().min(2).max(16), pricingNotes).optional().catch(undefined),
  groups: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        label: z.string().min(1).max(64),
        description: z.string().max(300).nullable(),
        available: z.boolean(),
        models: z
          .array(
            z.object({
              id: z.string().min(1).max(256),
              label: z.string().min(1).max(128),
              /** Picks the brand mark only; an unknown provider simply shows none. */
              provider: z.string().min(1).max(64),
              /** The provider's official API price. */
              reference: NodexTokenPricesSchema,
              /** What this group charges for the model now. */
              effective: NodexTokenPricesSchema,
              /** Set only when one factor explains every price; otherwise no rate is claimed. */
              multiplier: z.number().finite().positive().nullable(),
            }),
          )
          .max(64),
      }),
    )
    .min(1)
    .max(8),
});
export type NodexModelPricing = z.infer<typeof NodexModelPricingSchema>;

/**
 * Reference rates for estimating dollars in a person's own currency. Display only: money keeps
 * moving in USD, and nothing is ever computed from an estimate.
 */
export const NodexExchangeRatesSchema = z.object({
  base: z.literal("USD"),
  /** When the server last observed these rates. */
  asOf: z.iso.datetime({ offset: true }),
  /** Units of each ISO 4217 currency per US dollar. */
  rates: z
    .record(z.string().regex(/^[A-Z]{3}$/u), z.number().finite().positive())
    .refine((rates) => Object.keys(rates).length <= 16),
});
export type NodexExchangeRates = z.infer<typeof NodexExchangeRatesSchema>;

/** Checkout methods the server declares, as Stripe names them; unknown ones are ignored. */
export const NODEX_PAYMENT_METHODS = ["card", "alipay", "wechat_pay"] as const;
export type NodexPaymentMethod = (typeof NODEX_PAYMENT_METHODS)[number];

/** Public supply observations; never an authorization to spend. */
export const NodexModelStatusSchema = z.object({
  /** The wallet stays in USD; people see credits at this server-owned rate. */
  creditsPerUsd: z.number().int().positive(),
  /** Display data can never cost a person their supply or Top up, so a bad table only hides. */
  pricing: NodexModelPricingSchema.nullable().optional().catch(null),
  exchangeRates: NodexExchangeRatesSchema.nullable().optional().catch(null),
  models: z.array(z.object({ id: z.string().min(1).max(256), available: z.boolean() })).max(100),
  topUp: z.object({
    available: z.boolean(),
    currency: z.literal("USD"),
    paymentMethods: z
      .array(z.string().min(1).max(32))
      .max(8)
      .transform((methods) =>
        methods.filter((method): method is NodexPaymentMethod =>
          (NODEX_PAYMENT_METHODS as readonly string[]).includes(method),
        ),
      )
      .optional()
      .catch(undefined),
    tiers: z
      .array(
        z.object({
          amount: z.number().finite().positive(),
          credit: z.number().finite().positive(),
          available: z.boolean(),
        }),
      )
      .max(20),
  }),
});
export type NodexModelStatus = z.infer<typeof NodexModelStatusSchema>;
export const NODEX_CHECKOUT_ERROR_CODES = [
  "unauthenticated",
  "forbidden_client",
  "tier_unavailable",
  "unavailable",
  "browser-open",
] as const;

export const NodexAccountSnapshotSchema = z
  .object({
    modelStatus: NodexModelStatusSchema.nullable().optional(),
    /** The last rate seen, so a status outage doesn't take a known balance off the screen. */
    creditsPerUsd: z.number().int().positive().nullable().optional(),
    checkoutPending: z.boolean().optional(),
    checkoutError: z.enum(NODEX_CHECKOUT_ERROR_CODES).nullable().optional(),
    credit: z
      .object({ balance: z.number().finite(), unit: z.literal("USD") })
      .nullable()
      .optional(),
    /**
     * What the wallet held at the last top-up this Profile saw, in USD; null for an account never
     * seen with credit. It outlives a balance that cannot be read right now.
     */
    creditBaseline: z.number().finite().positive().nullable().optional(),
    modelAccessError: z
      .enum(["unauthenticated", "forbidden_client", "email_unverified", "unavailable"])
      .nullable()
      .optional(),
    revision: z.number().int().nonnegative(),
    configured: z.boolean(),
    status: z.enum(["signed-out", "signing-in", "signed-in", "reauthentication-required"]),
    account: NodexAccountIdentitySchema.nullable(),
    connection: z.enum(["available", "unavailable"]),
    persistence: z.enum(["secure", "memory"]).nullable(),
    error: z.enum(NODEX_ACCOUNT_ERROR_CODES).nullable(),
  })
  .strict();
export type NodexAccountSnapshot = z.infer<typeof NodexAccountSnapshotSchema>;

/** The balance in credits, or null until both the wallet and the rate have been observed. */
export const nodexCreditBalance = (
  snapshot: Pick<NodexAccountSnapshot, "credit" | "creditsPerUsd"> | undefined,
): number | null =>
  snapshot?.credit && snapshot.creditsPerUsd
    ? snapshot.credit.balance * snapshot.creditsPerUsd
    : null;

/** The account's credits against their last top-up, or null until both have been observed. */
export function nodexCreditGauge(
  snapshot: Pick<NodexAccountSnapshot, "credit" | "creditBaseline" | "creditsPerUsd"> | undefined,
): BalanceGauge | null {
  const balance = nodexCreditBalance(snapshot);
  return balance === null
    ? null
    : { baseline: (snapshot?.creditBaseline ?? 0) * (snapshot?.creditsPerUsd ?? 0), balance };
}

/** Remaining share since the last top-up, and how loudly a meter should say so. */
export function describeCreditGauge(gauge: BalanceGauge): {
  readonly percent: number;
  readonly severity: UsageSeverity;
} {
  const percent = balanceGaugePercent(gauge);
  const severity =
    gauge.balance < 1
      ? "exhausted"
      : gauge.balance < 12 || percent <= 10
        ? "critical"
        : gauge.balance < 50 || percent <= 25
          ? "low"
          : "normal";
  return { percent, severity };
}
