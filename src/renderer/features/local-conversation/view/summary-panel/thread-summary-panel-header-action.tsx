import { useIntl } from "@/lib/i18n";
import { useMemo } from "react";
import type {
  ThreadStageActions,
  ThreadSummaryPanelMode,
  ThreadSummaryPanelAutomationRow,
} from "../../thread-stage-types";
import {
  ThreadSummaryPanelPopover,
  threadSummaryBackgroundCount,
} from "./thread-floating-summary-panel";
import { useThreadSummaryContent } from "./thread-summary-content";
import { ThreadSummaryPanelToggle } from "./thread-summary-panel-toggle";

export interface ThreadSummaryPanelHeaderActionProps {
  activeThreadId: string | null;
  activeThreadIsManagedWorktree?: boolean;
  onPopoverOpenChange?: (open: boolean) => void;
  mode: ThreadSummaryPanelMode;
  pinnedOpen: boolean;
  onPinnedOpenToggle?: () => void;
  popoverOpen?: boolean;
  heartbeats?: readonly ThreadSummaryPanelAutomationRow[];
  actions?: Pick<
    ThreadStageActions,
    | "onOpenSummaryAutomation"
    | "onAddSummaryHeartbeat"
    | "onSetSummaryAutomationStatus"
    | "onOpenSubagentsPanel"
  >;
}

export function ThreadSummaryPanelHeaderAction({
  activeThreadId,
  activeThreadIsManagedWorktree = false,
  onPopoverOpenChange,
  mode,
  pinnedOpen,
  onPinnedOpenToggle,
  popoverOpen,
  heartbeats,
  actions,
}: ThreadSummaryPanelHeaderActionProps) {
  const intl = useIntl();
  // The conversation stage owns the summary; the popover presents that same content.
  const content = useThreadSummaryContent(activeThreadId);
  const contentProps = useMemo(
    () =>
      content && {
        ...content,
        activeThreadIsManagedWorktree:
          Boolean(content.activeThreadIsManagedWorktree) || activeThreadIsManagedWorktree,
        heartbeats: heartbeats ?? content.heartbeats,
        // Header actions close the popover before navigating away from it.
        actions: { ...content.actions, ...actions },
      },
    [actions, activeThreadIsManagedWorktree, content, heartbeats],
  );

  if (mode === "hidden") return null;
  if (mode === "popover") {
    if (!contentProps) return null;
    return (
      <ThreadSummaryPanelPopover
        {...contentProps}
        open={popoverOpen}
        onOpenChange={onPopoverOpenChange}
      />
    );
  }

  return (
    <ThreadSummaryPanelToggle
      label={intl.formatMessage({
        id: "conversation.threadSummaryPanelHeaderAction.pinnedSummary",
        defaultMessage: "Toggle pinned summary",
      })}
      backgroundCount={content ? threadSummaryBackgroundCount(content) : 0}
      pressed={pinnedOpen}
      onClick={onPinnedOpenToggle}
    />
  );
}
