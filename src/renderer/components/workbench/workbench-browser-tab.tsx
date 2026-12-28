import {
  BrowserPageActivityIcon,
  browserPageMuteAction,
  describeBrowserPageActivity,
} from "@/features/browser-sidebar/browser-page-activity";
import {
  BrowserTabFavicon,
  browserPageAwaitsAnswer,
} from "@/features/browser-sidebar/browser-tab-favicon";
import type { IntlShape } from "@/lib/i18n";
import {
  isBrowserPageUsingDevice,
  type BrowserSidebarTabSnapshot,
} from "../../../shared/browser-sidebar";
import type { AppShellTabContextMenuActionItem } from "./app-shell-tab-menu";
import type { AppShellTabItem, AppShellTabStatus } from "./app-shell-tabs";

/** What a Browser tab shows of its page, wherever its Scene presents it. */
export function browserTabChrome(
  {
    page,
    faviconUrl,
  }: {
    /** Absent while the tab has not opened its page in this window. */
    readonly page: BrowserSidebarTabSnapshot | undefined;
    /** The favicon the tab stored, for as long as no page has one. */
    readonly faviconUrl: string | undefined;
  },
  intl: IntlShape,
): Pick<AppShellTabItem, "iconElement" | "status"> & {
  readonly muteItem: AppShellTabContextMenuActionItem;
} {
  const muteAction = browserPageMuteAction(page, intl);
  return {
    iconElement: (
      <BrowserTabFavicon
        className="icon-xs"
        faviconUrl={page?.faviconUrl ?? faviconUrl}
        awaitsAnswer={browserPageAwaitsAnswer(page)}
        isLoading={page?.isLoading ?? false}
        isWaitingForResponse={page?.isWaitingForResponse ?? false}
      />
    ),
    status: page && browserTabStatus(page, muteAction, intl),
    muteItem: {
      id: "browser-mute",
      iconKey: page?.audioMuted ? "unmute" : "mute",
      disabled: !page,
      ...muteAction,
    },
  };
}

function browserTabStatus(
  page: BrowserSidebarTabSnapshot,
  muteAction: AppShellTabStatus["action"],
  intl: IntlShape,
): AppShellTabStatus | undefined {
  const label = describeBrowserPageActivity(page, intl);
  if (!label) return undefined;
  return {
    label,
    icon: <BrowserPageActivityIcon page={page} className="icon-2xs" />,
    // A red mark tells of the camera or microphone; muting the tab would not turn those off.
    action: isBrowserPageUsingDevice(page) ? undefined : muteAction,
  };
}
