import type { ComponentType } from "react";
import { ChatWaitingIcon } from "@/components/shared/chat-waiting-icon";
import { ActivitySpinnerIcon, ChatIcon } from "@/components/shared/icons";
import { getIntl, type IntlShape } from "@/lib/i18n";
import { sessionLiveIndicatorLabel, sideChatWorkingLabel } from "@/lib/session-execution";
import type { SidebarRowLiveStatus } from "@/lib/sidebar-status";
import { cn } from "@/lib/utils";

export function chatStatusLabel(status: SidebarRowLiveStatus, intl: IntlShape = getIntl()): string {
  if (status === "unread")
    return intl.formatMessage({
      id: "workbench.chatStatusIcon.unread",
      defaultMessage: "Unread",
    });
  if (status === "sideChat") return sideChatWorkingLabel(intl);
  return sessionLiveIndicatorLabel(status === "attention" ? "waiting" : status, intl);
}

/**
 * A chat's icon carrying its live status, as its sidebar row does: a spinner while it works
 * (quieter for background or side chat work), a question bubble while it waits on its person, and
 * a dot on its own icon for an unread answer. The Chat tab's bubble and a side chat's tab and
 * summary row share it.
 */
export function ChatStatusIcon({
  status,
  icon: Icon = ChatIcon,
  className = "icon-xs",
}: {
  readonly status: SidebarRowLiveStatus | null;
  readonly icon?: ComponentType<{ className?: string }>;
  readonly className?: string;
}) {
  if (status === "running" || status === "background" || status === "sideChat") {
    return (
      <span data-chat-status={status} className="flex">
        <ActivitySpinnerIcon
          className={cn(
            className,
            "shrink-0",
            status === "running"
              ? "text-token-foreground/70"
              : "text-token-description-foreground/70",
          )}
          animationDurationMs={status === "running" ? 2_000 : 5_000}
        />
      </span>
    );
  }
  if (status === "attention") {
    return (
      <span data-chat-status={status} className="flex">
        <ChatWaitingIcon className={className} />
      </span>
    );
  }
  return (
    <span data-chat-status={status ?? undefined} className="relative flex">
      <Icon className={cn(className, "shrink-0")} />
      {status ? (
        <span className="absolute -end-0.5 -top-0.5 size-1.5 rounded-full bg-info-solid" />
      ) : null}
    </span>
  );
}
