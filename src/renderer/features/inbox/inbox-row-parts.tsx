import { useIntl } from "@/lib/i18n";
import type { ReactNode } from "react";
import { motion } from "motion/react";
import { ActivitySpinnerIcon, DispatchIcon, StopIcon } from "@/components/shared/icons";
import { NodexButton } from "@/components/ui/button";
import { NodexTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { InboxIconAction, type InboxIcon } from "./inbox-icon-action";
import { INBOX_EASE_OUT } from "./inbox-stream-item";

/*
 * The parts every Inbox row is built from: what Nodex says beneath what the row says, and the row
 * of ways to act ending in the one decision it recommends. Messages and Turns share them, so a
 * suggestion reads and acts the same wherever it appears.
 */

/** New strip content settles in place rather than popping. */
export function Settle({ id, children }: { readonly id: string; readonly children: ReactNode }) {
  return (
    <motion.div
      key={id}
      initial={{ opacity: 0, y: -3 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: INBOX_EASE_OUT }}
      className="flex flex-col gap-2"
    >
      {children}
    </motion.div>
  );
}

/**
 * The action row beneath the card. A decision too wide for what is left beside the icons moves
 * under them, still at the trailing edge, before it shortens its target.
 */
export function Row({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex min-h-6 flex-wrap items-center justify-end gap-x-2 gap-y-1">
      {children}
    </div>
  );
}

/**
 * Deciding by hand, which beside a suggestion means changing it first. A row reads from what is
 * always possible to what it recommends, so this stands right after the menu while there is a
 * suggestion to confirm, and at the end, beside the spinner, while there is none yet.
 */
export function HandleManuallyAction({ onClick }: { readonly onClick: () => void }) {
  const intl = useIntl();
  return (
    <InboxIconAction
      label={intl.formatMessage({
        id: "inbox.inboxTriage.handleManually",
        defaultMessage: "Handle manually",
      })}
      icon={DispatchIcon}
      onClick={onClick}
    />
  );
}

export function Notice({
  tone,
  children,
}: {
  readonly tone: "error" | "quiet";
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-start gap-2 text-[13px] leading-5 text-token-description-foreground">
      <span
        aria-hidden="true"
        className={cn(
          "mt-[7px] size-1.5 shrink-0 rounded-full",
          tone === "error" ? "bg-token-error-foreground" : "bg-token-description-foreground/50",
        )}
      />
      <span className="line-clamp-2 min-w-0">{children}</span>
    </div>
  );
}

/** A spinner that becomes a stop square while the button holding it is hovered or focused. */
function AdviceGlyph({ className }: { readonly className?: string }) {
  return (
    <>
      <ActivitySpinnerIcon
        className={className}
        containerClassName="[button:focus-visible_&]:hidden [button:hover_&]:hidden"
      />
      <StopIcon
        className={cn("hidden [button:focus-visible_&]:block [button:hover_&]:block", className)}
      />
    </>
  );
}

/**
 * Advice on its way, held in the place an icon or the decision takes once it arrives. It can take
 * minutes and spends usage, so it is also how the user stops it.
 */
export function AdviceSpinner({
  solid = false,
  onStop,
}: {
  /** Holds the place of the row's primary button, in its colors. */
  readonly solid?: boolean;
  readonly onStop: () => void;
}) {
  const intl = useIntl();
  const Action = solid ? SolidIconAction : InboxIconAction;
  return (
    <span
      role="status"
      aria-label={intl.formatMessage({
        id: "inbox.inboxTriage.findingWhereThisGoes",
        defaultMessage: "Finding where this goes",
      })}
      className="flex"
    >
      <Action
        label={intl.formatMessage({
          id: "inbox.inboxTriage.stopSuggesting",
          defaultMessage: "Stop suggesting",
        })}
        icon={AdviceGlyph}
        onClick={onStop}
      />
    </span>
  );
}

/**
 * A labeled action always has an edge: solid when it is the step the row recommends, outlined
 * when it is the alternative beside one.
 */
export type DecisionVariant = "primary" | "outline";

/**
 * The recommended step when its glyph says it all, such as asking again: solid like a decision,
 * ending the row, named by its tooltip.
 */
export function SolidIconAction({
  label,
  icon: Icon,
  onClick,
}: {
  readonly label: string;
  readonly icon: InboxIcon;
  readonly onClick: () => void;
}) {
  return (
    <NodexTooltip tooltipContent={label} side="top">
      <NodexButton size="icon-xs" variant="primary" aria-label={label} onClick={onClick}>
        <Icon className="icon-xs" />
      </NodexButton>
    </NodexTooltip>
  );
}

/** The decision the row asks for, always at the trailing edge where it is easy to find. */
export function Decision({
  label,
  target,
  why = null,
  disabledReason,
  icon: Icon,
  variant = "primary",
  arriving = false,
  menu = null,
  onClick,
}: {
  readonly label: string;
  /** Canonical destination; the user can check it before deciding. */
  readonly target: string | null;
  /** What the suggestion does and why, a hover away. */
  readonly why?: ReactNode;
  readonly disabledReason?: string;
  readonly icon: InboxIcon;
  readonly variant?: DecisionVariant;
  /** It has just taken the place of something else, so a click now was meant for that. */
  readonly arriving?: boolean;
  /** The other half of a split decision, which changes how it runs rather than running it. */
  readonly menu?: ReactNode;
  readonly onClick: () => void;
}) {
  const button = (
    <NodexButton
      size="xs"
      variant={variant}
      // A narrow row shortens its target rather than overflowing; the tooltip keeps it whole.
      // An outlined split shares one border between its halves.
      className={cn(
        "min-w-0 shrink gap-1.5",
        menu && "rounded-e-none",
        menu && variant === "outline" && "border-e-0",
      )}
      onClick={arriving ? undefined : onClick}
      aria-disabled={arriving || undefined}
      disabled={Boolean(disabledReason)}
    >
      <Icon className="icon-xs shrink-0" />
      <span className="truncate">{target ?? label}</span>
    </NodexButton>
  );
  const decision = disabledReason ? (
    <NodexTooltip tooltipContent={disabledReason} side="top">
      <span className="flex min-w-0">{button}</span>
    </NodexTooltip>
  ) : target ? (
    <NodexTooltip
      tooltipContent={
        <div className="flex max-w-80 flex-col gap-1">
          <span>{target}</span>
          {why}
        </div>
      }
      side="top"
    >
      {button}
    </NodexTooltip>
  ) : (
    button
  );
  return menu ? (
    <div className={cn("flex min-w-0 items-center", variant !== "outline" && "gap-px")}>
      {decision}
      {menu}
    </div>
  ) : (
    decision
  );
}
