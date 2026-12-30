import type { IpcEvents } from "../../shared/ipc-api";
import { installEmbeddedPageInput } from "@/lib/embedded-page-input";

/** A page as Electron embeds one: its input goes to a process of its own. */
export function embedPage(host: Element, webContentsId: number): HTMLElement {
  const page = Object.assign(document.createElement("webview"), {
    getWebContentsId: () => webContentsId,
    tabIndex: -1,
  });
  host.append(page);
  return page;
}

/**
 * Gives an embedded page the keyboard, or takes it back, with what Chromium tells the window of
 * it: that it lost the keyboard and has it again, but never where it went or came from. That is
 * how a press in the page looks from the window, and also the page's answer to `page.focus()`.
 */
export const enterEmbeddedPage = (page: HTMLElement) => {
  const keepQuiet = (event: Event) => event.stopImmediatePropagation();
  window.addEventListener("focusin", keepQuiet, { capture: true, once: true });
  page.focus();
  window.removeEventListener("focusin", keepQuiet, { capture: true });
  window.dispatchEvent(new FocusEvent("blur"));
};
export const leaveEmbeddedPage = (page: HTMLElement) => {
  page.blur();
  window.dispatchEvent(new FocusEvent("focus"));
};

/** Lets a test report what Main hears in embedded pages. */
export function hearEmbeddedPages() {
  const listeners = new Map<string, (payload: unknown) => void>();
  const original = Object.getOwnPropertyDescriptor(window, "api");
  Object.defineProperty(window, "api", {
    configurable: true,
    value: {
      on: (channel: string, listener: (payload: unknown) => void) => {
        listeners.set(channel, listener);
        return () => listeners.delete(channel);
      },
    },
  });
  const stop = installEmbeddedPageInput(window);
  return {
    report: <Channel extends "guest-pressed" | "guest-shortcut-unused">(
      channel: Channel,
      payload: IpcEvents[Channel],
    ) => listeners.get(channel)?.(payload),
    stop: () => {
      stop();
      if (original) Object.defineProperty(window, "api", original);
      else Reflect.deleteProperty(window, "api");
    },
  };
}
