import { keyPressForAccelerator } from "../../shared/command-keybindings";
import type { IpcEvents } from "../../shared/ipc-api";
import { placeInLayout } from "./browser-page-place";
import { resolveCodexRendererCommandPlatform } from "./codex-window-runtime";

/**
 * Counts what people do in an embedded page as done in this window, where the page shows.
 *
 * A Browser page, an HTML file, a visualization and an app's card take their input in a process of
 * their own, and this document hears nothing of it. To the person they are parts of the window
 * like any other: a press in one closes an open menu and makes the panel group around it the
 * active one, and a shortcut it has no use for does what it does everywhere else. So Main reports
 * both, and the element that the page shows in is told of them here.
 */
export function installEmbeddedPageInput(view: Window): () => void {
  const hear = <Channel extends "guest-pressed" | "guest-shortcut-unused">(
    channel: Channel,
    tell: (page: HTMLElement, event: IpcEvents[Channel]) => void,
  ) =>
    view.api?.on(channel, (payload) => {
      const event = payload as IpcEvents[Channel];
      const page = findEmbeddedPage(view.document, event.webContentsId);
      if (page) tell(page, event);
    });
  const stops = [
    hear("guest-pressed", tellOfClick),
    hear("guest-shortcut-unused", (page, { shortcut }) => tellOfShortcut(page, shortcut)),
  ];
  return () => {
    for (const stop of stops) stop?.();
  };
}

function findEmbeddedPage(document: Document, webContentsId: number): HTMLElement | null {
  for (const page of document.querySelectorAll<Electron.WebviewTag>("webview")) {
    try {
      if (page.getWebContentsId() === webContentsId) return page;
    } catch {
      // Nothing has been loaded into this one yet.
    }
  }
  return null;
}

/** What the Pointer Events specification keeps for events that no pointing device made. */
const NO_POINTER_ID = -1;

function tellOfClick(page: HTMLElement): void {
  const place = placeInLayout(page);
  const tell = (type: string, init?: PointerEventInit) =>
    place.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        isPrimary: true,
        pointerId: NO_POINTER_ID,
        pointerType: "mouse",
        ...init,
      }),
    );
  tell("pointerdown");
  // The press gave the page the keyboard. A menu that closes now must not take it back.
  page.focus();
  tell("pointerup");
  // A popover closes on a click elsewhere, which it hears at the document on the way down. What is
  // around the page was not clicked itself, so this one does not travel back up.
  tell("click", { bubbles: false, detail: 1 });
}

function tellOfShortcut(page: HTMLElement, shortcut: string): void {
  const press = keyPressForAccelerator(shortcut, resolveCodexRendererCommandPlatform());
  if (!press) return;
  placeInLayout(page).dispatchEvent(
    new KeyboardEvent("keydown", { ...press, bubbles: true, cancelable: true, composed: true }),
  );
}
