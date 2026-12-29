import type { BrowserSidebarTabSnapshot } from "../../shared/browser-sidebar";
import type { BrowserWebContentsLike } from "../platform/electron/BrowserElectronPlatform";

/** The page a tab is on, whatever address it is on its way to. */
export function readCommittedPageUrl(
  tab: Pick<BrowserSidebarTabSnapshot, "url"> | null,
  contents: BrowserWebContentsLike | null,
): string {
  return contents?.getURL() || tab?.url || "about:blank";
}

type DocumentEvent = "did-navigate" | "did-fail-load";

/** The part of a page that tells which document it is on. */
export interface BrowserDocumentHost {
  on(event: DocumentEvent, listener: (...args: unknown[]) => void): unknown;
  removeListener(event: DocumentEvent, listener: (...args: unknown[]) => void): unknown;
}

/**
 * Hears of every other document that a page goes to, until the answer is called. An address that
 * does not load takes the page to a document of Chromium's own, which counts as a failure only.
 */
export function onAnotherDocument(page: BrowserDocumentHost, listener: () => void): () => void {
  const navigated = () => listener();
  const failed = (...[, , , , isMainFrame]: unknown[]) => {
    if (isMainFrame) listener();
  };
  page.on("did-navigate", navigated);
  page.on("did-fail-load", failed);
  return () => {
    page.removeListener("did-navigate", navigated);
    page.removeListener("did-fail-load", failed);
  };
}
