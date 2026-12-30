import type { BrowserWebContentsLike } from "../platform/electron/BrowserElectronPlatform";

/** The client's own way to take its clipboard out of a document again. */
const TAKE_CLIPBOARD_OUT = "globalThis.__browserUseClipboardBridge?.cleanup()";

/**
 * Gives a page its clipboard back. So that an Agent and its person don't read what the other copied,
 * the client puts one of its own in the place of the page's wherever the Agent writes. It means to
 * take that out after the reply, when the page is its person's again and heeds the client no more:
 * until the next load, the page's own "Copy" would wait for an answer that never comes.
 */
export function returnPageClipboard(contents: BrowserWebContentsLike): void {
  if (contents.isDestroyed()) return;
  for (const frame of contents.mainFrame.framesInSubtree)
    // A frame can go meanwhile, and its document with it.
    void (async () => await frame.executeJavaScript(TAKE_CLIPBOARD_OUT))().catch(() => undefined);
}
