import { useIntl } from "@/lib/i18n";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, type RefObject } from "react";
import { WorkflowRunIcon } from "@/components/shared/icons";
import { AgentInstanceIcon } from "@/components/shared/icons/provider-icons";
import { ShortcutKeycaps } from "@/components/ui/shortcut-keycaps";
import { conversationIdentityQueryOptions } from "@/lib/conversation-identity";
import { formatCompactRelativeTime } from "@/lib/compact-relative-time";
import { useThreadLatestActivityText } from "@/lib/use-thread-latest-activity";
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
import { agentsChatDelegation, agentsChatStatus } from "./agents-chat-status";
import { isFleetUnitLive, type FleetUnit } from "./fleet-board-model";
import { fleetUnitStatus } from "./fleet-formation";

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
  "flex h-7 shrink-0 cursor-interaction items-center gap-2 rounded-md px-2.5 text-sm text-token-foreground ring-[0.5px] ring-token-border ring-inset hover:bg-token-foreground/5 focus-visible:outline-2 focus-visible:outline-offset-2";

/**
 * The selection's command bar: what it is, how its work stands and what it did last, with the
 * actions it offers. It floats over the board, so selecting never moves a formation.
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
    setStopError(cause instanceof Error ? cause.message : String(cause)),
  );
  const conversation = useQuery(conversationIdentityQueryOptions(chat.rootThreadId)).data ?? null;
  const chatAgent = chat.agent ?? conversation?.agent;
  const chatIdentity = useAgentIdentity(chatAgent);
  const unitIdentity = useAgentIdentity(unit?.row.agent);
  const live = unit
    ? isFleetUnitLive(unit.state)
    : chat.state === "working" || chat.state === "background";
  // Only what the bar shows is read: a workflow shows its agents instead of a latest line.
  const latest = useThreadLatestActivityText(
    visible && live && !unit?.row.workflow
      ? unit
        ? unit.row.identityThreadId
        : chat.rootThreadId
      : null,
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
  let meta;
  let openLabel;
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
    meta = chat.state === "waiting" ? chat.line : (latest ?? chat.line);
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
    crumb = [conversation?.title, parent?.row.displayName].filter(Boolean).join(" › ");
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
    meta = totals
      ? intl.formatMessage(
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
        )
      : [
          unitIdentity ? agentIdentityText(unitIdentity, "agent") : null,
          live
            ? latest
            : unit.row.completedAtMs === null
              ? null
              : intl.formatMessage(
                  { id: "agents.fleet.endedAgo", defaultMessage: "Ended · {time}" },
                  { time: formatCompactRelativeTime(unit.row.completedAtMs, nowMs) },
                ),
        ]
          .filter(Boolean)
          .join(" · ");
    openLabel = intl.formatMessage({
      id: "agents.fleet.openBesideChat",
      defaultMessage: "Open beside chat",
    });
  }
  return (
    <div
      role="region"
      aria-label={intl.formatMessage({ id: "agents.fleet.selection", defaultMessage: "Selection" })}
      data-fleet-command-bar=""
      className="pointer-events-auto absolute bottom-3 left-1/2 z-20 grid w-[min(46rem,calc(100%-1.5rem))] -translate-x-1/2 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-xl bg-token-main-surface-primary py-2 pr-2 pl-3 shadow-[0_16px_40px_-16px_rgb(0_0_0/0.45)] ring-[0.5px] ring-token-border"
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
        {stopError ? (
          <span role="alert" className="truncate text-xs/4 text-danger">
            {stopError}
          </span>
        ) : meta ? (
          <span
            className={cn(
              "truncate text-xs/4",
              !unit && chat.state === "waiting"
                ? "text-token-foreground"
                : "text-token-text-secondary",
            )}
          >
            {meta}
          </span>
        ) : null}
      </span>
      <span className="flex items-center gap-1.5">
        {canStop && !stopping ? (
          <button
            type="button"
            className={cn(
              ACTION,
              stopArmed ? "bg-danger text-white ring-transparent hover:bg-danger" : "text-danger",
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
        {focus}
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
      </span>
    </div>
  );
}
