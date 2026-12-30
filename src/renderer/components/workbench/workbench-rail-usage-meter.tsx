import { FormattedMessage, useIntl, type IntlShape } from "@/lib/i18n";
import { useState, type ReactNode } from "react";
import { AgentInstanceIcon } from "@/components/shared/icons/provider-icons";
import { subscriptionMeter } from "../../../shared/subscription-usage";
import { NODEX_BUTTON_COLOR_CLASS } from "@/components/ui/button";
import { NodexHoverCard } from "@/components/ui/hover-card";
import { NodexTooltip } from "@/components/ui/tooltip";
import {
  describeUsageMeter,
  describeUsageMeterLabel,
  describeUsageRing,
  drawUsageRing,
  drawUsageRingArcMark,
  isUsageWindowAwaited,
  usageEvenPacePercent,
  usageRingArc,
  USAGE_RING_VIEW_BOX,
  describeUsageProvenance,
  formatRateLimitResetLabel,
  formatUsageCountdown,
  formatUsageBalance,
  formatUsageCredits,
  formatUsageMoment,
  formatUsagePlan,
  type UsageBalanceView,
  type UsageCredits,
  type UsageMeterView,
  type UsageProvider,
  type UsageReading,
  type UsageRingGauge,
  type UsageRingStroke,
  type UsageSeverity,
  type UsageWindowView,
} from "@/lib/usage-meter";
import { useClockAt } from "@/lib/use-clock-at";
import { cn } from "@/lib/utils";

const SEVERITY_TONE: Readonly<Record<UsageSeverity, string>> = {
  normal: "currentColor",
  low: "var(--yellow-text)",
  critical: "var(--red-text)",
  exhausted: "var(--red-text)",
};

const SEVERITY_RING_TONE: Readonly<Record<UsageSeverity, UsageRingStroke["tone"]>> = {
  normal: "ink",
  low: "low",
  critical: "critical",
  exhausted: "critical",
};

/** A bar's track is its own color made faint, as the ring's is. */
const LEVEL_BAR_TRACK: Readonly<Record<UsageSeverity, string>> = {
  normal: "bg-token-foreground/12",
  low: "bg-(--yellow-text)/24",
  critical: "bg-(--red-text)/24",
  exhausted: "bg-(--red-text)/24",
};

const SEVERITY_TEXT: Readonly<Record<UsageSeverity, string | undefined>> = {
  normal: undefined,
  low: "text-(--yellow-text)",
  critical: "text-(--red-text)",
  exhausted: "text-(--red-text)",
};

const RING_TONE: Readonly<Record<UsageRingStroke["tone"], string>> = {
  ink: "var(--sidebar-foreground)",
  low: "var(--yellow-text)",
  critical: "var(--red-text)",
};

/** Paints a ring's strokes, or the small mark that names one of its arcs. */
function RingStrokes({
  strokes,
  className,
}: {
  readonly strokes: readonly UsageRingStroke[];
  readonly className: string;
}) {
  return (
    <svg
      viewBox={USAGE_RING_VIEW_BOX}
      className={cn("overflow-visible", className)}
      fill="none"
      aria-hidden="true"
    >
      {strokes.map((stroke) => (
        <path
          key={`${stroke.part}:${stroke.arc}`}
          data-usage-ring-part={stroke.part}
          data-usage-ring-arc={stroke.arc ?? undefined}
          data-usage-ring-tone={stroke.tone}
          d={stroke.path}
          strokeWidth={stroke.width}
          strokeLinecap="round"
          stroke={RING_TONE[stroke.tone]}
          strokeOpacity={stroke.opacity}
          strokeDasharray={stroke.dash?.join(" ")}
          className="transition-[stroke-dasharray,stroke,stroke-opacity] duration-500 ease-out motion-reduce:transition-none"
        />
      ))}
    </svg>
  );
}

/** The reading came from this computer's Agent, never from the account's other devices. */
function usageHostLabel(intl: IntlShape): string {
  const isMac =
    typeof navigator !== "undefined" && navigator.platform.toUpperCase().includes("MAC");
  return isMac
    ? intl.formatMessage({
        id: "workbench.workbenchRailUsageMeter.thisMac",
        defaultMessage: "this Mac",
      })
    : intl.formatMessage({
        id: "workbench.workbenchRailUsageMeter.thisComputer",
        defaultMessage: "this computer",
      });
}

/** The account's mark: its one Agent instance's when it has one, else its runtime's. */
function UsageProviderMark({
  provider,
  instanceId,
  className,
}: {
  readonly provider: UsageProvider;
  readonly instanceId?: string;
  readonly className?: string;
}) {
  const driver = subscriptionMeter(provider)?.driver ?? provider;
  return <AgentInstanceIcon binding={{ driver, instanceId }} className={className} />;
}

/**
 * The rail's usage glyph: the provider's mark inside its ring, which `@nodex/mobile-protocol` draws.
 * The short arc over the top is the short window and the long one below it the long window, as the
 * card lists them; each empties from its right end. An account with one limit has the whole ring,
 * which its level fills clockwise from the top. Only a low arc takes color; a healthy meter stays as
 * quiet as the rail around it.
 */
export function UsageRingGlyph({
  provider,
  instanceId,
  mark,
  gauge,
  faded = false,
  alert = false,
  pulse = false,
}: {
  readonly provider: UsageProvider;
  /** The one Agent instance the account belongs to, whose mark the ring shows. */
  readonly instanceId?: string;
  /** Replaces the provider mark, as for Nodex's own credit ring. */
  readonly mark?: ReactNode;
  readonly gauge: UsageRingGauge;
  readonly faded?: boolean;
  readonly alert?: boolean;
  readonly pulse?: boolean;
}) {
  const unread = gauge.kind === "progress" || (gauge.kind === "whole" && gauge.level === "unknown");
  return (
    <span
      data-usage-ring={gauge.kind}
      className={cn(
        "relative inline-flex size-6 shrink-0 items-center justify-center",
        pulse && "animate-pulse motion-reduce:animate-none",
      )}
    >
      <RingStrokes strokes={drawUsageRing(gauge, faded)} className="absolute inset-0 size-full" />
      <span className={cn("inline-flex [&>svg]:size-3", (unread || faded) && "opacity-60")}>
        {mark ?? (
          <UsageProviderMark provider={provider} instanceId={instanceId} className="fill-current" />
        )}
      </span>
      {alert ? (
        <span
          aria-hidden="true"
          className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-(--yellow-text)"
        />
      ) : null}
    </span>
  );
}

function UsageRing({ view }: { readonly view: UsageMeterView }) {
  return (
    <UsageRingGlyph
      provider={view.reading.provider}
      instanceId={view.reading.instanceId}
      {...describeUsageRing(view)}
    />
  );
}

/** A card row's heading: what it measures, a note beside it, and the level at its end. */
function UsageRowHeading({
  icon,
  label,
  meta,
  children,
}: {
  readonly icon?: ReactNode;
  readonly label: string;
  readonly meta: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex items-baseline gap-1.5 text-xs text-token-description-foreground">
      {icon}
      <span className="shrink-0 text-sm font-medium text-token-foreground">{label}</span>
      {meta ? <span className="min-w-0 truncate">{meta}</span> : null}
      <span className="ml-auto shrink-0 tabular-nums">{children}</span>
    </div>
  );
}

/** Opens the bar around the even-pace mark, so the mark reads on any level and any surface. */
const evenPaceGap = (percent: number) =>
  `linear-gradient(to right, black calc(${percent}% - 2.5px), transparent 0 calc(${percent}% + 2.5px), black 0)`;

/**
 * A level as a thin bar: full when nothing is spent, colored only once it runs low. A window's bar
 * also marks where even use would have left it: a level short of the mark is being spent too fast.
 */
function UsageLevelBar({
  label,
  valueText,
  remainingPercent,
  severity,
  faded,
  evenPacePercent = null,
}: {
  readonly label: string;
  readonly valueText: string;
  readonly remainingPercent: number;
  readonly severity: UsageSeverity;
  readonly faded: boolean;
  /** What even use would have left by now; null where there is no pace to keep. */
  readonly evenPacePercent?: number | null;
}) {
  const intl = useIntl();
  const marked = evenPacePercent !== null;
  const bar = (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={remainingPercent}
      aria-valuetext={
        marked
          ? intl.formatMessage(
              {
                id: "workbench.workbenchRailUsageMeter.levelWithEvenPace",
                defaultMessage: "{level}, {percent}% at an even pace",
              },
              { level: valueText, percent: evenPacePercent },
            )
          : valueText
      }
      // The bar is thin, so the pointer finds it from a little above and below.
      className="relative before:absolute before:-inset-y-1.5 before:inset-x-0"
    >
      <div
        className={cn("h-1 overflow-hidden rounded-full", LEVEL_BAR_TRACK[severity])}
        style={marked ? { maskImage: evenPaceGap(evenPacePercent) } : undefined}
      >
        {remainingPercent > 0 ? (
          <div
            className="h-full rounded-full transition-[width] duration-500 ease-out motion-reduce:transition-none"
            style={{
              width: `${remainingPercent}%`,
              backgroundColor:
                severity === "normal" ? "var(--color-token-foreground)" : SEVERITY_TONE[severity],
              opacity: (severity === "normal" ? 0.7 : 1) * (faded ? 0.45 : 1),
            }}
          />
        ) : null}
      </div>
      {marked ? (
        <span
          aria-hidden="true"
          data-usage-even-pace={evenPacePercent}
          className={cn(
            "absolute -inset-y-[3px] w-0.5 -translate-x-1/2 rounded-full bg-token-foreground",
            faded && "opacity-45",
          )}
          style={{ left: `clamp(1px, ${evenPacePercent}%, calc(100% - 1px))` }}
        />
      ) : null}
    </div>
  );
  return marked ? (
    // Beside the card, where it covers none of the levels it is about.
    <NodexTooltip
      side="right"
      sideOffset={20}
      tooltipContent={intl.formatMessage(
        {
          id: "workbench.workbenchRailUsageMeter.evenPace",
          defaultMessage: "At an even pace, {percent}% would be left now",
        },
        { percent: evenPacePercent },
      )}
    >
      {bar}
    </NodexTooltip>
  ) : (
    bar
  );
}

function UsageWindowRow({
  window,
  view,
  faded,
  now,
}: {
  readonly window: UsageWindowView;
  readonly view: UsageMeterView;
  readonly faded: boolean;
  readonly now: number;
}) {
  const intl = useIntl();
  const exhausted = window.state === "measured" && window.severity === "exhausted";
  const meta =
    window.state === "elapsed"
      ? window.resetsAt === null
        ? null
        : intl.formatMessage(
            { id: "workbench.workbenchRailUsageMeter.resetPast", defaultMessage: "Reset {when}" },
            { when: formatUsageMoment(window.resetsAt, now, intl.locale) },
          )
      : window.resetsAt === null
        ? null
        : isUsageWindowAwaited(view, window)
          ? intl.formatMessage(
              {
                id: "workbench.workbenchRailUsageMeter.resetFuture",
                defaultMessage: "Resets {when}",
              },
              { when: formatUsageCountdown(window.resetsAt, now) },
            )
          : intl.formatMessage(
              {
                id: "workbench.workbenchRailUsageMeter.resetFuture",
                defaultMessage: "Resets {when}",
              },
              { when: formatRateLimitResetLabel(window.resetsAt, now, intl.locale) },
            );
  return (
    <div
      data-usage-window={window.id}
      data-usage-window-state={window.state}
      className="flex flex-col gap-1.5"
    >
      <UsageRowHeading
        icon={
          view.arcs ? (
            <RingStrokes
              strokes={drawUsageRingArcMark(
                usageRingArc(view, window),
                window.state === "elapsed" ? "ink" : SEVERITY_RING_TONE[window.severity],
              )}
              className="size-3 shrink-0 self-center"
            />
          ) : null
        }
        label={window.label}
        meta={meta}
      >
        {window.state === "elapsed" ? (
          intl.formatMessage({
            id: "workbench.workbenchRailUsageMeter.unread",
            defaultMessage: "Not read yet",
          })
        ) : exhausted ? (
          <span className="font-medium text-(--red-text)">
            {intl.formatMessage({
              id: "workbench.workbenchRailUsageMeter.limitReached",
              defaultMessage: "Limit reached",
            })}
          </span>
        ) : (
          <FormattedMessage
            id="workbench.workbenchRailUsageMeter.remainingPercent"
            defaultMessage="<amount>{percent}%</amount> left"
            values={{
              percent: window.remainingPercent,
              amount: (chunks) => (
                <span
                  className={cn(
                    "text-sm font-medium text-token-foreground",
                    SEVERITY_TEXT[window.severity],
                  )}
                >
                  {chunks}
                </span>
              ),
            }}
          />
        )}
      </UsageRowHeading>
      {window.state === "elapsed" ? (
        <div aria-hidden="true" className="h-1 rounded-full bg-token-foreground/5" />
      ) : (
        <UsageLevelBar
          label={intl.formatMessage(
            {
              id: "workbench.workbenchRailUsageMeter.windowUsageRemaining",
              defaultMessage: "{window} usage remaining",
            },
            { window: window.label },
          )}
          valueText={
            exhausted
              ? intl.formatMessage({
                  id: "workbench.workbenchRailUsageMeter.limitReached",
                  defaultMessage: "Limit reached",
                })
              : intl.formatMessage(
                  {
                    id: "workbench.workbenchRailUsageMeter.percentLeft",
                    defaultMessage: "{percent}% left",
                  },
                  { percent: window.remainingPercent },
                )
          }
          remainingPercent={window.remainingPercent}
          severity={window.severity}
          faded={faded}
          evenPacePercent={usageEvenPacePercent(window, now)}
        />
      )}
    </div>
  );
}

/** The balance has no bar: unlike a window, it has no full mark to measure against. */
function UsageCreditsRow({
  credits,
  inUse,
}: {
  readonly credits: UsageCredits;
  readonly inUse: boolean;
}) {
  const intl = useIntl();
  const balance = formatUsageCredits(credits);
  const renderBalance = (value: ReactNode) => (
    <span className="text-sm font-medium text-token-foreground">{value}</span>
  );
  return (
    <UsageRowHeading
      label={intl.formatMessage({
        id: "workbench.workbenchRailUsageMeter.credits",
        defaultMessage: "Credits",
      })}
      meta={
        inUse ? (
          <span className={SEVERITY_TEXT.low}>
            {intl.formatMessage({
              id: "workbench.workbenchRailUsageMeter.inUse",
              defaultMessage: "In use",
            })}
          </span>
        ) : null
      }
    >
      {credits === "unlimited" ? (
        renderBalance(balance)
      ) : (
        <FormattedMessage
          id="workbench.workbenchRailUsageMeter.remainingCredits"
          defaultMessage="<amount>{balance}</amount> left"
          values={{ balance, amount: renderBalance }}
        />
      )}
    </UsageRowHeading>
  );
}

/**
 * A prepaid money balance. Its bar measures what is left of the last top-up, since a balance has
 * no full mark of its own; until a top-up is known it shows the amount alone.
 */
function UsageBalanceRow({
  balance,
  faded,
}: {
  readonly balance: UsageBalanceView;
  readonly faded: boolean;
}) {
  const intl = useIntl();
  const amount = formatUsageBalance(balance, intl.locale);
  const usedUp = balance.severity === "exhausted";
  const sinceTopUp = intl.formatMessage({
    id: "workbench.workbenchRailUsageMeter.sinceLastTopUp",
    defaultMessage: "Since last top-up",
  });
  return (
    <div data-usage-balance={balance.currency ?? "credits"} className="flex flex-col gap-1.5">
      <UsageRowHeading
        label={intl.formatMessage({
          id: "workbench.workbenchRailUsageMeter.balance",
          defaultMessage: "Balance",
        })}
        meta={
          balance.currency !== null && balance.remainingPercent !== null && !usedUp
            ? sinceTopUp
            : null
        }
      >
        {usedUp && balance.currency !== null ? (
          <span className="font-medium text-(--red-text)">
            {intl.formatMessage({
              id: "workbench.workbenchRailUsageMeter.balanceUsedUp",
              defaultMessage: "Used up",
            })}
          </span>
        ) : (
          <FormattedMessage
            id="workbench.workbenchRailUsageMeter.remainingBalance"
            defaultMessage="<amount>{balance}</amount> left"
            values={{
              balance: amount,
              amount: (chunks) => (
                <span
                  className={cn(
                    "text-sm font-medium text-token-foreground",
                    SEVERITY_TEXT[balance.severity],
                  )}
                >
                  {chunks}
                </span>
              ),
            }}
          />
        )}
      </UsageRowHeading>
      {balance.remainingPercent !== null || usedUp ? (
        <UsageLevelBar
          label={
            balance.currency === null
              ? amount
              : intl.formatMessage({
                  id: "workbench.workbenchRailUsageMeter.balanceRemaining",
                  defaultMessage: "Balance remaining since last top-up",
                })
          }
          valueText={intl.formatMessage(
            {
              id: "workbench.workbenchRailUsageMeter.balanceLeft",
              defaultMessage: "{balance} left",
            },
            { balance: amount },
          )}
          remainingPercent={usedUp ? 0 : (balance.remainingPercent ?? 100)}
          severity={balance.severity}
          faded={faded}
        />
      ) : null}
    </div>
  );
}

/** Says why there is nothing to draw, unless the provenance footer already says it. */
function emptyUsageMessage(view: UsageMeterView, intl: IntlShape): string | null {
  if (view.status === "unmetered")
    return intl.formatMessage({
      id: "workbench.workbenchRailUsageMeter.unmetered",
      defaultMessage: "Billed by usage; no subscription limits apply.",
    });
  const silent = view.status === "unread" && view.windows.length === 0 && !view.reading.readFailed;
  return silent
    ? intl.formatMessage(
        {
          id: "workbench.workbenchRailUsageMeter.noLimits",
          defaultMessage: "{provider} hasn't reported usage limits yet.",
        },
        { provider: view.reading.title },
      )
    : null;
}

/**
 * One account's usage card: who the limits belong to, every window with its level and reset, and
 * where and when the reading was taken.
 */
export function UsageMeterCard({
  view,
  now,
  hostLabel,
  action,
  children,
}: {
  readonly view: UsageMeterView;
  readonly now: number;
  readonly hostLabel?: string;
  /** A trailing header action, such as signing out of the account. */
  readonly action?: ReactNode;
  /** Provider-specific rows after the windows and credits, such as quota resets. */
  readonly children?: ReactNode;
}) {
  const intl = useIntl();
  const { reading } = view;
  const plan = formatUsagePlan(reading);
  const provenance =
    view.status === "unmetered"
      ? null
      : describeUsageProvenance(view, hostLabel ?? usageHostLabel(intl), now);
  const empty = emptyUsageMessage(view, intl);
  return (
    <div data-usage-card={reading.provider} className="flex w-80 flex-col">
      <div className="flex items-center gap-2.5 py-2.5 pr-2 pl-3">
        <UsageProviderMark
          provider={reading.provider}
          instanceId={reading.instanceId}
          className="size-4"
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-1.5">
            <span className="shrink-0 text-sm font-medium text-token-foreground">
              {reading.title}
            </span>
            {plan ? (
              <span className="min-w-0 truncate text-xs text-token-description-foreground">
                {plan}
              </span>
            ) : null}
          </div>
          {reading.account ? (
            <div className="truncate text-xs text-token-description-foreground">
              {reading.account}
            </div>
          ) : null}
        </div>
        {action}
      </div>
      {view.windows.length > 0 || reading.credits !== null || view.balance || empty || children ? (
        <section
          aria-label={intl.formatMessage({
            id: "workbench.workbenchRailUsageMeter.usageRemaining",
            defaultMessage: "Usage remaining",
          })}
          className="flex flex-col gap-3 border-t border-token-border p-3"
        >
          {view.windows.map((window) => (
            <UsageWindowRow
              key={window.id}
              window={window}
              view={view}
              faded={view.stale}
              now={now}
            />
          ))}
          {reading.credits !== null ? (
            <UsageCreditsRow credits={reading.credits} inUse={view.creditsInUse} />
          ) : null}
          {view.balance ? <UsageBalanceRow balance={view.balance} faded={view.stale} /> : null}
          {empty ? <p className="m-0 text-xs text-token-text-secondary">{empty}</p> : null}
          {children}
        </section>
      ) : null}
      {provenance ? (
        <footer
          data-usage-provenance=""
          className="flex flex-col gap-0.5 border-t border-token-border px-3 py-2 text-xs text-token-description-foreground"
        >
          <span className={cn(reading.readFailed && "text-(--yellow-text)")}>
            {provenance.status}
          </span>
          {provenance.detail ? <span>{provenance.detail}</span> : null}
        </footer>
      ) : null}
    </div>
  );
}

/**
 * A rail usage meter for one account: the ring, and on hover or focus the account's usage card.
 * Opening the card reads nothing new unless the caller asks to (`onOpenChange`).
 */
export function RailUsageMeter({
  reading,
  action,
  children,
  onOpenChange,
  className,
}: {
  readonly reading: UsageReading;
  readonly action?: ReactNode;
  readonly children?: ReactNode;
  readonly onOpenChange?: (open: boolean) => void;
  readonly className?: string;
}) {
  const intl = useIntl();
  const [now, setNow] = useState(Date.now);
  const view = describeUsageMeter(reading, now);
  // The view changes on its own only when a window resets or the reading ages out.
  useClockAt(view.nextChangeAt, setNow);
  return (
    <NodexHoverCard
      ariaLabel={intl.formatMessage(
        {
          id: "workbench.workbenchRailUsageMeter.usageDetails",
          defaultMessage: "{provider} usage details",
        },
        { provider: reading.title },
      )}
      hoverCardContent={
        <UsageMeterCard view={view} now={now} action={action}>
          {children}
        </UsageMeterCard>
      }
      placement="right-end"
      onOpenChange={(open) => {
        if (open) setNow(Date.now());
        onOpenChange?.(open);
      }}
    >
      <button
        type="button"
        aria-label={describeUsageMeterLabel(view, now)}
        data-usage-meter={reading.provider}
        data-usage-status={view.status}
        data-usage-stale={view.stale ? "" : undefined}
        className={cn(
          "inline-flex size-9 items-center justify-center rounded-lg outline-none",
          NODEX_BUTTON_COLOR_CLASS.ghostSecondary,
          "focus-visible:bg-(--sidebar-accent) focus-visible:ring-2 focus-visible:ring-(--sidebar-ring)/35",
          className,
        )}
      >
        <UsageRing view={view} />
      </button>
    </NodexHoverCard>
  );
}
