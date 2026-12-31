import { subagentStopErrorMessage } from "../local-conversation/delegated-task-presentation";
import { useIntl } from "@/lib/i18n";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, type CSSProperties, type RefObject } from "react";
import { WorkflowRunIcon } from "@/components/shared/icons";
import { AgentInstanceIcon } from "@/components/shared/icons/provider-icons";
import { ShortcutKeycaps } from "@/components/ui/shortcut-keycaps";
import { NodexTooltip } from "@/components/ui/tooltip";
import { conversationIdentityQueryOptions } from "@/lib/conversation-identity";
import { formatCompactRelativeTime } from "@/lib/compact-relative-time";
import {
  formatThreadDoing,
  threadPlanProgress,
  threadSaidText,
  useThreadNow,
  type ThreadPlanProgress,
} from "@/lib/use-thread-now";
import { cn } from "@/lib/utils";
import type { AgentsMapChat } from "../../../shared/agents-map";
import { agentIdentityText } from "../local-conversation/agent-identity-presentation";
import { projectAgentRuntimeSubagent } from "../local-conversation/agent-runtime-subagent-overview";
import { workflowRunTotals } from "../local-conversation/workflow-run-presentation";
import { useAgentRuntimeSubagentStop } from "../local-conversation/use-agent-runtime-subagent-stop";
import { useAgentIdentity } from "../local-conversation/view/shared/agent-identity";
import {
  SubagentAvatar,
  SubagentGlyphIcon,
} from "../local-conversation/view/shared/subagent-avatar";
import { formatSubagentElapsedTime } from "../local-conversation/view/subagents-panel/subagent-overview-format";
import { agentsChatDelegation, agentsChatStatus } from "./agents-chat-status";
import { isFleetUnitLive, walkFleetUnits, type FleetUnit } from "./fleet-board-model";
import { fleetAccent, fleetUnitStatus } from "./fleet-formation";

/** What the board's keyboard may ask of the selection: Stop, once the person confirmed it. */
export interface FleetCommandPort {
  readonly canStop: boolean;
  readonly stop: () => void;
}

export interface FleetCommandBarProps {
  readonly portRef: RefObject<FleetCommandPort | null>;
  readonly chat: AgentsMapChat;
  /** The selected subagent, or null when the chat's lead is selected. */
  readonly unit: FleetUnit | null;
  /** The subagent that delegated the selected one, when it was not the lead. */
  readonly parent: FleetUnit | null;
  readonly nowMs: number;
  readonly focused: boolean;
  readonly stopArmed: boolean;
  readonly onOpen: () => void;
  readonly onFocus: () => void;
  readonly onFit: () => void;
  readonly onArmStop: () => void;
  readonly onStopped: () => void;
  readonly visible: boolean;
}

const ACTION =
  "flex h-7 shrink-0 cursor-interaction items-center justify-between gap-3 rounded-md px-2.5 text-sm text-token-foreground ring-[0.5px] ring-token-border ring-inset hover:bg-token-foreground/5 focus-visible:outline-2 focus-visible:outline-offset-2";

/**
 * The selection's command bar: what it is and how its work stands, its latest words and what it
 * is doing this moment, with the actions it offers. The board stays still and glanceable; the bar
 * is the one place that follows a single thread live. It floats over the board, so selecting
 * never moves a formation.
 */
export function FleetCommandBar({
  portRef,
  chat,
  unit,
  parent,
  nowMs,
  focused,
  stopArmed,
  onOpen,
  onFocus,
  onFit,
  onArmStop,
  onStopped,
  visible,
}: FleetCommandBarProps) {
  const intl = useIntl();
  const [stopError, setStopError] = useState<string | null>(null);
  const stop = useAgentRuntimeSubagentStop(chat.sessionId, chat.subagents, (cause) =>
    setStopError(subagentStopErrorMessage(cause)),
  );
  const conversation = useQuery(conversationIdentityQueryOptions(chat.rootThreadId)).data ?? null;
  const chatAgent = chat.agent ?? conversation?.agent;
  const chatIdentity = useAgentIdentity(chatAgent);
  const unitIdentity = useAgentIdentity(unit?.row.agent);
  const live = unit
    ? isFleetUnitLive(unit.state)
    : chat.state === "working" || chat.state === "background";
  // Only what the bar shows is read: a lead's own words while its work goes on, and a
  // subagent's while it works and once it is back. A workflow shows its agents instead.
  const now = useThreadNow(
    !visible
      ? null
      : unit
        ? unit.row.workflow
          ? null
          : unit.row.identityThreadId
        : live
          ? chat.rootThreadId
          : null,
    live,
  );
  // Stop answers for the run that owns the subagent's current turn, as its card in the chat does.
  const subagent = unit
    ? [...(chat.subagents?.active.items ?? [])].find(
        (item) => (item.childThreadId ?? item.id) === unit.key,
      )
    : undefined;
  const stoppable = subagent
    ? projectAgentRuntimeSubagent(subagent, stop.canStopRun, chat.rootThreadId)
    : null;
  const canStop = stoppable?.canStop === true;
  const stopping = stoppable ? stop.isStopping(stoppable) : false;
  const confirmStop = () => {
    if (!stoppable) return;
    stop.stop(stoppable);
    onStopped();
  };
  useEffect(() => {
    portRef.current = { canStop: canStop && !stopping, stop: confirmStop };
    return () => {
      portRef.current = null;
    };
  });
  const keycap = (key: string, tone: "muted" | "current" = "muted") => (
    <ShortcutKeycaps keys={[key]} density="compact" tone={tone} />
  );
  const focus = focused ? (
    <button type="button" className={ACTION} onClick={onFit}>
      {intl.formatMessage({ id: "agents.fleet.fitAll", defaultMessage: "Show all" })}
      {keycap("F")}
    </button>
  ) : (
    <button type="button" className={ACTION} onClick={onFocus}>
      {intl.formatMessage({ id: "agents.fleet.focus", defaultMessage: "Focus" })}
      {keycap("Z")}
    </button>
  );
  let portrait;
  let crumb;
  let title;
  let status;
  let said: string | null;
  let doing: FleetNowLine | null;
  let openLabel;
  const doingLine = (liveSubagents: number): FleetNowLine | null => {
    if (!now?.doing) return null;
    const plan = threadPlanProgress(now);
    const startedAt =
      now.doing.kind === "action" && now.doing.startedAt !== null
        ? Date.parse(now.doing.startedAt)
        : Number.NaN;
    return {
      text: formatThreadDoing(now.doing, { step: plan?.step ?? null, liveSubagents }, intl),
      tone: "plain",
      plan,
      elapsed: Number.isFinite(startedAt)
        ? formatSubagentElapsedTime(Math.max(0, nowMs - startedAt), intl)
        : null,
    };
  };
  if (!unit) {
    const chatStatus = agentsChatStatus(chat, nowMs, intl);
    const delegation = agentsChatDelegation(chat);
    portrait = chatIdentity?.driver ? (
      <AgentInstanceIcon
        binding={{
          driver: chatIdentity.driver,
          instanceId: chatAgent?.providerInstanceId ?? undefined,
        }}
        className="size-5"
      />
    ) : null;
    crumb = [
      chatIdentity ? agentIdentityText(chatIdentity, "settings") : null,
      delegation.total > 0
        ? intl.formatMessage(
            { id: "conversation.delegationMap.back", defaultMessage: "{back}/{total} back" },
            delegation,
          )
        : null,
    ]
      .filter(Boolean)
      .join(" · ");
    title = conversation?.title ?? "";
    status = chatStatus;
    // While it works, its latest words; else what it asks, waits for or runs in the background.
    said = live
      ? (threadSaidText(now) ?? (chat.state === "working" ? chat.line : null))
      : chat.line;
    doing =
      doingLine(chat.subagentCount.live) ??
      (chat.state === "background" && chat.line && said !== chat.line
        ? { text: chat.line, tone: "plain", plan: null, elapsed: null }
        : null);
    openLabel =
      chat.state === "waiting"
        ? intl.formatMessage({ id: "agents.fleet.answerInChat", defaultMessage: "Answer in chat" })
        : intl.formatMessage({ id: "agents.fleet.openChat", defaultMessage: "Open chat" });
  } else {
    const workflow = unit.row.workflow;
    const totals = workflow ? workflowRunTotals(workflow.phases) : null;
    portrait = workflow ? (
      <WorkflowRunIcon className="size-5 text-token-text-tertiary" />
    ) : unit.row.identityThreadId ? (
      <SubagentAvatar seed={unit.row.identityThreadId} className="size-5" />
    ) : (
      <SubagentGlyphIcon className="size-5 text-token-text-tertiary" />
    );
    crumb = [
      unitIdentity ? agentIdentityText(unitIdentity, "agent") : null,
      [conversation?.title, parent?.row.displayName].filter(Boolean).join(" › "),
    ]
      .filter(Boolean)
      .join(" · ");
    title = unit.row.displayName;
    status = stopping
      ? {
          text: intl.formatMessage({
            id: "conversation.subagentsPanel.stopping",
            defaultMessage: "Stopping…",
          }),
          tone: "plain" as const,
        }
      : fleetUnitStatus(unit, nowMs, intl);
    said = threadSaidText(now);
    doing = totals
      ? {
          text: intl.formatMessage(
            {
              id: "agents.fleet.workflowProgress",
              defaultMessage:
                "{settled} of {total} agents settled · {running} running · {queued} waiting to start",
            },
            {
              settled: totals.settled,
              total: totals.total,
              running: totals.running,
              queued: totals.queued,
            },
          ),
          tone: "plain",
          plan: null,
          elapsed: null,
        }
      : live
        ? doingLine(
            [...walkFleetUnits(unit.children)].filter((child) => isFleetUnitLive(child.state))
              .length,
          )
        : now?.failure
          ? { text: now.failure, tone: "failed", plan: null, elapsed: null }
          : unit.row.completedAtMs === null
            ? null
            : {
                text: intl.formatMessage(
                  { id: "agents.fleet.endedAgo", defaultMessage: "Ended · {time}" },
                  { time: formatCompactRelativeTime(unit.row.completedAtMs, nowMs) },
                ),
                tone: "plain",
                plan: null,
                elapsed: null,
              };
    openLabel = intl.formatMessage({
      id: "agents.fleet.openBesideChat",
      defaultMessage: "Open beside chat",
    });
  }
  const accent = fleetAccent(unit ? unit.row.agent : chatAgent);
  return (
    <div
      role="region"
      aria-label={intl.formatMessage({ id: "agents.fleet.selection", defaultMessage: "Selection" })}
      data-fleet-command-bar=""
      className="pointer-events-auto absolute bottom-3 left-1/2 z-20 grid w-[min(46rem,calc(100%-1.5rem))] -translate-x-1/2 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 rounded-xl bg-token-main-surface-primary py-2 pr-2 pl-3 shadow-[0_16px_40px_-16px_rgb(0_0_0/0.45)] ring-[0.5px] ring-token-border"
    >
      <span className="flex size-8 items-center justify-center rounded-lg bg-token-foreground/5">
        {portrait}
      </span>
      <span className="flex min-w-0 flex-col">
        {crumb ? (
          <span className="truncate text-xs/4 text-token-text-tertiary">{crumb}</span>
        ) : null}
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 truncate text-sm/5 font-medium text-token-foreground">
            {title}
          </span>
          <span
            className={cn(
              "shrink-0 text-xs/4 tabular-nums",
              status.tone === "attention"
                ? "text-(--color-text-warning)"
                : status.tone === "failed"
                  ? "text-danger"
                  : "text-token-text-tertiary",
            )}
          >
            {status.text}
          </span>
        </span>
        {said ? (
          <span
            className={cn(
              "mt-1 line-clamp-2 text-xs/[18px] break-words",
              !unit && chat.state === "waiting"
                ? "text-token-foreground"
                : "text-token-text-secondary",
            )}
          >
            {said}
          </span>
        ) : null}
        {stopError ? (
          <span role="alert" className="mt-0.5 truncate text-xs/4 text-danger">
            {stopError}
          </span>
        ) : doing ? (
          <span
            data-fleet-now=""
            className={cn(
              "mt-0.5 flex min-w-0 items-center gap-2 text-xs/4",
              doing.tone === "failed" ? "text-danger" : "text-token-text-tertiary",
            )}
          >
            {doing.plan ? <FleetPlanMeter plan={doing.plan} accent={accent} /> : null}
            <span className="min-w-0 flex-1 truncate">{doing.text}</span>
            {doing.elapsed ? <span className="shrink-0 tabular-nums">{doing.elapsed}</span> : null}
          </span>
        ) : null}
      </span>
      {/* A column of equal-width actions, keycaps aligned: the primary first, Stop set apart
          last. Stacked, they use the height the bar's lines already take and leave its width to
          the selection's words. */}
      <span className="flex w-max flex-col gap-1.5">
        {unit && !unit.row.canOpen ? null : (
          <button
            type="button"
            className={cn(
              ACTION,
              "bg-token-foreground text-token-main-surface-primary ring-transparent hover:bg-token-foreground/90",
            )}
            onClick={onOpen}
          >
            {openLabel}
            {keycap("↵", "current")}
          </button>
        )}
        {focus}
        {canStop && !stopping ? (
          <button
            type="button"
            className={cn(
              ACTION,
              stopArmed
                ? "bg-(--color-background-danger-solid) text-(--color-text-danger-solid) ring-transparent hover:bg-(--color-background-danger-solid-hover)"
                : "text-danger",
            )}
            onClick={() => (stopArmed ? confirmStop() : onArmStop())}
          >
            {stopArmed
              ? intl.formatMessage({
                  id: "agents.fleet.confirmStop",
                  defaultMessage: "Confirm stop",
                })
              : intl.formatMessage({
                  id: "conversation.subagentsPanel.stop",
                  defaultMessage: "Stop",
                })}
            {keycap(stopArmed ? "↵" : "S", stopArmed ? "current" : "muted")}
          </button>
        ) : null}
      </span>
    </div>
  );
}

/** The bar's line about the selection's moment: what it does, how its plan stands, or how it ended. */
interface FleetNowLine {
  readonly text: string;
  readonly tone: "plain" | "failed";
  readonly plan: ThreadPlanProgress | null;
  /** How long the action under way has run. */
  readonly elapsed: string | null;
}

const PLAN_CELL_PX = 6;
const PLAN_METER_MAX_PX = 48;

/**
 * The to-do list a thread keeps, in the board's cell language: steps done recede, the step under
 * way takes its harness colour, and steps still to come show hollow. A long list narrows its
 * cells into one bar rather than growing.
 */
function FleetPlanMeter({
  plan,
  accent,
}: {
  readonly plan: ThreadPlanProgress;
  readonly accent: string;
}) {
  const intl = useIntl();
  const label = intl.formatMessage(
    { id: "agents.fleet.planProgress", defaultMessage: "{done} of {total} steps done" },
    { done: plan.done, total: plan.total },
  );
  return (
    <NodexTooltip tooltipContent={label} side="top">
      <span
        role="img"
        aria-label={label}
        className={cn("flex h-2 shrink-0", plan.total > 12 ? "gap-0" : "gap-px")}
        style={
          {
            width: Math.min(plan.total * PLAN_CELL_PX, PLAN_METER_MAX_PX),
            "--fleet-accent": accent,
          } as CSSProperties
        }
      >
        {Array.from({ length: plan.total }, (_, index) => (
          <span
            key={index}
            className={cn(
              "min-w-0 flex-1 rounded-[1px]",
              index < plan.done
                ? "bg-token-foreground/15"
                : index === plan.done && plan.step !== null
                  ? "bg-[color-mix(in_srgb,var(--fleet-accent)_85%,var(--color-token-main-surface-primary))]"
                  : "ring-[0.5px] ring-token-foreground/30 ring-inset",
            )}
          />
        ))}
      </span>
    </NodexTooltip>
  );
}
