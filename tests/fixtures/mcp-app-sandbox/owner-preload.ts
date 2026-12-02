import { contextBridge, ipcRenderer } from "electron";
import {
  EXECUTE_WORKBENCH_COMMAND_HOST_CHANNEL,
  type WorkbenchCommandInvocation,
} from "../../../src/shared/workbench-commands";
import { installStatePreservingWebviewMoves } from "../../../src/preload/state-preserving-webview-moves";

contextBridge.executeInMainWorld({ func: installStatePreservingWebviewMoves });

const HOST_MESSAGE_CHANNEL = "nodex:mcp-app-sandbox-host-message";

ipcRenderer.on(HOST_MESSAGE_CHANNEL, (event, message) => {
  window.postMessage(message, "*", event.ports);
});

const workbenchCommands: string[] = [];
ipcRenderer.on(
  EXECUTE_WORKBENCH_COMMAND_HOST_CHANNEL,
  (_event, invocation: WorkbenchCommandInvocation) => workbenchCommands.push(invocation.commandId),
);
contextBridge.exposeInMainWorld("fixtureWorkbenchCommands", () => workbenchCommands.slice());
