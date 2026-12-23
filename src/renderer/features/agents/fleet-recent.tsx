import { FormattedMessage, useIntl } from "@/lib/i18n";
import { useQuery } from "@tanstack/react-query";
import { useState, type RefObject } from "react";
import { NodexPopover, NodexPopoverContent, NodexPopoverTrigger } from "@/components/ui/popover";
import { NodexTooltip } from "@/components/ui/tooltip";
import { formatCompactRelativeTime } from "@/lib/compact-relative-time";
import { conversationIdentityQueryOptions } from "@/lib/conversation-identity";
import { cn } from "@/lib/utils";
import { AGENTS_MAP_MAX_RECENT_LIMIT, type AgentsMapChat } from "../../../shared/agents-map";
import type { Project } from "../../../shared/types";
import { InboxProjectLabel } from "../inbox/inbox-project-label";
import { useAgentIdentity } from "../local-conversation/view/shared/agent-identity";
import { HarnessMark } from "../local-conversation/view/subagents-panel/delegation-map";
import { agentsChatSettledAtMs, agentsChatStatus } from "./agents-chat-status";

type OpenChat = (chat: { readonly sessionId: string; readonly rootThreadId: string }) => void;

export interface FleetRecentDockProps {
  readonly recent: readonly AgentsMapChat[];
  readonly hasMore: boolean;
  readonly recentLimit: number;
  readonly onShowMore: () => void;
  readonly showProjects: boolean;
  readonly projectOf: (
    projectId: string | null,
  ) => Pick<Project, "id" | "name" | "appearance"> | null;
  readonly nowMs: number;
  readonly onOpenChat: OpenChat;
  /** The newest place in the dock, where a finished formation folds to. */
  readonly anchorRef: RefObject<HTMLDivElement | null>;
}

/**
 * Chats whose work ended in the last day, along the board's lower edge, newest first. Each opens
 * its chat; Show all lists them with how and when they ended.
 */
export function FleetRecentDock({
  recent,
  hasMore,
  recentLimit,
  onShowMore,
  showProjects,
  projectOf,
  nowMs,
  onOpenChat,
  anchorRef,
}: FleetRecentDockProps) {
  const intl = useIntl();
  const unread = recent.filter((chat) => chat.unread).length;
  return (
    <footer
      className="@container flex h-8 shrink-0 items-center gap-2 border-t-[0.5px] border-token-border px-3 text-xs text-token-text-tertiary"
      data-agents-section="recent"
    >
      <span className="flex shrink-0 items-baseline gap-1 text-token-text-secondary">
        {intl.formatMessage({ id: "agents.agentsSurface.recent", defaultMessage: "Recent" })}
        <span className="text-token-text-tertiary tabular-nums">{recent.length}</span>
      </span>
      <div
        ref={anchorRef}
        className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden [mask-image:linear-gradient(90deg,#000_85%,transparent)] @max-[32rem]:hidden"
      >
        {recent.map((chat) => (
          <FleetRecentMark key={chat.sessionId} chat={chat} nowMs={nowMs} onOpenChat={onOpenChat} />
        ))}
      </div>
      <span className="hidden min-w-0 flex-1 truncate @max-[32rem]:block">
        {unread > 0
          ? intl.formatMessage(
              {
                id: "agents.fleet.recentUnread",
                defaultMessage: "{count, plural, one {# unread} other {# unread}}",
              },
              { count: unread },
            )
          : null}
      </span>
      {recent.length > 0 ? (
        <FleetRecentList
          recent={recent}
          hasMore={hasMore}
          recentLimit={recentLimit}
          onShowMore={onShowMore}
          showProjects={showProjects}
          projectOf={projectOf}
          nowMs={nowMs}
          onOpenChat={onOpenChat}
        />
      ) : null}
    </footer>
  );
}

function FleetRecentMark({
  chat,
  nowMs,
  onOpenChat,
}: {
  readonly chat: AgentsMapChat;
  readonly nowMs: number;
  readonly onOpenChat: OpenChat;
}) {
  const intl = useIntl();
  const conversation = useQuery(conversationIdentityQueryOptions(chat.rootThreadId)).data ?? null;
  const agentBinding = chat.agent ?? conversation?.agent;
  const identity = useAgentIdentity(agentBinding);
  const settledAtMs = agentsChatSettledAtMs(chat);
  const ending = chat.outcome === "completed" ? null : agentsChatStatus(chat, nowMs, intl);
  return (
    <NodexTooltip tooltipContent={markTooltip(conversation?.title, ending?.text)} side="top">
      <button
        type="button"
        onClick={() => onOpenChat({ sessionId: chat.sessionId, rootThreadId: chat.rootThreadId })}
        data-agents-recent-chat={chat.sessionId}
        className={cn(
          "relative flex h-[22px] max-w-44 shrink-0 cursor-interaction items-center gap-1.5 rounded-md pr-2 pl-1.5 ring-[0.5px] ring-token-border ring-inset hover:bg-token-foreground/5 hover:text-token-foreground",
          ending?.tone === "failed" && "ring-(--color-text-danger)/50",
        )}
      >
        <span className="flex opacity-60 grayscale">
          <HarnessMark agent={agentBinding} identity={identity} />
        </span>
        <span className="min-w-0 truncate">{conversation?.title}</span>
        {settledAtMs === null ? null : (
          <span className="shrink-0 text-token-text-tertiary/80 tabular-nums">
            {formatCompactRelativeTime(settledAtMs, nowMs)}
          </span>
        )}
        {chat.unread ? (
          <span
            className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-info-solid"
            aria-label={intl.formatMessage({
              id: "workbench.sessionChatTabIcon.unread",
              defaultMessage: "Unread",
            })}
          />
        ) : null}
      </button>
    </NodexTooltip>
  );
}

function FleetRecentList({
  recent,
  hasMore,
  recentLimit,
  onShowMore,
  showProjects,
  projectOf,
  nowMs,
  onOpenChat,
}: Omit<FleetRecentDockProps, "anchorRef">) {
  const [open, setOpen] = useState(false);
  return (
    <NodexPopover open={open} onOpenChange={setOpen}>
      <NodexPopoverTrigger>
        <button
          type="button"
          className="shrink-0 cursor-interaction rounded-md px-1.5 py-0.5 hover:bg-token-foreground/5 hover:text-token-foreground"
        >
          <FormattedMessage id="agents.fleet.showAllRecent" defaultMessage="Show all" />
        </button>
      </NodexPopoverTrigger>
      <NodexPopoverContent
        side="top"
        align="end"
        className="flex max-h-[min(28rem,70vh)] w-[min(30rem,90vw)] flex-col overflow-y-auto p-1"
      >
        <ol className="flex flex-col">
          {recent.map((chat) => (
            <li key={chat.sessionId}>
              <AgentsRecentRow
                chat={chat}
                project={showProjects ? projectOf(chat.projectId) : null}
                nowMs={nowMs}
                onOpenChat={(target) => {
                  setOpen(false);
                  onOpenChat(target);
                }}
              />
            </li>
          ))}
        </ol>
        {hasMore && recentLimit < AGENTS_MAP_MAX_RECENT_LIMIT ? (
          <button
            type="button"
            className="self-start cursor-interaction rounded-md px-2 py-1 text-xs text-token-text-secondary hover:text-token-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
            onClick={onShowMore}
          >
            <FormattedMessage
              id="conversation.subagentsPanel.showMore"
              defaultMessage="Show more"
            />
          </button>
        ) : null}
      </NodexPopoverContent>
    </NodexPopover>
  );
}

/** A chat whose work ended lately: its Agent, its title, and how and when it ended. */
function AgentsRecentRow({
  chat,
  project,
  nowMs,
  onOpenChat,
}: {
  readonly chat: AgentsMapChat;
  readonly project: Pick<Project, "id" | "name" | "appearance"> | null;
  readonly nowMs: number;
  readonly onOpenChat: OpenChat;
}) {
  const intl = useIntl();
  const conversation = useQuery(conversationIdentityQueryOptions(chat.rootThreadId)).data ?? null;
  const agentBinding = chat.agent ?? conversation?.agent;
  const agent = useAgentIdentity(agentBinding);
  const settledAtMs = agentsChatSettledAtMs(chat);
  const ending = chat.outcome === "completed" ? null : agentsChatStatus(chat, nowMs, intl);
  return (
    <button
      type="button"
      onClick={() => onOpenChat({ sessionId: chat.sessionId, rootThreadId: chat.rootThreadId })}
      className="flex h-8 w-full min-w-0 cursor-interaction items-center gap-1.5 rounded-md px-2 text-left text-xs text-token-text-tertiary hover:bg-token-foreground/5 focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      <HarnessMark agent={agentBinding} identity={agent} />
      <span className="min-w-0 truncate text-sm text-token-foreground">{conversation?.title}</span>
      {chat.unread ? (
        <span
          className="size-1.5 shrink-0 rounded-full bg-info-solid"
          aria-label={intl.formatMessage({
            id: "workbench.sessionChatTabIcon.unread",
            defaultMessage: "Unread",
          })}
        />
      ) : null}
      <span className="ml-auto flex shrink-0 items-center gap-3 pl-3 tabular-nums">
        {chat.subagentCount.total > 0 ? (
          <span>
            <FormattedMessage
              id="agents.agentsSurface.subagentCount"
              defaultMessage="{count, plural, one {# subagent} other {# subagents}}"
              values={{ count: chat.subagentCount.total }}
            />
          </span>
        ) : null}
        {project ? <InboxProjectLabel project={project} /> : null}
        <span className={cn(ending?.tone === "failed" && "text-danger")}>
          {[
            ending?.text,
            settledAtMs === null ? null : formatCompactRelativeTime(settledAtMs, nowMs),
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
    </button>
  );
}

/** A mark's tooltip: its chat's title and how it ended when that was not a clean finish. */
function markTooltip(title: string | undefined, ending: string | undefined): string | null {
  const text = [title, ending].filter(Boolean).join(" · ");
  return text === "" ? null : text;
}
