import type {
  BrowserPageLifecycleState,
  BrowserSidebarTabIdentity,
} from "../../shared/browser-sidebar";

export const MAX_LIVE_DETACHED_BROWSER_PAGES_PER_WINDOW = 32;
export const RECENTLY_SELECTED_BROWSER_PAGE_PROTECTION_MS = 30 * 60_000;

export interface BrowserTabBudgetEntry extends BrowserSidebarTabIdentity {
  activeDownload: boolean;
  browserUseActive: boolean;
  captureActive: boolean;
  isLoading: boolean;
  lastSelectedAt: number;
  lifecycleState: BrowserPageLifecycleState;
  mediaActive: boolean;
  onAir: boolean;
  presented: boolean;
  /** Its chat is archived, so nobody is coming back to the page until the chat returns. */
  retired: boolean;
  updatedAt: number;
}

export interface BrowserTabBudgetOptions {
  maxLiveDetachedPages?: number;
  now?: number;
  recentProtectionMs?: number;
}

function isLiveDetached(entry: BrowserTabBudgetEntry): boolean {
  return entry.lifecycleState === "live-detached";
}

/** On screen, or doing work for someone that suspending the page would cut short. */
function isInUse(entry: BrowserTabBudgetEntry): boolean {
  return entry.presented || entry.browserUseActive || entry.captureActive || entry.activeDownload;
}

function isProtected(
  entry: BrowserTabBudgetEntry,
  now: number,
  recentProtectionMs: number,
): boolean {
  if (isInUse(entry)) return true;
  if (entry.onAir || entry.mediaActive) return true;
  if (entry.isLoading || entry.lifecycleState === "restoring") return true;
  return now - entry.lastSelectedAt <= recentProtectionMs;
}

/**
 * Every retired page that is not in use, then the least recently selected unprotected pages over
 * the limit.
 */
export function selectBrowserTabsToSuspend(
  entries: readonly BrowserTabBudgetEntry[],
  options: BrowserTabBudgetOptions = {},
): BrowserTabBudgetEntry[] {
  const maxLiveDetachedPages =
    options.maxLiveDetachedPages ?? MAX_LIVE_DETACHED_BROWSER_PAGES_PER_WINDOW;
  const recentProtectionMs =
    options.recentProtectionMs ?? RECENTLY_SELECTED_BROWSER_PAGE_PROTECTION_MS;
  const now = options.now ?? Date.now();
  const liveDetached = entries.filter(isLiveDetached);
  const retired = liveDetached.filter((entry) => entry.retired && !isInUse(entry));
  const kept = liveDetached.filter((entry) => !retired.includes(entry));
  const overflow = Math.max(0, kept.length - maxLiveDetachedPages);

  return [
    ...retired,
    ...kept
      .filter((entry) => !isProtected(entry, now, recentProtectionMs))
      .sort(
        (left, right) =>
          left.lastSelectedAt - right.lastSelectedAt ||
          left.updatedAt - right.updatedAt ||
          left.browserTabId.localeCompare(right.browserTabId),
      )
      .slice(0, overflow),
  ];
}
