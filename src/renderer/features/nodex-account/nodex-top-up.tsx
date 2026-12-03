import { FormattedMessage, defineMessages, useIntl, type IntlShape } from "@/lib/i18n";
import type {
  NodexAccountSnapshot,
  NodexModelStatus,
  NodexPaymentMethod,
} from "../../../shared/nodex-account";
import { formatNodexCredits } from "../../../shared/nodex-models";
import { ActivitySpinnerIcon } from "@/components/shared/icons";
import { NodexTooltip } from "@/components/ui/tooltip";
import {
  formatCreditsPerLocalUnit,
  formatLocalRate,
  formatLocalUnit,
  formatUsd,
  nodexLocalCurrency,
  type NodexLocalCurrency,
} from "@/lib/nodex-money";
import { cn } from "@/lib/utils";
import { approximateInLocal } from "./nodex-estimates";
import type { useNodexAccount } from "./use-nodex-account";

type Account = ReturnType<typeof useNodexAccount>;
type Tier = NodexModelStatus["topUp"]["tiers"][number];

const paymentMethodLabels = defineMessages({
  card: { id: "account.nodexTopUp.paymentMethod.card", defaultMessage: "card" },
  alipay: { id: "account.nodexTopUp.paymentMethod.alipay", defaultMessage: "Alipay" },
  wechat_pay: { id: "account.nodexTopUp.paymentMethod.wechatPay", defaultMessage: "WeChat Pay" },
} satisfies Record<NodexPaymentMethod, unknown>);

/**
 * What credits cost. Dollars are exact; a language that pays in another currency leads with
 * what one unit of it buys, and the hover states the rate and how fresh it is.
 */
export function NodexCreditRate({ status }: { readonly status: NodexModelStatus }) {
  const intl = useIntl();
  const local = nodexLocalCurrency(status, intl.locale);
  const credits = formatNodexCredits(status.creditsPerUsd, intl.locale);
  const dollar = formatUsd(1, intl.locale);
  const perDollar = intl.formatMessage(
    { id: "account.nodexTopUp.creditsPerDollar", defaultMessage: "{credits} credits = {dollar}" },
    { credits, dollar },
  );
  const className = "text-xs text-token-description-foreground tabular-nums";
  if (!local) return <span className={className}>{perDollar}</span>;
  return (
    <NodexTooltip
      tooltipContent={
        <span className="flex flex-col gap-0.5 tabular-nums">
          <span>{perDollar}</span>
          <span>
            {intl.formatMessage(
              { id: "account.nodexTopUp.dollarInLocal", defaultMessage: "{dollar} ≈ {amount}" },
              { dollar, amount: formatLocalRate(local, intl.locale) },
            )}
          </span>
          <span className="opacity-70">
            {intl.formatMessage(
              {
                id: "account.nodexTopUp.referenceRateUpdated",
                defaultMessage: "Reference rate, updated {time}",
              },
              {
                time: intl.formatDate(local.asOf, {
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                }),
              },
            )}
          </span>
        </span>
      }
    >
      <span className={className}>
        {intl.formatMessage(
          {
            id: "account.nodexTopUp.creditsPerLocalUnit",
            defaultMessage: "{unit} ≈ {credits} credits",
          },
          {
            unit: formatLocalUnit(local, intl.locale),
            credits: formatCreditsPerLocalUnit(status.creditsPerUsd, local, intl.locale),
          },
        )}
      </span>
    </NodexTooltip>
  );
}

/** Payment progress or a categorical failure; nothing while idle. */
export function NodexCheckoutNotice({ snapshot }: { snapshot: NodexAccountSnapshot | undefined }) {
  const intl = useIntl();
  const error = snapshot?.checkoutError;
  const message =
    error === "tier_unavailable"
      ? intl.formatMessage({
          id: "account.nodexTopUp.thisTopUpIsUnavailable",
          defaultMessage: "This top-up is unavailable.",
        })
      : error === "unauthenticated"
        ? intl.formatMessage({
            id: "account.nodexTopUp.signInAgainToTop",
            defaultMessage: "Sign in again to top up.",
          })
        : error === "forbidden_client"
          ? intl.formatMessage({
              id: "account.nodexTopUp.topUpIsnTAvailable",
              defaultMessage: "Top up isn't available in this build.",
            })
          : error === "browser-open"
            ? intl.formatMessage({
                id: "account.nodexTopUp.couldnTOpenYourBrowser",
                defaultMessage: "Couldn't open your browser. Try again.",
              })
            : error
              ? intl.formatMessage({
                  id: "account.nodexTopUp.topUpIsTemporarilyUnavailable",
                  defaultMessage: "Top up is temporarily unavailable.",
                })
              : snapshot?.checkoutPending
                ? intl.formatMessage({
                    id: "account.nodexTopUp.waitingForPayment",
                    defaultMessage: "Waiting for payment…",
                  })
                : null;
  if (!message) return null;
  return (
    <span
      role={error ? "alert" : "status"}
      className="inline-flex items-center gap-1.5 text-xs text-token-text-secondary"
    >
      {!error ? <ActivitySpinnerIcon className="icon-xxs" /> : null}
      {message}
    </span>
  );
}

/**
 * One purchasable tier: dollars on the left, with their local estimate beneath when the person
 * pays in another currency, and the credits they add on the right.
 */
function TopUpTile({
  tier,
  creditsPerUsd,
  local,
  compact,
  disabled,
  onSelect,
}: {
  readonly tier: Tier;
  readonly creditsPerUsd: number;
  readonly local: NodexLocalCurrency | null;
  readonly compact: boolean;
  readonly disabled: boolean;
  readonly onSelect: () => void;
}) {
  const intl = useIntl();
  const bonus = Math.round((tier.credit / tier.amount - 1) * 100);
  const credits = formatNodexCredits(Math.round(tier.credit * creditsPerUsd), intl.locale);
  const price = formatUsd(tier.amount, intl.locale);
  const estimate = local ? approximateInLocal(tier.amount, local, intl) : null;
  return (
    <button
      type="button"
      aria-label={
        estimate
          ? intl.formatMessage(
              {
                id: "account.nodexTopUp.payValueAboutValueForCredits",
                defaultMessage: "Pay {price} ({estimate}) for {credits} credits",
              },
              { price, estimate, credits },
            )
          : intl.formatMessage(
              {
                id: "account.nodexTopUp.payValueForValueCredits",
                defaultMessage: "Pay {value1} for {value2} credits",
              },
              { value1: price, value2: credits },
            )
      }
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "flex border border-token-border text-left outline-none",
        compact
          ? "flex-col gap-0.5 rounded-lg px-3 py-2"
          : "items-center justify-between gap-3 rounded-2xl px-4 py-3.5",
        "bg-(--color-background-panel,var(--color-token-bg-fog)) transition-colors duration-150",
        "hover:border-token-foreground/20 hover:bg-token-list-hover-background",
        "focus-visible:ring-2 focus-visible:ring-(--sidebar-ring)/35",
        "disabled:pointer-events-none disabled:opacity-45",
      )}
    >
      <span
        className={cn("flex", compact ? "flex-wrap items-baseline gap-x-1.5" : "flex-col gap-0.5")}
      >
        <span
          className={cn(
            "font-medium tracking-tight text-token-foreground tabular-nums",
            compact ? "text-base" : "text-xl",
          )}
        >
          {price}
        </span>
        {estimate ? (
          <span className="text-xs text-token-description-foreground tabular-nums">{estimate}</span>
        ) : null}
      </span>
      <span className={cn("flex", compact ? "items-baseline gap-1.5" : "flex-col items-end")}>
        <span className={cn("text-token-foreground tabular-nums", compact ? "text-xs" : "text-sm")}>
          {credits}{" "}
          <span className="text-token-description-foreground">
            {intl.formatMessage({ id: "account.nodexTopUp.creditUnit", defaultMessage: "credits" })}
          </span>
        </span>
        {bonus > 0 ? (
          <span className="text-xs text-(--green-text) tabular-nums">+{bonus}%</span>
        ) : null}
      </span>
    </button>
  );
}

/** How Checkout takes payment and, when tiles show estimates, what they are estimates of. */
function topUpTerms(
  methods: readonly NodexPaymentMethod[],
  local: NodexLocalCurrency | null,
  intl: IntlShape,
): string | null {
  const terms = [
    methods.length > 0
      ? intl.formatMessage(
          { id: "account.nodexTopUp.payWith", defaultMessage: "Pay with {methods}" },
          {
            methods: intl.formatList(
              methods.map((method) => intl.formatMessage(paymentMethodLabels[method])),
              { type: "disjunction" },
            ),
          },
        )
      : null,
    local
      ? intl.formatMessage(
          {
            id: "account.nodexTopUp.chargedInDollars",
            defaultMessage: "Charged in US dollars; {currency} amounts are estimates",
          },
          {
            currency:
              new Intl.DisplayNames(intl.locale, { type: "currency" }).of(local.code) ?? local.code,
          },
        )
      : null,
  ].filter((term) => term !== null);
  return terms.length > 0 ? terms.join(" · ") : null;
}

/** The server's tiers, always laid out; paused supply keeps them visible but unavailable. */
export function NodexTopUpTiers({
  account,
  compact = false,
}: {
  account: Account;
  /** Tiles narrow enough for three to sit inside a row. */
  compact?: boolean;
}) {
  const intl = useIntl();
  const snapshot = account.snapshot;
  const status = snapshot?.modelStatus;
  const topUp = status?.topUp;
  if (!status || !topUp) {
    return (
      <p className="m-0 text-xs text-token-text-secondary">
        <FormattedMessage
          id="account.nodexTopUp.topUpIsTemporarilyUnavailable"
          defaultMessage="Top up is temporarily unavailable."
        />
      </p>
    );
  }
  const local = nodexLocalCurrency(status, intl.locale);
  const terms = topUpTerms(topUp.paymentMethods ?? [], local, intl);
  return (
    <div className="flex flex-col gap-2.5">
      <div
        className={cn(
          "grid gap-3",
          compact
            ? "grid-cols-[repeat(auto-fit,minmax(7rem,1fr))] gap-2"
            : "grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]",
        )}
      >
        {topUp.tiers.map((tier) => (
          <TopUpTile
            key={tier.amount}
            tier={tier}
            creditsPerUsd={status.creditsPerUsd}
            local={local}
            compact={compact}
            disabled={!topUp.available || !tier.available || account.pending !== null}
            onSelect={() => account.act("openTopUp", tier.amount)}
          />
        ))}
      </div>
      {!topUp.available ? (
        <p className="m-0 text-xs text-token-text-secondary">
          <FormattedMessage
            id="account.nodexTopUp.topUpIsPaused"
            defaultMessage="Top up is paused."
          />
        </p>
      ) : (
        <>
          {terms ? <p className="m-0 text-xs text-token-description-foreground">{terms}</p> : null}
          <div className="empty:hidden">
            <NodexCheckoutNotice snapshot={snapshot} />
          </div>
        </>
      )}
    </div>
  );
}
