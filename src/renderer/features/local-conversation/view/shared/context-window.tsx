import { NodexHoverCard } from "@/components/ui/hover-card";
import { NODEX_BUTTON_COLOR_CLASS } from "@/components/ui/button";
import { isContextNearlyFull, type ContextWindowIndicatorState } from "@/lib/context-window";
import { useIntl, type IntlShape } from "@/lib/i18n";
import { cn } from "../../../../lib/utils";
import {
  usePrefetchConversationUsage,
  type ConversationUsageScope,
} from "../../use-conversation-usage";
import { ConversationUsageCard } from "./usage-card";

const CONTEXT_RING_RADIUS = 5;
/** Shorter than other cards': the ring is small, out of the way and only ever asked about. */
const OPEN_DELAY = { open: 200, close: 100 };

function contextWindowAriaLabel(intl: IntlShape, state: ContextWindowIndicatorState): string {
  if (state.status === "ready") {
    return intl.formatMessage(
      {
        id: "conversation.contextWindow.ariaLabel",
        defaultMessage: "Chat usage, context {usedPercent} full, {used} of {capacity} tokens",
      },
      {
        usedPercent: intl.formatNumber(state.percentFull / 100, { style: "percent" }),
        used: intl.formatNumber(state.usedTokens),
        capacity: intl.formatNumber(state.windowTokens),
      },
    );
  }
  return state.status === "usageOnly"
    ? intl.formatMessage(
        {
          id: "conversation.contextWindow.unknownCapacityAriaLabel",
          defaultMessage: "Chat usage, {used} tokens in context",
        },
        { used: intl.formatNumber(state.usedTokens) },
      )
    : intl.formatMessage({
        id: "conversation.contextWindow.usageUnavailableAriaLabel",
        defaultMessage: "Chat usage",
      });
}

function ContextRing({ state }: { readonly state: ContextWindowIndicatorState }) {
  const dashOffset = state.status === "ready" ? Math.max(0, 100 - state.percentFull) : 100;
  return (
    <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" className="shrink-0">
      <circle
        cx="6"
        cy="6"
        r={CONTEXT_RING_RADIUS}
        stroke="currentColor"
        strokeWidth="2"
        fill="none"
        opacity="0.16"
      />
      <circle
        cx="6"
        cy="6"
        r={CONTEXT_RING_RADIUS}
        stroke="currentColor"
        strokeWidth="2"
        opacity={state.status === "ready" ? 1 : 0}
        strokeLinecap="round"
        fill="none"
        pathLength="100"
        strokeDasharray="100"
        strokeDashoffset={dashOffset}
        transform="rotate(-90 6 6)"
        style={{
          transition: "stroke-dashoffset 120ms ease-out, opacity 120ms ease-out",
        }}
      />
    </svg>
  );
}

/** How full the chat's context is at a glance, and the chat's usage card on hover or click. */
export function ContextWindowIndicator({
  state,
  scope,
  compactsAutomatically,
  onCompact,
  open,
  onOpenChange,
}: {
  readonly state: ContextWindowIndicatorState;
  /** Null before the chat starts. */
  readonly scope: ConversationUsageScope | null;
  readonly compactsAutomatically: boolean;
  /** Absent while the chat cannot compact. */
  readonly onCompact?: () => void;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const intl = useIntl();
  const prefetch = usePrefetchConversationUsage(scope);
  return (
    <NodexHoverCard
      ariaLabel={intl.formatMessage({
        id: "conversation.contextWindow.cardLabel",
        defaultMessage: "Chat usage",
      })}
      hoverCardContent={
        <ConversationUsageCard
          context={state}
          compactsAutomatically={compactsAutomatically}
          scope={scope}
          {...(onCompact
            ? {
                onCompact: () => {
                  onOpenChange(false);
                  onCompact();
                },
              }
            : {})}
        />
      }
      open={open}
      onOpenChange={onOpenChange}
      delay={OPEN_DELAY}
      placement="top"
      sideOffset={6}
    >
      <button
        type="button"
        aria-label={contextWindowAriaLabel(intl, state)}
        data-context-window=""
        className={cn(
          "inline-flex h-6 min-w-6 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-xs tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-token-focus-border",
          NODEX_BUTTON_COLOR_CLASS.ghostSecondary,
        )}
        onClick={() => onOpenChange(true)}
        onPointerEnter={prefetch}
      >
        <ContextRing state={state} />
        {isContextNearlyFull(state) && state.status === "ready" ? (
          <span>{intl.formatNumber(state.percentFull / 100, { style: "percent" })}</span>
        ) : null}
      </button>
    </NodexHoverCard>
  );
}
