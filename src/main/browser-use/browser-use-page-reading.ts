import { z } from "zod";
import type { BrowserSidebarTabSnapshot } from "../../shared/browser-sidebar";
import { isBlankBrowserUrl, resolveBrowserTabTitle } from "../../shared/browser-url";
import type { BrowserWebContentsLike } from "../platform/electron/BrowserElectronPlatform";

const MAX_TEXT_LENGTH = 50_000;
const MAX_TITLE_LENGTH = 4_096;
const READ_TIMEOUT_MS = 5_000;

const BrowserPageReadingSchema = z.object({
  text: z.string().max(MAX_TEXT_LENGTH),
  title: z.string().max(MAX_TITLE_LENGTH),
  truncated: z.boolean(),
  url: z.string().min(1),
});

export type BrowserPageReading = z.infer<typeof BrowserPageReadingSchema>;

const READ_PAGE_SCRIPT = `(() => {
  const root = document.body ?? document.documentElement;
  const text = root?.innerText ?? root?.textContent ?? "";
  return {
    text: text.slice(0, ${MAX_TEXT_LENGTH}),
    title: document.title.slice(0, ${MAX_TITLE_LENGTH}),
    truncated: text.length > ${MAX_TEXT_LENGTH},
    url: location.href,
  };
})()`;

/** The page a tab is on, whatever address it is on its way to. */
export function readCommittedPageUrl(
  tab: BrowserSidebarTabSnapshot | null,
  contents: BrowserWebContentsLike | null,
): string {
  const history = contents?.navigationHistory;
  const entry = history?.getEntryAtIndex(history.getActiveIndex());
  return entry?.url || tab?.url || "about:blank";
}

/**
 * What an open tab shows now, as its person sees it. Reading leaves the page alone: it takes no
 * control, opens no debugger session and loads nothing.
 */
export async function readBrowserPage(
  tab: BrowserSidebarTabSnapshot,
  contents: BrowserWebContentsLike | null,
  deadline: (
    task: () => Promise<unknown>,
    timeoutMs: number,
    timeoutMessage: string,
  ) => Promise<unknown>,
): Promise<BrowserPageReading> {
  const url = readCommittedPageUrl(tab, contents);
  const title = resolveBrowserTabTitle(url, tab.title).slice(0, MAX_TITLE_LENGTH);
  if (tab.failure) {
    return {
      text: `This page could not be loaded: ${tab.errorMessage ?? tab.failure.kind}`,
      title,
      truncated: false,
      url: tab.failure.failedUrl,
    };
  }
  if (tab.pageDialog) {
    throw new Error("This page is waiting for an answer to its dialog, so it cannot be read now.");
  }
  const frame = contents?.mainFrame;
  if (!frame) {
    if (isBlankBrowserUrl(url)) return { text: "", title, truncated: false, url };
    throw new Error("This tab's page is not loaded. Work in the tab to load it.");
  }
  return BrowserPageReadingSchema.parse(
    await deadline(
      () => frame.executeJavaScript(READ_PAGE_SCRIPT),
      READ_TIMEOUT_MS,
      "This page did not answer in time. It may be busy; try again.",
    ),
  );
}
