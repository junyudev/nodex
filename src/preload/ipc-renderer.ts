import { ipcRenderer as electronIpc } from "electron";
import type { IpcApi } from "../shared/ipc-api";

// Event and synchronous channels do not use Electron's invoke rejection format.
export const ipcRenderer: Omit<Electron.IpcRenderer, "invoke"> = electronIpc;

/**
 * Electron serializes the handler's error with toString() and names the channel.
 * Remove just that outer layer. Main logs the channel and original cause together,
 * since contextBridge builds a fresh Error from the message alone.
 */
export async function invokeMain<Channel extends keyof IpcApi>(
  channel: Channel,
  ...args: unknown[]
): Promise<IpcApi[Channel]["result"]> {
  try {
    return await electronIpc.invoke(channel, ...args);
  } catch (cause) {
    const message =
      cause && typeof cause === "object" && "message" in cause ? cause.message : cause;
    const prefix = `Error invoking remote method '${channel}': `;
    if (typeof message !== "string") throw new Error("", { cause });
    if (!message.startsWith(prefix)) {
      if (cause instanceof Error) throw cause;
      throw new Error(message, { cause });
    }
    const reason = message.slice(prefix.length).replace(/^[A-Za-z]*Error(?:: |$)/u, "");
    throw new Error(reason, { cause });
  }
}
