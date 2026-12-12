import { useIntl } from "@/lib/i18n";
import { ChatActionsIcon } from "@/components/shared/icons";
import { NodexDropdownMenu } from "@/components/ui/dropdown";
import { ViewerButton } from "@/components/ui/viewer-header";
import {
  AppShellTabMenuDropdownItems,
  useAppShellTabMenuItems,
} from "@/components/workbench/app-shell-tab-menu";
import {
  ThreadSummaryPanelPopover,
  type ThreadSummaryPanelContentProps,
} from "./summary-panel/thread-floating-summary-panel";
import { ThreadSummaryToggleDensityContext } from "./summary-panel/thread-summary-panel-toggle";

/**
 * A side chat's actions, floating over the top of its transcript: its own summary once the
 * conversation exists, and its tab's actions as the More menu.
 */
export function SideChatStageActions({
  summary,
}: {
  readonly summary: ThreadSummaryPanelContentProps | null;
}) {
  const intl = useIntl();
  const menuItems = useAppShellTabMenuItems();
  if (!summary && !menuItems) return null;
  const moreLabel = intl.formatMessage({
    id: "conversation.sideChatStageActions.chatActions",
    defaultMessage: "Chat actions",
  });
  // The layer spans the side chat, so its summary opens within the side chat's own bounds.
  return (
    <div data-thread-summary-pane="" className="pointer-events-none absolute inset-0 z-30">
      <div
        data-thread-summary-anchor=""
        data-viewer-density="compact"
        className="absolute end-2 top-2 flex items-center gap-1.5 *:pointer-events-auto"
      >
        {summary ? (
          <ThreadSummaryToggleDensityContext value="floating">
            <ThreadSummaryPanelPopover {...summary} />
          </ThreadSummaryToggleDensityContext>
        ) : null}
        {menuItems ? (
          <NodexDropdownMenu
            align="end"
            sideOffset={8}
            contentWidth="menu"
            triggerTooltipContent={moreLabel}
            triggerTooltipSide="bottom"
            triggerButton={
              <ViewerButton uniform aria-label={moreLabel}>
                <ChatActionsIcon />
              </ViewerButton>
            }
          >
            <AppShellTabMenuDropdownItems items={menuItems} />
          </NodexDropdownMenu>
        ) : null}
      </div>
    </div>
  );
}
