import type { ReactElement, ReactNode } from "react";

import { metricNumber, wholeDollars, wholeNumber } from "@nodex/insights-cards";
import { NodexButton } from "@/components/ui/button";
import { NodexHoverCard } from "@/components/ui/hover-card";
import { NodexTooltip } from "@/components/ui/tooltip";
import type { ContextWindowIndicatorState } from "@/lib/context-window";
import { isContextNearlyFull } from "@/lib/context-window";
import { defineMessages, useIntl, type IntlShape, type MessageDescriptor } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  processedUsageTokens,
  type AgentUsage,
  type AgentUsageTime,
  type AgentUsageTotals,
} from "../../../../../shared/agent-usage";
import type { OutputSpeed } from "../../../../../shared/usage-history";
import { formatWorkedForTimeLabel } from "../../thread-worked-for-time";
import {
  cacheHitRate,
  contextParts,
  readableTime,
  type ContextPart,
  type TimePart,
  type UsagePart,
} from "../../usage-card-model";
import {
  useConversationUsage,
  usePrefetchConversationUsage,
  useRecordsConversationUsage,
  type ConversationUsageScope,
} from "../../use-conversation-usage";

/** One hue for one thing in both bars. Validated in this order on both light and dark cards. */
const COLORS = {
  conversation: "light-dark(#257de0, #338ced)",
  model: "light-dark(#257de0, #338ced)",
  tools: "light-dark(#00b894, #00a888)",
  subagents: "light-dark(#6a4ce2, #9887ef)",
  instructions: "light-dark(#6a4ce2, #9887ef)",
  waiting: "light-dark(#f47230, #e76624)",
  skills: "light-dark(#f2a600, #d28e05)",
  systemPrompt: "color-mix(in srgb, var(--color-text) 38%, transparent)",
  other: "color-mix(in srgb, var(--color-text) 38%, transparent)",
  unmeasured: "color-mix(in srgb, var(--color-text) 20%, transparent)",
} as const satisfies Record<ContextPart | TimePart, string>;

const TIME_LABELS: Readonly<Record<TimePart, MessageDescriptor>> = defineMessages({
  model: { id: "conversation.usageCard.model", defaultMessage: "Model" },
  tools: { id: "conversation.usageCard.tools", defaultMessage: "Tools" },
  subagents: { id: "conversation.usageCard.subagents", defaultMessage: "Subagents" },
  waiting: { id: "conversation.usageCard.waiting", defaultMessage: "Waiting for you" },
  other: { id: "conversation.usageCard.other", defaultMessage: "Other" },
  unmeasured: { id: "conversation.usageCard.unmeasured", defaultMessage: "Model and other" },
});

/** One word each, to sit side by side under the heading that gives them their meaning. */
const CONTEXT_LABELS: Readonly<Record<ContextPart, MessageDescriptor>> = defineMessages({
  systemPrompt: { id: "conversation.usageCard.system", defaultMessage: "System" },
  tools: { id: "conversation.usageCard.tools", defaultMessage: "Tools" },
  instructions: { id: "conversation.usageCard.instructions", defaultMessage: "Instructions" },
  skills: { id: "conversation.usageCard.skills", defaultMessage: "Skills" },
  conversation: { id: "conversation.usageCard.conversation", defaultMessage: "Conversation" },
});

const CONTEXT_EXPLANATIONS: Readonly<Partial<Record<ContextPart, MessageDescriptor>>> =
  defineMessages({
    systemPrompt: { id: "conversation.usageCard.systemPrompt", defaultMessage: "System prompt" },
    tools: { id: "conversation.usageCard.toolDefinitions", defaultMessage: "Tool definitions" },
    instructions: {
      id: "conversation.usageCard.instructionFiles",
      defaultMessage: "Instruction files",
    },
    skills: {
      id: "conversation.usageCard.skillDescriptions",
      defaultMessage: "Skill and subagent descriptions",
    },
  });

/** Cents matter for one Turn, and not for a long chat. */
const listPrice = (costUsd: number, intl: IntlShape) =>
  costUsd >= 100
    ? wholeDollars(costUsd, intl)
    : intl.formatNumber(costUsd, { style: "currency", currency: "USD" });

/** Says more about a number whose place in the card has room for the number alone. */
const Explained = ({
  explanation,
  children,
}: {
  /** A line each. Without any, there is nothing more to say. */
  readonly explanation: readonly (string | null)[] | undefined;
  readonly children: ReactElement;
}) => {
  const lines = explanation?.filter((line) => line !== null) ?? [];
  return (
    <NodexTooltip
      side="top"
      sideOffset={4}
      delayOpen
      tooltipContent={lines.length === 0 ? null : lines.map((line) => <div key={line}>{line}</div>)}
    >
      {children}
    </NodexTooltip>
  );
};

function Section({
  title,
  detail,
  detailExplanation,
  value,
  valueExplanation,
  children,
}: {
  readonly title: string;
  readonly detail?: string | null;
  readonly detailExplanation?: readonly (string | null)[];
  readonly value: ReactNode;
  readonly valueExplanation?: readonly (string | null)[];
  readonly children?: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-[7px] border-token-border px-3 pt-[9px] pb-2.5 not-first:border-t-[0.5px]">
      <div className="flex items-baseline justify-between gap-2.5 text-sm leading-[18px] whitespace-nowrap">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <h3 className="m-0 font-medium text-token-foreground">{title}</h3>
          {detail ? (
            <Explained explanation={detailExplanation}>
              <span className="truncate text-xs text-token-description-foreground">{detail}</span>
            </Explained>
          ) : null}
        </div>
        <Explained explanation={valueExplanation}>
          <span className="text-token-foreground">{value}</span>
        </Explained>
      </div>
      {children}
    </section>
  );
}

/** What the legend under it says in words, so the bar itself stays out of the reading order. */
function PartsBar<Kind extends ContextPart | TimePart>({
  parts,
  capacity = 0,
}: {
  readonly parts: readonly UsagePart<Kind>[];
  /** Leaves room for what is still free. Without it, the parts fill the bar. */
  readonly capacity?: number;
}) {
  const whole = Math.max(
    capacity,
    parts.reduce((sum, { value }) => sum + value, 0),
  );
  return (
    <div
      aria-hidden="true"
      data-usage-bar=""
      className="flex h-1.5 gap-px overflow-hidden rounded-full bg-token-foreground/8"
    >
      {parts.map(({ kind, value }) => (
        <span
          key={kind}
          className="h-full min-w-0.5 shrink-0"
          style={{ backgroundColor: COLORS[kind], width: `${(value / whole) * 100}%` }}
        />
      ))}
    </div>
  );
}

const Legend = ({ children }: { readonly children: ReactNode }) => (
  <dl className="m-0 flex flex-wrap gap-x-3 gap-y-px text-xs leading-[17px] whitespace-nowrap">
    {children}
  </dl>
);

const LegendItem = ({
  color,
  label,
  explanation = null,
  value,
}: {
  readonly color: string;
  readonly label: string;
  readonly explanation?: string | null;
  readonly value: string | null;
}) => (
  <Explained explanation={[explanation]}>
    <div className="flex items-center gap-[5px]">
      <dt className="flex items-center gap-[5px] text-token-text-secondary">
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-[2px]"
          style={{ backgroundColor: color }}
        />
        {label}
      </dt>
      <dd className="m-0 text-token-foreground">{value}</dd>
    </div>
  </Explained>
);

const Stat = ({
  label,
  explanation,
  value,
}: {
  readonly label: string;
  readonly explanation?: readonly string[];
  readonly value: ReactNode;
}) => (
  <Explained explanation={explanation}>
    <div>
      <dt className="text-xs leading-[17px] text-token-text-secondary">{label}</dt>
      <dd className="m-0 text-sm leading-[18px] text-token-foreground">{value}</dd>
    </div>
  </Explained>
);

const Unit = ({ children }: { readonly children: ReactNode }) => (
  <span className="text-xs text-token-description-foreground">{children}</span>
);

function ContextSection({
  state,
  compactsAutomatically,
  onCompact,
}: {
  readonly state: Exclude<ContextWindowIndicatorState, { status: "unavailable" }>;
  readonly compactsAutomatically: boolean;
  readonly onCompact?: () => void;
}) {
  const intl = useIntl();
  const parts = contextParts(state);
  const used = metricNumber(state.usedTokens, intl);
  const nearlyFull = isContextNearlyFull(state);
  return (
    <Section
      title={intl.formatMessage({
        id: "conversation.usageCard.context",
        defaultMessage: "Context",
      })}
      detail={
        state.status === "ready"
          ? intl.formatNumber(state.percentFull / 100, { style: "percent" })
          : null
      }
      value={
        state.status === "ready"
          ? `${used} / ${metricNumber(state.windowTokens, intl)}`
          : intl.formatMessage(
              { id: "conversation.usageCard.tokens", defaultMessage: "{count} tokens" },
              { count: used },
            )
      }
    >
      {state.status === "ready" ? (
        <PartsBar
          parts={parts ?? [{ kind: "conversation", value: state.usedTokens }]}
          capacity={state.windowTokens}
        />
      ) : null}
      {parts ? (
        <Legend>
          {parts.map(({ kind, value }) => {
            const explanation = CONTEXT_EXPLANATIONS[kind];
            return (
              <LegendItem
                key={kind}
                color={COLORS[kind]}
                label={intl.formatMessage(CONTEXT_LABELS[kind])}
                explanation={explanation ? intl.formatMessage(explanation) : null}
                value={metricNumber(value, intl)}
              />
            );
          })}
        </Legend>
      ) : null}
      {nearlyFull && (compactsAutomatically || onCompact) ? (
        <div className="mt-px flex min-h-6 items-center justify-between gap-3 text-xs text-token-description-foreground">
          <span>
            {compactsAutomatically
              ? intl.formatMessage({
                  id: "conversation.usageCard.compactsAutomatically",
                  defaultMessage: "Auto-compacts when full",
                })
              : null}
          </span>
          {onCompact ? (
            <NodexButton variant="secondary" size="xs" onClick={onCompact}>
              {intl.formatMessage({
                id: "conversation.usageCard.compactNow",
                defaultMessage: "Compact now",
              })}
            </NodexButton>
          ) : null}
        </div>
      ) : null}
    </Section>
  );
}

/** A lower bound wherever something is known to be missing, and why. */
function costSummary(
  { costUsd, costComplete, complete }: AgentUsageTotals,
  intl: IntlShape,
): string | null {
  if (costUsd === null) return null;
  const cost =
    !costComplete || !complete
      ? `≥ ${listPrice(costUsd, intl)}`
      : costUsd < 0.01
        ? `< ${listPrice(0.01, intl)}`
        : `≈ ${listPrice(costUsd, intl)}`;
  return intl.formatMessage(
    { id: "conversation.usageCard.listPrice", defaultMessage: "{cost} at API prices" },
    { cost },
  );
}

function TokensSection({ tokens }: { readonly tokens: AgentUsageTotals }) {
  const intl = useIntl();
  const total = metricNumber(processedUsageTokens(tokens), intl);
  const subagents = processedUsageTokens(tokens.subagents);
  const cacheHits = cacheHitRate(tokens);
  const hitRate =
    cacheHits === null
      ? null
      : intl.formatNumber(cacheHits, { style: "percent", maximumFractionDigits: 1 });
  const incomplete = tokens.complete
    ? null
    : intl.formatMessage({
        id: "conversation.usageCard.incomplete",
        defaultMessage: "Some work did not report what it used",
      });
  return (
    <Section
      title={intl.formatMessage({ id: "conversation.usageCard.usage", defaultMessage: "Usage" })}
      detail={costSummary(tokens, intl)}
      detailExplanation={[
        intl.formatMessage({
          id: "conversation.usageCard.listPriceBasis",
          defaultMessage: "Estimated at API list prices, not what you paid",
        }),
        tokens.costComplete
          ? null
          : intl.formatMessage({
              id: "conversation.usageCard.priceIncomplete",
              defaultMessage: "Some models have no known price",
            }),
        incomplete,
      ]}
      value={intl.formatMessage(
        { id: "conversation.usageCard.tokens", defaultMessage: "{count} tokens" },
        { count: tokens.complete ? total : `≥ ${total}` },
      )}
      valueExplanation={[
        subagents > 0
          ? intl.formatMessage(
              {
                id: "conversation.usageCard.subagentUsage",
                defaultMessage: "Subagents used {count} of them",
              },
              { count: metricNumber(subagents, intl) },
            )
          : null,
        incomplete,
      ]}
    >
      <dl className="m-0 flex justify-between gap-2.5 whitespace-nowrap">
        <Stat
          label={intl.formatMessage({
            id: "conversation.usageCard.newInput",
            defaultMessage: "New input",
          })}
          value={metricNumber(tokens.newInput, intl)}
        />
        {hitRate === null ? null : (
          <Stat
            label={intl.formatMessage({
              id: "conversation.usageCard.cachedInput",
              defaultMessage: "From cache",
            })}
            explanation={[
              intl.formatMessage(
                {
                  id: "conversation.usageCard.cacheHitRate",
                  defaultMessage: "{share} of all input, at a lower price",
                },
                { share: hitRate },
              ),
            ]}
            value={
              <>
                {metricNumber(tokens.cachedInput, intl)} <Unit>{hitRate}</Unit>
              </>
            }
          />
        )}
        <Stat
          label={intl.formatMessage({
            id: "conversation.usageCard.output",
            defaultMessage: "Output",
          })}
          value={metricNumber(tokens.output, intl)}
        />
        {tokens.speed ? <SpeedStat speed={tokens.speed} /> : null}
      </dl>
    </Section>
  );
}

function SpeedStat({ speed }: { readonly speed: OutputSpeed }) {
  const intl = useIntl();
  return (
    <Stat
      label={intl.formatMessage({ id: "conversation.usageCard.speed", defaultMessage: "Speed" })}
      explanation={[
        intl.formatMessage({
          id: "conversation.usageCard.speedBasis",
          defaultMessage: "Average output speed once a reply begins",
        }),
        intl.formatMessage(
          {
            id: "conversation.usageCard.firstOutput",
            defaultMessage: "Replies begin after {wait} s on average",
          },
          {
            wait: intl.formatNumber(speed.firstOutputMs / 1000, {
              minimumFractionDigits: 1,
              maximumFractionDigits: 1,
            }),
          },
        ),
      ]}
      value={intl.formatMessage(
        {
          id: "conversation.usageCard.tokensPerSecond",
          defaultMessage: "{count} <unit>tok/s</unit>",
        },
        {
          count: wholeNumber(speed.tokensPerSecond, intl),
          unit: (chunks) => <Unit>{chunks}</Unit>,
        },
      )}
    />
  );
}

function TimeSection({
  time,
  turns,
  requests,
}: {
  readonly time: AgentUsageTime;
  /** How many Turns the time covers, or null for the card of a single one. */
  readonly turns: number | null;
  readonly requests: number | null;
}) {
  const intl = useIntl();
  const { totalMs, parts } = readableTime(time);
  const counts = [
    turns === null
      ? null
      : intl.formatMessage(
          {
            id: "conversation.usageCard.turns",
            defaultMessage: "{count, plural, one {# turn} other {# turns}}",
          },
          { count: turns },
        ),
    requests === null || requests === 0
      ? null
      : intl.formatMessage(
          {
            id: "conversation.usageCard.requests",
            defaultMessage: "{count, plural, one {# request} other {# requests}}",
          },
          { count: requests },
        ),
  ];
  return (
    <Section
      title={intl.formatMessage({ id: "conversation.usageCard.time", defaultMessage: "Time" })}
      detail={counts.filter((count) => count !== null).join(" · ")}
      value={formatWorkedForTimeLabel(totalMs, intl)}
    >
      {parts.length > 0 ? (
        <>
          <PartsBar parts={parts} />
          <Legend>
            {parts.map(({ kind, value }) => (
              <LegendItem
                key={kind}
                color={COLORS[kind]}
                label={intl.formatMessage(TIME_LABELS[kind])}
                value={formatWorkedForTimeLabel(value, intl)}
              />
            ))}
          </Legend>
        </>
      ) : null}
    </Section>
  );
}

const Note = ({ children }: { readonly children: string }) => (
  <p className="m-0 border-token-border px-3 py-2.5 text-xs text-token-description-foreground not-first:border-t-[0.5px]">
    {children}
  </p>
);

const CARD_CLASS_NAME = "flex w-[19rem] flex-col tabular-nums";

/** What a chat's Agents used so far and, next to the ring that opens it, what its context holds. */
export function ConversationUsageCard({
  context,
  compactsAutomatically,
  onCompact,
  scope,
}: {
  readonly context: ContextWindowIndicatorState;
  readonly compactsAutomatically: boolean;
  readonly onCompact?: () => void;
  readonly scope: ConversationUsageScope | null;
}) {
  const { data, isLoading, isError } = useConversationUsage(scope);
  const intl = useIntl();
  const used = data && data.turns > 0 ? data : null;
  return (
    <div data-usage-card="chat" className={CARD_CLASS_NAME}>
      {used ? (
        <TimeSection time={used.time} turns={used.turns} requests={used.tokens?.requests ?? null} />
      ) : null}
      {used?.tokens ? <TokensSection tokens={used.tokens} /> : null}
      <UsageNote usage={used} isLoading={isLoading} isError={isError} />
      {context.status === "unavailable" ? null : (
        <ContextSection
          state={context}
          compactsAutomatically={compactsAutomatically}
          {...(onCompact ? { onCompact } : {})}
        />
      )}
      {used || isLoading || isError || context.status !== "unavailable" ? null : (
        <Note>
          {intl.formatMessage({
            id: "conversation.usageCard.empty",
            defaultMessage: "Nothing used yet",
          })}
        </Note>
      )}
    </div>
  );
}

/** What one Turn took, its time next to the one it explains. The context is the whole chat's. */
function TurnUsageCard({ scope }: { readonly scope: ConversationUsageScope }) {
  const { data, isLoading, isError } = useConversationUsage(scope);
  const intl = useIntl();
  const used = data && data.turns > 0 ? data : null;
  return (
    <div data-usage-card="turn" className={CARD_CLASS_NAME}>
      {used ? (
        <TimeSection time={used.time} turns={null} requests={used.tokens?.requests ?? null} />
      ) : null}
      {used?.tokens ? <TokensSection tokens={used.tokens} /> : null}
      <UsageNote usage={used} isLoading={isLoading} isError={isError} />
      {used || isLoading || isError ? null : (
        <Note>
          {intl.formatMessage({
            id: "conversation.usageCard.noTurnUsage",
            defaultMessage: "No usage was recorded for this turn",
          })}
        </Note>
      )}
    </div>
  );
}

function UsageNote({
  usage,
  isLoading,
  isError,
}: {
  readonly usage: AgentUsage | null;
  readonly isLoading: boolean;
  readonly isError: boolean;
}) {
  const intl = useIntl();
  if (isLoading)
    return (
      <Note>
        {intl.formatMessage({
          id: "conversation.usageCard.loading",
          defaultMessage: "Counting…",
        })}
      </Note>
    );
  if (isError && usage === null)
    return (
      <Note>
        {intl.formatMessage({
          id: "conversation.usageCard.failed",
          defaultMessage: "Could not read usage",
        })}
      </Note>
    );
  return null;
}

/** Explains a Turn's working time where it is shown. Without recorded usage it adds nothing. */
export function TurnUsageHoverCard({
  threadId,
  turnId,
  className,
  children,
}: {
  readonly threadId: string | null | undefined;
  readonly turnId: string | null | undefined;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const recorded = useRecordsConversationUsage();
  const labelClassName = cn("inline-flex min-w-0", className);
  return recorded && threadId && turnId ? (
    <RecordedTurnUsage scope={{ threadId, turnId }} className={labelClassName}>
      {children}
    </RecordedTurnUsage>
  ) : (
    <span className={labelClassName}>{children}</span>
  );
}

function RecordedTurnUsage({
  scope,
  className,
  children,
}: {
  readonly scope: ConversationUsageScope;
  readonly className: string;
  readonly children: ReactNode;
}) {
  const intl = useIntl();
  const prefetch = usePrefetchConversationUsage(scope);
  return (
    <NodexHoverCard
      ariaLabel={intl.formatMessage({
        id: "conversation.usageCard.turnLabel",
        defaultMessage: "Turn usage",
      })}
      hoverCardContent={<TurnUsageCard scope={scope} />}
      placement="bottom-start"
      sideOffset={4}
      dismissOnReferencePress
    >
      <span className={className} onPointerEnter={prefetch}>
        {children}
      </span>
    </NodexHoverCard>
  );
}
