import type { ReactNode } from "react";
import { useIntl } from "@/lib/i18n";
import { ChatWaitingIcon } from "@/components/shared/chat-waiting-icon";
import { ActivitySpinnerIcon, SnoozeIcon, EditIcon, WaitsForIcon } from "@/components/shared/icons";
import { sessionLiveIndicatorLabel, sideChatWorkingLabel } from "@/lib/session-execution";
import type { SidebarRowStatus } from "@/lib/sidebar-status";

const SLOT_CLASS = "relative flex size-5 shrink-0 items-center justify-center";
/** Resting glyphs are what the person left behind, so they stay quieter than any live status. */
const RESTING_SLOT_CLASS = `${SLOT_CLASS} text-token-description-foreground`;

/**
 * A count in the same slot as a status glyph. It centers, so short counts share the glyphs' axis;
 * a longer one grows toward the title.
 */
export function SidebarTrailingCount({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <span className="flex h-5 min-w-5 shrink-0 items-center justify-center text-xs text-token-description-foreground tabular-nums">
      <span aria-label={label}>{children}</span>
    </span>
  );
}

/** The glyph that fills a sidebar row's 20px trailing status slot. */
export function SidebarStatusIndicator({
  status,
  label,
}: {
  status: SidebarRowStatus;
  /** Names the glyph when nothing else describes it, such as on a collapsed group. */
  label?: string;
}) {
  const intl = useIntl();
  switch (status) {
    case "running":
      return (
        <span
          role="status"
          aria-label={sessionLiveIndicatorLabel("running", intl)}
          className={`${SLOT_CLASS} text-token-foreground/70`}
          data-sidebar-status="running"
        >
          <ActivitySpinnerIcon className="icon-xs shrink-0" animationDurationMs={2_000} />
        </span>
      );
    // Work the chat is not doing in front of its person: its own background work, or a side chat.
    case "background":
    case "sideChat":
      return (
        <span
          role="img"
          aria-label={
            status === "sideChat"
              ? sideChatWorkingLabel(intl)
              : sessionLiveIndicatorLabel("background", intl)
          }
          className={`${SLOT_CLASS} text-token-description-foreground/70`}
          data-sidebar-status={status}
        >
          <ActivitySpinnerIcon className="icon-xs shrink-0" animationDurationMs={5_000} />
        </span>
      );
    // Work in progress with nothing running: Nodex holds a Wait it will wake the chat from.
    case "waiting":
      return (
        <span
          role="img"
          aria-label={
            label ??
            intl.formatMessage({
              id: "workbench.sidebarStatusIndicator.waiting",
              defaultMessage: "Waiting",
            })
          }
          className={`${SLOT_CLASS} text-token-description-foreground/80`}
          data-sidebar-status="waiting"
        >
          <WaitsForIcon className="icon-2xs" />
        </span>
      );
    case "attention":
      return (
        <span
          {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
          className={SLOT_CLASS}
          data-sidebar-status="attention"
        >
          <ChatWaitingIcon />
        </span>
      );
    case "unread":
      return (
        <span
          {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
          className={SLOT_CLASS}
          data-sidebar-status="unread"
        >
          <span className="icon-xs relative scale-50">
            <span className="absolute inset-0 rounded-full bg-info-solid" />
          </span>
        </span>
      );
    case "woke":
      return (
        <span
          role="img"
          aria-label={
            label ??
            intl.formatMessage({
              id: "workbench.sidebarStatusIndicator.woke",
              defaultMessage: "Back from snooze",
            })
          }
          className={`${SLOT_CLASS} text-token-charts-blue`}
          data-sidebar-status="woke"
        >
          <SnoozeIcon className="icon-2xs" />
        </span>
      );
    case "draft":
      return (
        <span aria-hidden="true" className={RESTING_SLOT_CLASS} data-sidebar-status="draft">
          {/* The pencil's wider viewBox draws it smaller; 16px matches the alarm clock's weight. */}
          <EditIcon className="icon-xs" />
        </span>
      );
    case "snoozed":
      return (
        <span aria-hidden="true" className={RESTING_SLOT_CLASS} data-sidebar-status="snoozed">
          <SnoozeIcon className="icon-2xs" />
        </span>
      );
  }
}
