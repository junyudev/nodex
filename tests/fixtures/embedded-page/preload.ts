import { ipcRenderer } from "electron";
import { installEmbeddedPageInput } from "../../../src/renderer/lib/embedded-page-input";
import { installEmbeddedPageKeyboard } from "../../../src/renderer/lib/embedded-page-keyboard";

/** The window's half, over the part of the app's preload that it needs. */
const api: Pick<NonNullable<Window["api"]>, "on"> = {
  on: (channel, listener) => {
    const hear = (_event: unknown, payload: unknown) => listener(payload);
    ipcRenderer.on(channel, hear);
    return () => void ipcRenderer.off(channel, hear);
  },
};
Object.defineProperty(window, "api", { value: api });
installEmbeddedPageInput(window);
// The app's own script runs once the document has been read, and Electron knows of pages by then.
window.addEventListener("DOMContentLoaded", () =>
  installEmbeddedPageKeyboard(window, (heardPress, to) =>
    ipcRenderer.invoke("embedded-page:keyboard-moved", heardPress, to),
  ),
);
