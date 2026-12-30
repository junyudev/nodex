import { ipcRenderer } from "electron";
import { installEmbeddedPageInput } from "../../../src/renderer/lib/embedded-page-input";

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
