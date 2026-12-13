import { useQuery } from "@tanstack/react-query";
import { SidePanelSideChatIcon } from "@/components/shared/icons";
import { useAgentRuntimeSessionStatus } from "@/lib/agent-runtime-session-activity";
import { projectSessionDetailQueryOptions } from "@/lib/query-options";
import { resolveSideChatStatus } from "@/lib/sidebar-status";
import { ChatStatusIcon } from "@/components/shared/chat-status-icon";

/**
 * A side chat's tab carries its own status: the question it asks its person, its work, and an
 * unread reply. Its source chat's row shows the same facts, so the row leads to the tab.
 */
export function SideChatTabIcon({ sessionId }: { readonly sessionId: string | null }) {
  const status = useAgentRuntimeSessionStatus(sessionId);
  const unread = useQuery({
    ...projectSessionDetailQueryOptions(sessionId ?? ""),
    enabled: sessionId !== null,
    select: (session) => session?.unread === true,
  }).data;
  return (
    <ChatStatusIcon
      status={resolveSideChatStatus(status, unread === true)}
      icon={SidePanelSideChatIcon}
    />
  );
}
