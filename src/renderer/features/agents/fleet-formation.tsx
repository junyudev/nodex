import { useIntl, type IntlShape } from "@/lib/i18n";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { NodexLogoMarkIcon, ProjectFolderIcon, WorkflowRunIcon } from "@/components/shared/icons";
import { ProjectMarker } from "@/components/workbench/project-marker";
import { AgentInstanceIcon } from "@/components/shared/icons/provider-icons";
import { NodexTooltip } from "@/components/ui/tooltip";
import { conversationIdentityQueryOptions } from "@/lib/conversation-identity";
import { formatCompactRelativeTime } from "@/lib/compact-relative-time";
import { cn } from "@/lib/utils";
import type { AgentsMapChat } from "../../../shared/agents-map";
import { agentDefinition } from "../../../shared/agents/registry";
import type { Project } from "../../../shared/types";
import { InboxProjectLabel } from "../inbox/inbox-project-label";
import { agentIdentityText } from "../local-conversation/agent-identity-presentation";
import { subagentAttentionLabel } from "../local-conversation/agent-runtime-subagent-overview";
import { workflowRunTotals } from "../local-conversation/workflow-run-presentation";
import { useAgentIdentity } from "../local-conversation/view/shared/agent-identity";
import {
  SubagentAvatar,
  SubagentGlyphIcon,
} from "../local-conversation/view/shared/subagent-avatar";
import { HarnessMark } from "../local-conversation/view/subagents-panel/delegation-map";
import { formatSubagentElapsedTime } from "../local-conversation/view/subagents-panel/subagent-overview-format";
import { agentsChatDelegation, agentsChatStatus } from "./agents-chat-status";
import {
  FLEET,
  fleetHomeRoute,
  fleetLeadTier,
  fleetTileState,
  fleetTileTier,
  isFleetUnitLive,
  isFleetUnitWorking,
  isFleetWorkflowBusy,
  walkFleetUnits,
  type FleetCell,
  type FleetFormation,
  type FleetFormationLayout,
  type FleetRect,
  type FleetSegment,
  type FleetTier,
  type FleetUnit,
} from "./fleet-board-model";
import styles from "./fleet-board.module.css";

/** Which part of a formation the board has selected: its lead, or one subagent by its key. */
export interface FleetTarget {
  readonly sessionId: string;
  readonly key: string | null;
}

export const fleetTargetId = (target: FleetTarget) =>
  `${target.sessionId}\u0000${target.key ?? ""}`;

export const fleetAccent = (agent: { readonly kind?: string | null } | null | undefined) =>
  (agent?.kind ? agentDefinition(agent.kind)?.accent : null) ?? "var(--color-token-text-tertiary)";

const px = (value: number) => `${Math.round(value * 100) / 100}px`;
const box = (
  rect: { x: number; y: number; w: number; h: number },
  scale: number,
): CSSProperties => ({
  left: px(rect.x * scale),
  top: px(rect.y * scale),
  width: px(rect.w * scale),
  height: px(rect.h * scale),
});

/** How a subagent's work stands, in the words its card in a chat's Subagents map uses. */
export function fleetUnitStatus(
  unit: FleetUnit,
  nowMs: number,
  intl: IntlShape,
): { readonly text: string; readonly tone: "plain" | "attention" | "failed" } {
  const { row } = unit;
  if (row.attentionKind)
    return { text: subagentAttentionLabel(row.attentionKind, intl), tone: "attention" };
  if (unit.state === "running") {
    const summary = row.statusSummary?.trim();
    if (summary) return { text: summary, tone: "plain" };
    return {
      text:
        row.startedAtMs === null
          ? intl.formatMessage({
              id: "conversation.subagentsPanel.working",
              defaultMessage: "Working",
            })
          : formatSubagentElapsedTime(Math.max(0, nowMs - row.startedAtMs), intl),
      tone: "plain",
    };
  }
  if (unit.state === "waiting")
    return {
      text: intl.formatMessage({
        id: "conversation.subagentsPanel.waiting",
        defaultMessage: "Waiting",
      }),
      tone: "attention",
    };
  if (unit.state === "failed")
    return {
      text: intl.formatMessage({
        id: "conversation.agentRuntimeSubagentOverview.failed",
        defaultMessage: "Failed",
      }),
      tone: "failed",
    };
  if (unit.state === "stopped")
    return {
      text:
        row.statusSummary?.trim() ||
        intl.formatMessage({
          id: "conversation.agentRuntimeSubagentOverview.stopped",
          defaultMessage: "Stopped",
        }),
      tone: "plain",
    };
  return {
    text: intl.formatMessage({ id: "conversation.delegationMap.done", defaultMessage: "Done" }),
    tone: "plain",
  };
}

const segmentPath = (segments: readonly FleetSegment[], scale: number) =>
  segments.map((s) => `M${s.x1 * scale} ${s.y1 * scale}L${s.x2 * scale} ${s.y2 * scale}`).join("");

/** Starts every pulse on one shared beat, so the whole board breathes together. */
const onBeat = (node: SVGPathElement | null) => {
  if (node) node.style.animationDelay = `${-(performance.now() % 2400)}ms`;
};

export interface FleetFormationViewProps {
  readonly formation: FleetFormation;
  readonly layout: FleetFormationLayout;
  readonly scale: number;
  readonly x: number;
  readonly y: number;
  readonly nowMs: number;
  /** The Project named above it, while every Project shares the board. */
  readonly project: Pick<Project, "id" | "name" | "appearance"> | null;
  readonly showProject: boolean;
  readonly selectedKey: string | null | undefined;
  /** Whether the person's focus is on another formation. */
  readonly receded: boolean;
  /** A formation whose work ended holds its place, faded, until it folds into Recent. */
  readonly ended: boolean;
  /** Events play only once the board has settled, not for what it already showed. */
  readonly eventful: boolean;
  readonly entering: boolean;
  /** Folding into Recent: the formation flies to this point on the board. */
  readonly leaving?: boolean;
  readonly flight?: { readonly x: number; readonly y: number } | null;
}

/**
 * One chat on the board: its label, its lead, a tile per subagent, a row of cells per workflow
 * and the bus that joins them. Colour belongs to work in progress; finished work recedes.
 */
export function FleetFormationView({
  formation,
  layout,
  scale,
  x,
  y,
  nowMs,
  project,
  showProject,
  selectedKey,
  receded,
  ended,
  eventful,
  entering,
  leaving = false,
  flight = null,
}: FleetFormationViewProps) {
  const { chat } = formation;
  const waiting = chat.state === "waiting";
  const selected = selectedKey !== undefined;
  // A card says a fixed amount; on the board the scale decides.
  const leadTier = layout.tiers?.lead ?? fleetLeadTier(scale);
  const tier = layout.tiers?.tile ?? fleetTileTier(scale);
  const { comets, settle } = useComets(formation, layout, eventful);
  const commonModel = commonFleetModel(formation.received);
  return (
    <div
      className={cn(
        "group/formation absolute top-0 left-0",
        styles.formation,
        entering && styles.enter,
        receded && "opacity-25 grayscale-50",
        ended && "opacity-45 grayscale",
        leaving && styles.leaving,
      )}
      style={{
        ...(flight
          ? {
              transformOrigin: "0 0",
              translate: `${px(flight.x - x)} ${px(flight.y - y)}`,
              scale: "0.06",
              opacity: 0,
            }
          : null),
        transform: `translate(${px(x)}, ${px(y)})`,
        width: px(layout.w * scale),
        height: px(layout.h * scale),
      }}
      data-fleet-formation={chat.sessionId}
      data-agents-chat={chat.sessionId}
      data-agents-chat-state={chat.state}
    >
      <div
        aria-hidden="true"
        className={cn(
          "absolute inset-0 ring-[0.5px] ring-transparent ring-inset",
          waiting
            ? "bg-(--color-background-warning-surface) ring-1 ring-(--color-text-warning)/70"
            : selected
              ? "bg-token-foreground/[0.02] ring-token-border"
              : "group-hover/formation:bg-token-foreground/[0.02] group-hover/formation:ring-token-border",
        )}
        style={{ borderRadius: px(Math.max(5, 13 * scale)) }}
      />
      {layout.label ? (
        <FleetFormationLabel
          chat={chat}
          leadTier={leadTier}
          nowMs={nowMs}
          project={showProject ? project : null}
          showProject={showProject}
          width={layout.w * scale}
        />
      ) : null}
      <FleetWires formation={formation} layout={layout} scale={scale} tier={tier} />
      <FleetLead
        chat={chat}
        layout={layout}
        scale={scale}
        tier={leadTier}
        nowMs={nowMs}
        project={showProject ? project : null}
        selected={selectedKey === null}
        eventful={eventful}
      />
      {layout.squads.map((squad) => (
        <div
          key={`panel:${squad.unit.key}`}
          aria-hidden="true"
          className={cn(
            "absolute bg-token-foreground/[0.025] ring-[0.5px] ring-token-border/50 ring-inset",
            styles.tile,
          )}
          style={{ ...box(squad.panel, scale), borderRadius: px(Math.max(2, 6 * scale)) }}
        />
      ))}
      {layout.tiles.map((tile) =>
        tile.kind === "more" ? (
          <FleetMoreTile
            key="more"
            chat={chat}
            count={tile.count}
            style={box(tile.rect, scale)}
            counted={tier !== "pip" || layout.kind === "card"}
            scale={scale}
          />
        ) : (
          <FleetTile
            key={tile.unit.key}
            chat={chat}
            commonModel={commonModel}
            unit={tile.unit}
            style={box(tile.rect, scale)}
            scale={scale}
            tier={tier}
            nowMs={nowMs}
            selected={selectedKey === tile.unit.key}
            fading={formation.fading.has(tile.unit.key)}
            eventful={eventful}
          />
        ),
      )}
      {layout.squads.flatMap((squad) =>
        squad.cells.map((cell, index) => (
          <FleetCellView
            key={`${squad.unit.key}:${index}`}
            chat={chat}
            squad={squad.unit}
            cell={cell}
            size={layout.cell * scale}
            scale={scale}
          />
        )),
      )}
      {selected ? (
        <FleetBrackets
          rect={selectedRect(layout, selectedKey)}
          scale={scale}
          attention={waiting && selectedKey === null}
        />
      ) : null}
      {comets.map((comet) => (
        <span
          key={comet.id}
          aria-hidden="true"
          className={styles.comet}
          onAnimationEnd={(event) => {
            if (event.animationName.includes("fade")) settle(comet.id);
          }}
          style={
            {
              offsetPath: `path("${comet.route.map(([cx, cy], index) => `${index ? "L" : "M"}${cx * scale} ${cy * scale}`).join("")}")`,
              "--fleet-accent": comet.accent,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}

/** Results seen coming home: each travels its route back to the lead once. */
function useComets(formation: FleetFormation, layout: FleetFormationLayout, eventful: boolean) {
  const previous = useRef<ReadonlyMap<string, boolean> | null>(null);
  const [comets, setComets] = useState<
    readonly { id: string; route: readonly (readonly [number, number])[]; accent: string }[]
  >([]);
  useEffect(() => {
    const live = new Map(formation.units.map((unit) => [unit.key, isFleetUnitWorking(unit)]));
    const before = previous.current;
    previous.current = live;
    if (!before || !eventful) return;
    const arrived = formation.units.filter(
      (unit) =>
        before.get(unit.key) === true && live.get(unit.key) === false && unit.state === "completed",
    );
    if (arrived.length === 0) return;
    const fresh = arrived.flatMap((unit) => {
      const route = fleetHomeRoute(layout, unit.key);
      return route
        ? [{ id: `${unit.key}:${Date.now()}`, route, accent: fleetAccent(unit.row.agent) }]
        : [];
    });
    setComets((current) => [...current, ...fresh]);
  }, [formation, layout, eventful]);
  // A comet leaves when its flight ends; with events off, none is left waiting to land.
  const settle = (id: string) => setComets((current) => current.filter((comet) => comet.id !== id));
  return { comets: eventful ? comets : [], settle };
}

/** The quiet line above a formation. Its one loud element is the flag of a chat that needs its person. */
function FleetFormationLabel({
  chat,
  leadTier,
  nowMs,
  project,
  showProject,
  width,
}: {
  readonly chat: AgentsMapChat;
  readonly leadTier: FleetTier;
  readonly nowMs: number;
  readonly project: Pick<Project, "id" | "name" | "appearance"> | null;
  readonly showProject: boolean;
  readonly width: number;
}) {
  const intl = useIntl();
  const conversation = useQuery(conversationIdentityQueryOptions(chat.rootThreadId)).data ?? null;
  const waiting = chat.state === "waiting";
  const status = agentsChatStatus(chat, nowMs, intl);
  // The lead names its chat at every tier but the smallest; only then does the label carry it.
  const showTitle = leadTier === "pip";
  const showStatus = !waiting && (leadTier === "glyph" || leadTier === "pip");
  return (
    <div
      className="absolute left-0 flex h-[18px] min-w-0 items-center gap-1.5 overflow-hidden text-xs/4 whitespace-nowrap text-token-text-tertiary"
      style={{ top: px(-FLEET.labelPx + 1), width: px(width) }}
    >
      {waiting ? (
        <span className="shrink-0 rounded-sm bg-(--color-background-warning-solid) px-1.5 text-[11px]/4 font-medium text-white">
          {status.text}
        </span>
      ) : null}
      {project ? (
        width < 230 ? (
          <NodexTooltip tooltipContent={project.name} side="top">
            <span className="flex shrink-0" aria-label={project.name}>
              <ProjectMarker
                appearance={project.appearance}
                fallbackIcon={<ProjectFolderIcon />}
                className="size-3.5 [&>svg]:size-3.5"
              />
            </span>
          </NodexTooltip>
        ) : (
          <span className="flex min-w-0 shrink-0">
            <InboxProjectLabel project={project} />
          </span>
        )
      ) : showProject ? (
        <span className="shrink-0">
          {intl.formatMessage({ id: "agents.fleet.noProject", defaultMessage: "No project" })}
        </span>
      ) : null}
      {chat.page?.key ? <span className="shrink-0 tabular-nums">{chat.page.key}</span> : null}
      {chat.managed ? (
        <NodexTooltip
          tooltipContent={intl.formatMessage({
            id: "agents.agentsChatBand.managedByNodex",
            defaultMessage: "Managed by Nodex",
          })}
          side="top"
        >
          <span className="flex shrink-0">
            <NodexLogoMarkIcon monochrome className="icon-xs" />
          </span>
        </NodexTooltip>
      ) : null}
      {showTitle && conversation?.title ? (
        <span className="min-w-0 truncate text-token-foreground">{conversation.title}</span>
      ) : null}
      {showStatus ? (
        <span
          className={cn(
            "ml-auto shrink-0 pl-1 tabular-nums",
            status.tone === "failed" && "text-danger",
          )}
        >
          {status.text}
        </span>
      ) : null}
    </div>
  );
}

/**
 * How many of the chat's subagents have reported back: one segment each while they fit, else a
 * bar. Results that folded off the board are counted here.
 */
function FleetGauge({
  back,
  total,
  accent,
  bar,
}: {
  readonly back: number;
  readonly total: number;
  readonly accent: string;
  readonly bar: boolean;
}) {
  if (bar || total > 14)
    return (
      <span
        aria-hidden="true"
        className="relative h-[3px] w-16 shrink-0 overflow-hidden rounded-full bg-token-foreground/10"
      >
        <span
          className="absolute inset-y-0 left-0 rounded-full"
          style={{ width: `${(back / Math.max(1, total)) * 100}%`, background: accent }}
        />
      </span>
    );
  return (
    <span className="flex shrink-0 items-center gap-0.5" aria-hidden="true">
      {Array.from({ length: total }, (_, index) => (
        <span
          key={index}
          className={cn("h-1 w-1.5 rounded-[1px]", index >= back && "bg-token-foreground/25")}
          style={index < back ? { background: accent } : undefined}
        />
      ))}
    </span>
  );
}

function FleetLead({
  chat,
  layout,
  scale,
  tier,
  nowMs,
  project,
  selected,
  eventful,
}: {
  readonly chat: AgentsMapChat;
  readonly layout: FleetFormationLayout;
  readonly scale: number;
  readonly tier: FleetTier;
  readonly nowMs: number;
  /** Named in the lead's own row when the formation carries no label above it. */
  readonly project: Pick<Project, "id" | "name" | "appearance"> | null;
  readonly selected: boolean;
  readonly eventful: boolean;
}) {
  const intl = useIntl();
  const conversation = useQuery(conversationIdentityQueryOptions(chat.rootThreadId)).data ?? null;
  const agentBinding = chat.agent ?? conversation?.agent;
  const identity = useAgentIdentity(agentBinding);
  const settings = identity ? agentIdentityText(identity, "settings") : null;
  const status = agentsChatStatus(chat, nowMs, intl);
  const waiting = chat.state === "waiting";
  const title = conversation?.title ?? null;
  const height = layout.lead.h * scale;
  const lines = tier === "card" ? Math.max(1, Math.min(4, Math.floor((height - 58) / 16))) : 1;
  const accent = fleetAccent(agentBinding);
  const delegation = agentsChatDelegation(chat);
  const { ping, endPing } = useWaitingPing(chat.state, eventful);
  const mark = <HarnessMark agent={agentBinding} identity={identity} />;
  // While it waits, the flag above already names what the chat needs; the card shows the request itself.
  const statusText = waiting ? null : (
    <span
      className={cn(
        "ml-auto shrink-0 pl-2 text-xs/4 text-token-text-tertiary tabular-nums",
        status.tone === "failed" && "text-danger",
      )}
    >
      {status.text}
    </span>
  );
  // A chip-sized lead keeps its line only when the line fits whole above its gauge.
  const line =
    chat.line && (tier === "card" || height >= 76) ? (
      <span
        className={cn(
          "overflow-hidden text-xs/4 [display:-webkit-box] [-webkit-box-orient:vertical]",
          waiting ? "text-token-foreground" : "text-token-text-tertiary",
        )}
        style={{ WebkitLineClamp: lines }}
      >
        {chat.line}
      </span>
    ) : null;
  // Every result counts here, including those that folded off the board.
  const gauge =
    delegation.total > 0 ? (
      <FleetGauge
        back={delegation.back}
        total={delegation.total}
        accent={accent}
        bar={tier === "pip"}
      />
    ) : null;
  const backCount = (className?: string, gaugeClassName?: string) =>
    gauge ? (
      <span
        className={cn(
          "flex shrink-0 items-center gap-1.5 text-xs/4 text-token-text-tertiary tabular-nums",
          className,
        )}
      >
        <span className={cn("flex", gaugeClassName)}>{gauge}</span>
        {intl.formatMessage(
          { id: "conversation.delegationMap.back", defaultMessage: "{back}/{total} back" },
          delegation,
        )}
      </span>
    ) : null;
  let content;
  if (layout.leadStyle === "row" && (tier === "card" || tier === "chip"))
    // One row that gives up its quieter parts as it narrows: the line, then the gauge. A card
    // without a label above carries the flag and the Project at the row's start.
    content = (
      <span className="flex min-w-0 items-center gap-2">
        {!layout.label && waiting ? (
          <span className="shrink-0 rounded-sm bg-(--color-background-warning-solid) px-1.5 text-[11px]/4 font-medium text-white">
            {status.text}
          </span>
        ) : null}
        {!layout.label && project ? (
          <NodexTooltip tooltipContent={project.name} side="top">
            <span className="flex shrink-0" aria-label={project.name}>
              <ProjectMarker
                appearance={project.appearance}
                fallbackIcon={<ProjectFolderIcon />}
                className="size-3.5 [&>svg]:size-3.5"
              />
            </span>
          </NodexTooltip>
        ) : null}
        {mark}
        <span
          className={cn(
            "min-w-16 truncate text-sm/5 font-medium text-token-foreground",
            waiting ? "max-w-[45%] shrink-0" : "max-w-[70%]",
          )}
        >
          {title}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-xs/4",
            waiting ? "text-token-foreground" : "text-token-text-tertiary @max-[26rem]:invisible",
          )}
        >
          {chat.line}
        </span>
        {backCount("@max-[20rem]:hidden", "@max-[30rem]:hidden")}
        {statusText}
      </span>
    );
  else if (tier === "card" || tier === "chip")
    content = (
      <>
        <span className="flex min-w-0 shrink-0 items-center gap-1.5">
          {mark}
          <span className="min-w-0 flex-1 truncate text-sm/5 font-medium text-token-foreground">
            {title}
          </span>
          {statusText}
        </span>
        {line}
        <span className="mt-auto flex min-w-0 items-center gap-2 text-xs/4 text-token-text-secondary">
          {tier === "card" ? <span className="min-w-0 truncate">{settings}</span> : null}
          {backCount(tier === "card" ? "ml-auto pl-2" : undefined)}
        </span>
      </>
    );
  else if (tier === "glyph")
    content = (
      <span
        className={cn("flex min-w-0 flex-1", layout.solo ? "items-center gap-1.5" : "flex-col")}
      >
        <span
          className={cn(
            "overflow-hidden text-[11px]/[14px] font-medium text-token-foreground [display:-webkit-box] [-webkit-box-orient:vertical]",
            layout.solo && "min-w-0 flex-1",
          )}
          style={{ WebkitLineClamp: height >= 40 && !layout.solo ? 2 : 1 }}
        >
          {identity?.driver ? (
            <span className="mr-1 inline-flex align-[-2px]">
              <AgentInstanceIcon
                binding={{
                  driver: identity.driver,
                  instanceId: agentBinding?.providerInstanceId ?? undefined,
                }}
                className="size-3"
              />
            </span>
          ) : null}
          {title}
        </span>
        {gauge ? <span className={cn("flex", !layout.solo && "mt-auto")}>{gauge}</span> : null}
      </span>
    );
  else content = gauge;
  return (
    <button
      type="button"
      tabIndex={selected ? 0 : -1}
      data-fleet-target={fleetTargetId({ sessionId: chat.sessionId, key: null })}
      data-agents-chat-lead={chat.sessionId}
      aria-current={selected ? "true" : undefined}
      aria-label={intl.formatMessage(
        { id: "agents.fleet.chatLabel", defaultMessage: "{title}, {status}" },
        {
          title:
            title ??
            intl.formatMessage({ id: "agents.agentsChatBand.chat", defaultMessage: "chat" }),
          status: status.text,
        },
      )}
      className={cn(
        "@container absolute flex min-w-0 cursor-interaction flex-col overflow-hidden bg-token-main-surface-primary text-left ring-[0.5px] ring-token-border ring-inset",
        "shadow-[0_8px_24px_-12px_rgb(0_0_0/0.28)] hover:bg-[linear-gradient(var(--color-token-list-hover-background),var(--color-token-list-hover-background))] focus-visible:outline-none",
        waiting && "ring-1 ring-(--color-text-warning)",
        chat.state === "queued" &&
          "bg-transparent shadow-none [box-shadow:inset_0_0_0_1px_var(--color-token-border)] [outline:1px_dashed_var(--color-token-border)] -outline-offset-1",
        // A card's row is exactly as tall as its line of text needs.
        layout.kind === "card" && layout.leadStyle === "row"
          ? "justify-center px-2.5"
          : tier === "card"
            ? "gap-1 px-3 py-2.5"
            : tier === "chip"
              ? "gap-0.5 px-2.5 py-2"
              : tier === "glyph"
                ? "gap-0.5 px-1.5 py-1"
                : "justify-between p-1",
      )}
      style={{ ...box(layout.lead, scale), borderRadius: px(Math.max(3, 10 * scale)) }}
    >
      {content}
      {ping !== null ? (
        <span
          key={ping}
          className="pointer-events-none absolute inset-0 rounded-[inherit]"
          onAnimationEnd={endPing}
        >
          <span className={styles.ping} />
          <span className={styles.ping} />
        </span>
      ) : null}
    </button>
  );
}

const TILE_SURFACE: Record<FleetUnit["state"], string> = {
  running:
    "bg-[color-mix(in_srgb,var(--fleet-accent)_11%,var(--color-token-main-surface-primary))] ring-[color-mix(in_srgb,var(--fleet-accent)_50%,transparent)] shadow-[0_0_22px_-10px_var(--fleet-accent)]",
  waiting: "bg-token-main-surface-primary ring-1 ring-(--color-text-warning)",
  completed: "bg-transparent ring-token-border",
  failed: "bg-transparent ring-(--color-text-danger)/50",
  stopped: "bg-transparent ring-token-border",
};
const PIP_SURFACE: Record<FleetUnit["state"], string> = {
  running:
    "bg-[color-mix(in_srgb,var(--fleet-accent)_62%,var(--color-token-main-surface-primary))]",
  waiting: "bg-(--color-background-warning-solid)",
  completed: "bg-token-foreground/[0.06]",
  failed: "bg-(--color-background-danger-solid)",
  stopped: "bg-token-foreground/[0.06]",
};

function FleetTile({
  chat,
  commonModel,
  unit,
  style,
  scale,
  tier,
  nowMs,
  selected,
  fading,
  eventful,
}: {
  readonly chat: AgentsMapChat;
  /** The model most of the chat\'s subagents run on; a tile names its model only when it differs. */
  readonly commonModel: string | null;
  readonly unit: FleetUnit;
  readonly style: CSSProperties;
  readonly scale: number;
  readonly tier: FleetTier;
  readonly nowMs: number;
  readonly selected: boolean;
  /** Its result is about to fold into the lead's count. */
  readonly fading: boolean;
  readonly eventful: boolean;
}) {
  const intl = useIntl();
  const { row } = unit;
  const identity = useAgentIdentity(row.agent);
  const [deploying] = useState(eventful);
  const workflow = row.workflow;
  const totals = workflow ? workflowRunTotals(workflow.phases) : null;
  const state = fleetTileState(unit);
  const settled = !isFleetUnitLive(state);
  const status = fleetUnitStatus(unit, nowMs, intl);
  const avatarSize =
    tier === "glyph"
      ? Math.max(9, Math.min(15, FLEET.tileH * scale * 0.62))
      : tier === "chip"
        ? 14
        : 16;
  const avatar = workflow ? (
    <WorkflowRunIcon
      className="shrink-0 text-token-text-tertiary"
      style={{ width: avatarSize, height: avatarSize }}
    />
  ) : row.identityThreadId === null ? (
    <span className="flex shrink-0" style={{ width: avatarSize, height: avatarSize }}>
      <SubagentGlyphIcon className="size-full text-token-text-tertiary" />
    </span>
  ) : (
    <SubagentAvatar
      seed={row.identityThreadId}
      className={cn("shrink-0", settled && "opacity-45 saturate-50")}
      style={{ width: avatarSize, height: avatarSize }}
    />
  );
  const sameModel = (row.spawnModel ?? row.agent?.model ?? null) === commonModel;
  const detail = totals
    ? intl.formatMessage(
        { id: "agents.fleet.workflowAgents", defaultMessage: "{settled} of {total} agents" },
        { settled: totals.settled, total: totals.total },
      )
    : settled
      ? row.completedAtMs === null
        ? null
        : intl.formatMessage(
            { id: "agents.fleet.endedAgo", defaultMessage: "Ended · {time}" },
            { time: formatCompactRelativeTime(row.completedAtMs, nowMs) },
          )
      : sameModel
        ? null
        : joinedOrNull([identity?.modelName, identity?.effortName]);
  const corner =
    state === "running" || state === "waiting"
      ? tier === "card"
        ? status.text
        : null
      : state === "completed"
        ? null
        : tier === "card"
          ? status.text
          : state === "failed"
            ? "✕"
            : "■";
  // Work this subagent delegated, at any depth, as a few marks and a count.
  const descendants = workflow ? [] : [...walkFleetUnits(unit.children)];
  const kids = descendants.slice(0, 4);
  const moreKids = descendants.length - kids.length;
  return (
    <button
      type="button"
      tabIndex={selected ? 0 : -1}
      data-fleet-target={fleetTargetId({ sessionId: chat.sessionId, key: unit.key })}
      data-fleet-unit-state={state}
      aria-current={selected ? "true" : undefined}
      aria-label={intl.formatMessage(
        { id: "agents.fleet.subagentLabel", defaultMessage: "{name}, {status}" },
        { name: row.displayName, status: status.text },
      )}
      className={cn(
        "absolute flex min-w-0 cursor-interaction flex-col justify-center overflow-hidden text-left ring-[0.5px] ring-inset focus-visible:outline-none",
        "hover:ring-token-foreground/40",
        tier === "pip" ? PIP_SURFACE[state] : TILE_SURFACE[state],
        tier === "card" ? "gap-0.5 px-2.5" : tier === "chip" ? "px-2" : "px-1.5",
        styles.tile,
        deploying && styles.deploy,
        fading && styles.fading,
      )}
      style={
        {
          ...style,
          borderRadius: px(tier === "pip" ? 2 : Math.max(2, 7 * scale)),
          "--fleet-accent": fleetAccent(row.agent),
        } as CSSProperties
      }
    >
      {tier === "pip" ? null : (
        <span className="flex min-w-0 items-center gap-1.5">
          {avatar}
          {tier === "glyph" ? null : (
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-xs/4",
                settled ? "text-token-text-tertiary" : "font-medium text-token-foreground",
              )}
            >
              {row.displayName}
            </span>
          )}
          {tier === "glyph" || corner === null ? null : (
            <span
              className={cn(
                "shrink-0 text-xs/4 tabular-nums",
                status.tone === "attention"
                  ? "text-(--color-text-warning)"
                  : status.tone === "failed"
                    ? "text-danger"
                    : "text-token-text-tertiary",
                tier === "chip" && "text-[10px]",
              )}
            >
              {corner}
            </span>
          )}
        </span>
      )}
      {tier === "card" && detail ? (
        <span className="truncate pl-[22px] text-xs/4 text-token-text-tertiary tabular-nums">
          {detail}
        </span>
      ) : null}
      {kids.length > 0 && tier !== "pip" ? (
        <span className="absolute top-1 right-1 flex items-center gap-0.5" aria-hidden="true">
          {kids.map((child) => (
            <span
              key={child.key}
              className={cn(
                "size-1 rounded-[1px]",
                isFleetUnitLive(child.state) ? "" : "bg-token-foreground/25",
              )}
              style={
                isFleetUnitLive(child.state)
                  ? { background: fleetAccent(child.row.agent) }
                  : undefined
              }
            />
          ))}
          {moreKids > 0 && tier !== "glyph" ? (
            <span className="text-[9px]/none text-token-text-tertiary tabular-nums">
              +{moreKids}
            </span>
          ) : null}
        </span>
      ) : null}
    </button>
  );
}

function FleetMoreTile({
  chat,
  count,
  style,
  counted,
  scale,
}: {
  readonly chat: AgentsMapChat;
  readonly count: number;
  readonly style: CSSProperties;
  /** Whether the tile has room to say how many. */
  readonly counted: boolean;
  readonly scale: number;
}) {
  const intl = useIntl();
  const label = intl.formatMessage(
    {
      id: "agents.agentsChatBand.moreInChat",
      defaultMessage:
        "{count, plural, one {# more subagent in this chat} other {# more subagents in this chat}}",
    },
    { count },
  );
  return (
    <button
      type="button"
      tabIndex={-1}
      data-fleet-target={fleetTargetId({ sessionId: chat.sessionId, key: "\u0001more" })}
      aria-label={label}
      className={cn(
        "absolute flex cursor-interaction items-center justify-center rounded-md text-xs/4 text-token-text-tertiary ring-[0.5px] ring-token-border ring-inset [outline:1px_dashed_var(--color-token-border)] -outline-offset-1 hover:text-token-foreground",
        styles.tile,
      )}
      style={{ ...style, borderRadius: px(Math.max(2, 7 * scale)) }}
    >
      {counted ? `+${count}` : null}
    </button>
  );
}

const CELL_SURFACE: Record<FleetCell["state"], string> = {
  running:
    "bg-[color-mix(in_srgb,var(--fleet-accent)_70%,var(--color-token-main-surface-primary))]",
  completed: "bg-token-foreground/10",
  failed: "bg-(--color-background-danger-solid)",
  stopped: "bg-token-foreground/[0.06]",
  queued: "bg-transparent ring-[0.5px] ring-token-foreground/25 ring-inset",
};

function FleetCellView({
  chat,
  squad,
  cell,
  size,
  scale,
}: {
  readonly chat: AgentsMapChat;
  readonly squad: FleetUnit;
  readonly cell: FleetCell;
  readonly size: number;
  readonly scale: number;
}) {
  const target = fleetTargetId({ sessionId: chat.sessionId, key: squad.key });
  return (
    <span
      data-fleet-target={target}
      data-fleet-cell={cell.state}
      aria-hidden="true"
      className={cn("absolute cursor-interaction", CELL_SURFACE[cell.state], styles.tile)}
      style={
        {
          left: px(cell.x * scale),
          top: px(cell.y * scale),
          width: px(size),
          height: px(size),
          borderRadius: px(Math.max(1, 3 * scale)),
          "--fleet-accent": fleetAccent(squad.row.agent),
        } as CSSProperties
      }
    />
  );
}

/** The bus: a faint comb, solid where it leads to live work, with a pulse travelling those routes. */
function FleetWires({
  formation,
  layout,
  scale,
  tier,
}: {
  readonly formation: FleetFormation;
  readonly layout: FleetFormationLayout;
  readonly scale: number;
  readonly tier: FleetTier;
}) {
  if (layout.solo) return null;
  const units = new Map([...walkFleetUnits(formation.units)].map((unit) => [unit.key, unit]));
  const live = segmentPath(layout.live, scale);
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute top-0 left-0 overflow-visible"
      width={layout.w * scale}
      height={layout.h * scale}
      fill="none"
    >
      <path
        d={segmentPath(layout.bus, scale)}
        className="stroke-token-foreground/10"
        strokeWidth={1}
      />
      {live ? (
        <>
          <path d={live} className="stroke-token-foreground/25" strokeWidth={1} />
          <path
            ref={onBeat}
            d={live}
            className={cn("stroke-token-foreground/80", styles.pulse)}
            strokeWidth={1.5}
            strokeLinecap="round"
          />
        </>
      ) : null}
      {tier === "pip"
        ? null
        : layout.stems.map((stem) => {
            const unit = units.get(stem.key);
            const stroke =
              stem.state === "running"
                ? fleetAccent(unit?.row.agent)
                : stem.state === "waiting"
                  ? "var(--color-text-warning)"
                  : stem.state === "failed"
                    ? "var(--color-text-danger)"
                    : undefined;
            return (
              <path
                key={stem.key}
                d={`M${stem.x * scale} ${stem.rail * scale}L${stem.x * scale} ${stem.tile * scale}`}
                strokeWidth={1}
                stroke={stroke}
                strokeOpacity={stroke ? 0.85 : undefined}
                className={stroke ? undefined : "stroke-token-foreground/15"}
              />
            );
          })}
      {tier === "pip"
        ? null
        : layout.squads.map((squad) => (
            <path
              key={`link:${squad.unit.key}`}
              d={`M${squad.link.x1 * scale} ${squad.link.y1 * scale}L${squad.link.x2 * scale} ${squad.link.y2 * scale}`}
              strokeWidth={1}
              stroke={
                isFleetWorkflowBusy(squad.unit) ? fleetAccent(squad.unit.row.agent) : undefined
              }
              className={isFleetWorkflowBusy(squad.unit) ? undefined : "stroke-token-foreground/15"}
            />
          ))}
    </svg>
  );
}

function selectedRect(layout: FleetFormationLayout, key: string | null | undefined): FleetRect {
  const tile =
    key === null || key === undefined
      ? undefined
      : layout.tiles.find((candidate) => candidate.kind === "unit" && candidate.unit.key === key);
  return tile?.rect ?? layout.lead;
}

/** The selection's corner brackets, just outside what they hold, so nothing inside moves. */
function FleetBrackets({
  rect,
  scale,
  attention,
}: {
  readonly rect: { x: number; y: number; w: number; h: number };
  readonly scale: number;
  readonly attention: boolean;
}) {
  const offset = rect.w * scale < 24 ? 3 : 4;
  const corner = cn(
    "absolute size-2 border-current",
    attention ? "text-(--color-text-warning)" : "text-token-foreground",
  );
  return (
    <span
      aria-hidden="true"
      data-fleet-selection=""
      className={cn("pointer-events-none absolute", styles.tile)}
      style={{
        left: px(rect.x * scale - offset),
        top: px(rect.y * scale - offset),
        width: px(rect.w * scale + offset * 2),
        height: px(rect.h * scale + offset * 2),
      }}
    >
      <span
        className={cn(corner, "top-0 left-0 rounded-tl-[3px] border-t-[1.5px] border-l-[1.5px]")}
      />
      <span
        className={cn(corner, "top-0 right-0 rounded-tr-[3px] border-t-[1.5px] border-r-[1.5px]")}
      />
      <span
        className={cn(corner, "bottom-0 left-0 rounded-bl-[3px] border-b-[1.5px] border-l-[1.5px]")}
      />
      <span
        className={cn(
          corner,
          "right-0 bottom-0 rounded-br-[3px] border-r-[1.5px] border-b-[1.5px]",
        )}
      />
    </span>
  );
}

/** The model most of a chat's direct subagents run on. */
function commonFleetModel(units: readonly FleetUnit[]): string | null {
  const counts = new Map<string, number>();
  for (const unit of units) {
    const model = unit.row.spawnModel ?? unit.row.agent?.model;
    if (model) counts.set(model, (counts.get(model) ?? 0) + 1);
  }
  let best: string | null = null;
  let most = 0;
  for (const [model, count] of counts)
    if (count > most) {
      best = model;
      most = count;
    }
  return best;
}

/** Words joined by a middle dot, or null when there are none. */
function joinedOrNull(parts: readonly (string | null | undefined)[]): string | null {
  const text = parts.filter(Boolean).join(" · ");
  return text === "" ? null : text;
}

/** Rings once when a chat starts waiting while the board watches; never for one that already waited. */
function useWaitingPing(state: AgentsMapChat["state"], eventful: boolean) {
  const previous = useRef(state);
  const [ping, setPing] = useState<number | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = state;
    if (eventful && state === "waiting" && before !== "waiting") setPing(Date.now());
  }, [state, eventful]);
  return {
    ping: state === "waiting" ? ping : null,
    endPing: (event: {
      readonly animationName: string;
      readonly target: EventTarget;
      readonly currentTarget: EventTarget;
    }) => {
      // The second ring ends last; then the rings leave.
      if (
        event.target !== event.currentTarget &&
        (event.target as HTMLElement).nextElementSibling === null
      )
        setPing(null);
    },
  };
}
