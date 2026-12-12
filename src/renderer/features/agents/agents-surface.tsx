import { FormattedMessage, useIntl } from "@/lib/i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChatWaitingIcon } from "@/components/shared/chat-waiting-icon";
import { ActivitySpinnerIcon, AerialViewIcon, ProjectFolderIcon } from "@/components/shared/icons";
import {
  NodexDropdownButtonTrigger,
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSelectedIcon,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import { SURFACE_TOOLBAR_ROW_CLASS } from "@/components/workbench/surface-toolbar";
import { ProjectMarker } from "@/components/workbench/project-marker";
import { useProjects } from "@/lib/use-projects";
import { cn } from "@/lib/utils";
import {
  AGENTS_MAP_MAX_RECENT_LIMIT,
  AGENTS_MAP_RECENT_PAGE,
  type AgentsMapScope,
} from "../../../shared/agents-map";
import type { Project } from "../../../shared/types";
import type { ThreadStageActions } from "../local-conversation/thread-stage-types";
import { agentsClockIntervalMs } from "./agents-chat-status";
import { useAgentsMap, useAgentsMapPulse } from "./agents-map-source";
import { FleetBoard } from "./fleet-board";
import { FleetRecentDock } from "./fleet-recent";

export interface AgentsSurfaceProps {
  /** Which chats the view shows; the tab keeps it. */
  readonly scope: AgentsMapScope;
  readonly onScopeChange: (scope: AgentsMapScope) => void;
  /**
   * Opens a chat from its lead card. A Project Scene shows it in its Agent Dock and keeps the
   * view in place; elsewhere the window goes to the chat.
   */
  readonly onOpenChat: (chat: {
    readonly sessionId: string;
    readonly rootThreadId: string;
  }) => void;
  /** Opens a subagent where it lives, beside its chat. */
  readonly onOpenThread: ThreadStageActions["onOpenThread"];
  /** Whether the tab is showing; a hidden view stops following live work. */
  readonly visible: boolean;
}

/**
 * Every chat in scope with its work tree, on one board that always fits the tab. Chats keep the
 * order their work started in, so a chat holds its place while its state changes; chats that
 * finished in the last day line the board's lower edge.
 */
export function AgentsSurface({
  scope,
  onScopeChange,
  onOpenChat,
  onOpenThread,
  visible,
}: AgentsSurfaceProps) {
  const [recentLimit, setRecentLimit] = useState(AGENTS_MAP_RECENT_PAGE);
  const { snapshot, error, retry } = useAgentsMap({ scope, recentLimit, enabled: visible });
  const { projects } = useProjects();
  const projectOf = (projectId: string | null) =>
    projectId === null ? null : (projects.find((project) => project.id === projectId) ?? null);
  const nowMs = useAgentsClock(visible ? agentsClockIntervalMs(snapshot) : null);
  const dockAnchor = useRef<HTMLDivElement>(null);
  const active = snapshot?.active ?? [];
  const recent = snapshot?.recent ?? [];
  const picker = (
    <AgentsScopePicker
      scope={scope}
      projects={projects.filter((project) => project.lifecycle !== "archived")}
      onScopeChange={onScopeChange}
    />
  );
  const retryButton = (
    <button
      type="button"
      className="shrink-0 cursor-interaction rounded-md px-1 text-token-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
      onClick={retry}
    >
      <FormattedMessage id="agents.agentsSurface.retry" defaultMessage="Retry" />
    </button>
  );
  // A failed refresh keeps the board it already had and says so beside the readout.
  const staleNotice =
    error && snapshot ? (
      <span
        role="alert"
        className="flex min-w-0 shrink items-center gap-2 text-xs text-token-text-secondary"
      >
        <span className="min-w-0 truncate">{error}</span>
        {retryButton}
      </span>
    ) : null;
  const toolbar = (readout: ReactNode) => (
    <header className={cn(SURFACE_TOOLBAR_ROW_CLASS, "shrink-0 gap-4")}>
      {picker}
      {readout}
      {staleNotice}
    </header>
  );
  const status = !snapshot ? (
    error ? (
      <div
        role="alert"
        className="flex items-center gap-2 px-4 pt-2 text-sm text-token-text-secondary"
      >
        <span className="min-w-0 flex-1">{error}</span>
        {retryButton}
      </div>
    ) : (
      <p role="status" className="px-4 pt-2 text-sm text-token-text-tertiary">
        <FormattedMessage id="agents.agentsSurface.loading" defaultMessage="Loading chats…" />
      </p>
    )
  ) : null;
  if (status || (active.length === 0 && recent.length === 0))
    return (
      <div className="flex size-full min-h-0 flex-col" data-agents-surface="">
        {toolbar(null)}
        {status ?? <AgentsEmptyState />}
      </div>
    );
  return (
    <div className="flex size-full min-h-0 flex-col" data-agents-surface="">
      <FleetBoard
        key={scope.projectId ?? "all"}
        chats={active}
        showProjects={scope.projectId === null}
        projectOf={projectOf}
        nowMs={nowMs}
        visible={visible}
        complete={snapshot?.complete ?? true}
        toolbar={toolbar}
        dockAnchor={() => dockAnchor.current}
        onOpenChat={onOpenChat}
        onOpenThread={onOpenThread}
        footer={
          <FleetRecentDock
            recent={recent}
            hasMore={snapshot?.hasMoreRecent ?? false}
            recentLimit={recentLimit}
            onShowMore={() =>
              setRecentLimit((limit) =>
                Math.min(limit + AGENTS_MAP_RECENT_PAGE, AGENTS_MAP_MAX_RECENT_LIMIT),
              )
            }
            showProjects={scope.projectId === null}
            projectOf={projectOf}
            nowMs={nowMs}
            onOpenChat={onOpenChat}
            anchorRef={dockAnchor}
          />
        }
      />
    </div>
  );
}

/** The tab's clock, ticking at the cadence what it shows needs, and only while in sight. */
function useAgentsClock(intervalMs: number | null): number {
  const [nowMs, setNowMs] = useState(Date.now);
  useEffect(() => {
    if (intervalMs === null) return;
    const interval = window.setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => window.clearInterval(interval);
  }, [intervalMs]);
  return nowMs;
}

function AgentsEmptyState() {
  return (
    <div className="flex flex-col items-center gap-2 px-6 pt-24 text-center">
      <AerialViewIcon className="icon-md text-token-text-tertiary" />
      <p className="text-sm font-medium text-token-foreground">
        <FormattedMessage
          id="agents.agentsSurface.emptyTitle"
          defaultMessage="No Agent is working"
        />
      </p>
      <p className="max-w-80 text-sm text-token-text-tertiary">
        <FormattedMessage
          id="agents.agentsSurface.emptyDescription"
          defaultMessage="Chats appear here while their Agents work, each with the subagents it delegates to."
        />
      </p>
    </div>
  );
}

/** Chooses one Project's chats, or every Project's together with chats that belong to none. */
function AgentsScopePicker({
  scope,
  projects,
  onScopeChange,
}: {
  readonly scope: AgentsMapScope;
  readonly projects: readonly Project[];
  readonly onScopeChange: (scope: AgentsMapScope) => void;
}) {
  const intl = useIntl();
  const selected = projects.find((project) => project.id === scope.projectId) ?? null;
  const allProjects = intl.formatMessage({
    id: "agents.agentsScopePicker.allProjects",
    defaultMessage: "All Projects",
  });
  const untitled = intl.formatMessage({
    id: "inbox.inboxProjectLabel.untitled",
    defaultMessage: "Untitled",
  });
  return (
    <NodexDropdownMenu
      align="start"
      contentWidth="menuWide"
      contentMaxHeight="list"
      triggerButton={
        <NodexDropdownButtonTrigger
          chrome="transparent"
          size="sm"
          aria-label={intl.formatMessage({
            id: "agents.agentsScopePicker.label",
            defaultMessage: "Show chats in",
          })}
          leadingVisual={
            selected ? (
              <ProjectMarker
                appearance={selected.appearance}
                fallbackIcon={<ProjectFolderIcon />}
                className="size-4 [&>svg]:size-3.5"
              />
            ) : undefined
          }
        >
          <span className="truncate font-medium">
            {selected ? selected.name.trim() || untitled : allProjects}
          </span>
        </NodexDropdownButtonTrigger>
      }
    >
      <NodexDropdownItem
        onSelect={() => onScopeChange({ projectId: null })}
        rightSlot={scope.projectId === null ? <NodexDropdownSelectedIcon /> : undefined}
      >
        {allProjects}
      </NodexDropdownItem>
      {projects.length > 0 ? <NodexDropdownSeparator /> : null}
      {projects.map((project) => (
        <NodexDropdownItem
          key={project.id}
          onSelect={() => onScopeChange({ projectId: project.id })}
          leftSlot={
            <ProjectMarker
              appearance={project.appearance}
              fallbackIcon={<ProjectFolderIcon />}
              className="size-4 [&>svg]:size-3.5"
            />
          }
          rightSlot={project.id === scope.projectId ? <NodexDropdownSelectedIcon /> : undefined}
        >
          {project.name.trim() || untitled}
        </NodexDropdownItem>
      ))}
    </NodexDropdownMenu>
  );
}

/**
 * Aerial view's tab glyph. Like a chat's own tab, it says how work in scope stands: a question
 * bubble while a chat waits on its person, a spinner while any works, the map's glyph otherwise.
 */
export function AgentsTabIcon({
  scope,
  className,
}: {
  readonly scope: AgentsMapScope;
  readonly className?: string;
}) {
  const pulse = useAgentsMapPulse(scope);
  if (pulse === "waiting")
    return (
      <span data-agents-tab-status={pulse} className={cn("flex", className)}>
        <ChatWaitingIcon className="icon-xs" />
      </span>
    );
  if (pulse === "working")
    return (
      <span data-agents-tab-status={pulse} className={cn("flex", className)}>
        <ActivitySpinnerIcon
          className="icon-xs shrink-0 text-token-foreground/70"
          animationDurationMs={2_000}
        />
      </span>
    );
  return (
    <span data-agents-tab-status={pulse} className={cn("flex", className)}>
      <AerialViewIcon className="icon-xs" />
    </span>
  );
}
