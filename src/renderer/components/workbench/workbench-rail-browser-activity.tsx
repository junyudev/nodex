import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { CloseIcon } from "@/components/shared/icons";
import { MediaVolumeIcon, MediaVolumeMutedIcon } from "@/components/shared/icons/file-viewer-icons";
import { NodexButton, NodexIconButton } from "@/components/ui/button";
import { nodexMenuRowClassName, NodexMenuRowContent } from "@/components/ui/menu-row";
import { NodexPopover, NodexPopoverContent, NodexPopoverTrigger } from "@/components/ui/popover";
import { NodexTooltip } from "@/components/ui/tooltip";
import {
  BrowserPageActivityIcon,
  browserPageMuteAction,
  combineBrowserPageActivity,
  describeBrowserPageActivity,
  describeBrowserPageDevices,
} from "@/features/browser-sidebar/browser-page-activity";
import { useBrowserSidebarRendererState } from "@/features/browser-sidebar/browser-sidebar-renderer-state-store";
import {
  BrowserTabFavicon,
  browserPageAwaitsAnswer,
} from "@/features/browser-sidebar/browser-tab-favicon";
import { useIntl } from "@/lib/i18n";
import { projectDetailQueryOptions, projectSessionDetailQueryOptions } from "@/lib/query-options";
import { presentSessionTitle } from "@/lib/session-title-presentation";
import { cn } from "@/lib/utils";
import { browserTabFromPage } from "@/lib/workbench-browser-tabs";
import { presentWorkbenchPanelTabTitle } from "@/lib/workbench-panel-tab-title";
import {
  isBrowserPageOnAir,
  isBrowserPageUsingDevice,
  makeBrowserSidebarTabKey,
  type BrowserSidebarTabSnapshot,
} from "../../../shared/browser-sidebar";
import { commandTitleMessage } from "../../../shared/command-keybindings";
import { resolveWorkbenchBrowserOwner } from "../../../shared/workbench-scene";
import { WORKBENCH_RAIL_BUTTON_CLASS } from "./workbench-app-rail";

export interface WorkbenchRailBrowserActivityProps {
  /** Goes to the page, in the chat or Project it belongs to. */
  readonly onShowBrowserPage: (page: BrowserSidebarTabSnapshot) => void;
  readonly onCloseBrowserPage: (page: BrowserSidebarTabSnapshot) => void;
}

/** The pages on air out of sight: first those using a device, then the last ones looked at. */
function selectBackgroundPagesOnAir(
  tabs: readonly BrowserSidebarTabSnapshot[],
): readonly BrowserSidebarTabSnapshot[] {
  return tabs
    .filter((tab) => isBrowserPageOnAir(tab) && !tab.presented)
    .toSorted(
      (left, right) =>
        Number(isBrowserPageUsingDevice(right)) - Number(isBrowserPageUsingDevice(left)) ||
        (right.lastSelectedAt ?? 0) - (left.lastSelectedAt ?? 0),
    );
}

/**
 * Says that a page out of sight can be heard, or is using the camera or microphone, and lists such
 * pages with what stops them. The rail stays in view wherever the window goes, so a page left in
 * another chat never has to be hunted down.
 */
export function WorkbenchRailBrowserActivity({
  onShowBrowserPage,
  onCloseBrowserPage,
}: WorkbenchRailBrowserActivityProps) {
  const intl = useIntl();
  const { tabs } = useBrowserSidebarRendererState().state;
  const onAir = selectBackgroundPagesOnAir(tabs);
  // An open list keeps its pages in place, so one that was just muted can be turned back on.
  const [listedKeys, setListedKeys] = useState<readonly string[] | null>(null);
  const open = listedKeys !== null;
  const pages = open
    ? listedKeys.flatMap((key) => tabs.find((tab) => makeBrowserSidebarTabKey(tab) === key) ?? [])
    : onAir;
  const unlistedKeys = open
    ? onAir.map(makeBrowserSidebarTabKey).filter((key) => !listedKeys.includes(key))
    : [];
  if (unlistedKeys.length > 0) setListedKeys([...(listedKeys ?? []), ...unlistedKeys]);
  else if (open && pages.length === 0) setListedKeys(null);
  if (pages.length === 0) return null;

  const title = intl.formatMessage({
    id: "workbench.railBrowserActivity.title",
    defaultMessage: "Background tabs",
  });
  // Once everything listed is quiet, the button tells what became of it.
  const summarized = onAir.length > 0 ? onAir : pages;
  const activity = combineBrowserPageActivity(summarized);
  const activityLabel = describeBrowserPageActivity(activity, intl);
  const label = activityLabel
    ? intl.formatMessage(
        {
          id: "workbench.railBrowserActivity.summary",
          defaultMessage:
            "{count, plural, one {# background tab} other {# background tabs}}: {activity}",
        },
        { count: summarized.length, activity: activityLabel },
      )
    : title;
  return (
    <NodexPopover
      open={open}
      onOpenChange={(nextOpen) =>
        setListedKeys(nextOpen ? onAir.map(makeBrowserSidebarTabKey) : null)
      }
    >
      <NodexTooltip tooltipContent={label} side="right" disabled={open}>
        <NodexPopoverTrigger>
          <NodexButton
            variant="ghostSecondary"
            size="icon"
            aria-label={label}
            data-rail-browser-activity=""
            className={cn(
              WORKBENCH_RAIL_BUTTON_CLASS,
              "animate-in duration-200 fade-in-0 zoom-in-90 motion-reduce:animate-none",
            )}
          >
            <BrowserPageActivityIcon page={activity} className="size-5" />
          </NodexButton>
        </NodexPopoverTrigger>
      </NodexTooltip>
      <NodexPopoverContent
        aria-label={title}
        side="right"
        align="end"
        sideOffset={8}
        className="w-80"
      >
        <ul className="flex flex-col">
          {pages.map((page) => (
            <BackgroundPageRow
              key={makeBrowserSidebarTabKey(page)}
              page={page}
              onShow={() => {
                setListedKeys(null);
                onShowBrowserPage(page);
              }}
              onClose={() => onCloseBrowserPage(page)}
            />
          ))}
        </ul>
      </NodexPopoverContent>
    </NodexPopover>
  );
}

function BackgroundPageRow({
  page,
  onShow,
  onClose,
}: {
  readonly page: BrowserSidebarTabSnapshot;
  readonly onShow: () => void;
  readonly onClose: () => void;
}) {
  const intl = useIntl();
  const devices = describeBrowserPageDevices(page, intl);
  const ownerName = useBrowserPageOwnerName(page.browserConversationId);
  const mute = browserPageMuteAction(page, intl);
  const { titleSnapshot, config } = browserTabFromPage(page);
  return (
    <li
      data-background-page={page.browserTabId}
      className="group flex items-center rounded-xl pe-1 hover:bg-token-list-hover-background has-focus-visible:bg-token-list-hover-background"
    >
      <button
        type="button"
        className={cn(nodexMenuRowClassName, "min-w-0 flex-1 cursor-interaction")}
        onClick={onShow}
      >
        <NodexMenuRowContent
          alignStart
          wrap
          leading={
            <span className="flex h-lh items-center">
              <BrowserTabFavicon
                className="icon-xs"
                faviconUrl={page.faviconUrl}
                awaitsAnswer={browserPageAwaitsAnswer(page)}
                isLoading={page.isLoading}
                isWaitingForResponse={page.isWaitingForResponse}
              />
            </span>
          }
          trailing={
            devices ? (
              <NodexTooltip tooltipContent={devices}>
                <span
                  aria-hidden="true"
                  className="-me-2 flex size-6 items-center justify-center self-center"
                >
                  <BrowserPageActivityIcon page={page} className="size-4" />
                </span>
              </NodexTooltip>
            ) : null
          }
        >
          <span className="block truncate">
            {presentWorkbenchPanelTabTitle(
              { kind: "browser", config: { browserTabId: page.browserTabId, ...config } },
              titleSnapshot,
              intl,
            )}
          </span>
          <span className="block min-h-lh truncate text-xs text-token-description-foreground">
            {ownerName}
          </span>
          <span className="sr-only">{describeBrowserPageActivity(page, intl)}</span>
        </NodexMenuRowContent>
      </button>
      <NodexIconButton
        size="xs"
        icon={page.audioMuted ? MediaVolumeMutedIcon : MediaVolumeIcon}
        ariaLabel={mute.label}
        // A speaker at rest means sound; a silent page keeps its place and offers it on hover.
        className={cn(
          !page.audible &&
            !page.audioMuted &&
            "invisible group-hover:visible group-has-focus-visible:visible",
        )}
        onClick={mute.onSelect}
      />
      <NodexIconButton
        size="xs"
        icon={CloseIcon}
        ariaLabel={intl.formatMessage(commandTitleMessage({ id: "closeTab", title: "Close tab" }))}
        onClick={onClose}
      />
    </li>
  );
}

/** The chat or Project a page belongs to; nothing until its name is read. */
function useBrowserPageOwnerName(browserConversationId: string): string | null {
  const intl = useIntl();
  const owner = resolveWorkbenchBrowserOwner(browserConversationId);
  const sessionId = owner?.kind === "session" ? owner.sessionId : null;
  const projectId = owner?.kind === "project" ? owner.projectId : null;
  const session = useQuery({
    ...projectSessionDetailQueryOptions(sessionId ?? ""),
    enabled: sessionId !== null,
  });
  const project = useQuery({
    ...projectDetailQueryOptions(projectId ?? ""),
    enabled: projectId !== null,
  });
  if (session.data !== undefined) return presentSessionTitle(session.data, intl);
  return project.data?.name ?? null;
}
