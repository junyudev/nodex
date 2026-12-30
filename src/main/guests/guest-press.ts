import type { BrowserWindow, WebContents } from "electron";
import type { IpcEvents } from "../../shared/ipc-api";
import { safeSendToWindow } from "../ipc-safe-send";

type InputListener = (event: unknown, input: unknown) => void;

interface PressSource {
  on(eventName: string, listener: InputListener): unknown;
  removeListener(eventName: string, listener: InputListener): unknown;
}

/**
 * Hears a person press in an embedded page, in whichever of its frames, until the returned function
 * is called. A finger raises no mouse event, and one that scrolls the page has not pressed in it.
 */
export function onGuestPress(guest: PressSource, listener: () => void): () => void {
  const presses = { "before-mouse-event": "mouseDown", "input-event": "gestureTap" } as const;
  const stops = Object.entries(presses).map(([eventName, press]) => {
    const onInput: InputListener = (_event, input) => {
      if ((input as { readonly type?: string }).type === press) listener();
    };
    guest.on(eventName, onInput);
    return () => guest.removeListener(eventName, onInput);
  });
  return () => {
    for (const stop of stops) stop();
  };
}

/**
 * Tells a window of every press in a page it embeds, once the window knows that the page has the
 * keyboard. A menu that closes before that would take the keyboard back from the page.
 */
export function reportGuestPresses(window: BrowserWindow, guest: WebContents): void {
  const channel = "guest-pressed" satisfies keyof IpcEvents;
  const payload: IpcEvents[typeof channel] = { webContentsId: guest.id };
  const report = async () => {
    // Chromium tells the window where the keyboard is, and that can take longer than what Main
    // sends. A script goes the same way as Chromium's own news, and so does not overtake it.
    await window.webContents.mainFrame.executeJavaScript("0");
    safeSendToWindow(window, channel, [payload]);
  };
  // Electron announces a press just before Chromium moves the keyboard to where it was.
  onGuestPress(guest, () => setImmediate(() => void report().catch(() => undefined)));
}
