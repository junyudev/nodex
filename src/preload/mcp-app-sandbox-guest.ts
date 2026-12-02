import { isVisualizationSandbox } from "../shared/mcp-app/visualization-sandbox";
import { startLocalMcpAppShell } from "./mcp-app-local-shell";
import { startVisualizationGuest } from "./visualization-guest";
import { ipcRenderer } from "./ipc-renderer";
import {
  RESPONSE_PORTS,
  MCP_APP_OPTIONAL_GUEST_PORT_NAMES,
  MCP_APP_REQUIRED_GUEST_PORT_NAMES,
  MCP_APP_SANDBOX_GUEST_MESSAGE_CHANNEL,
  parseMcpAppSandboxSourceUrl,
} from "../shared/mcp-app/mcp-app-sandbox-contract";

const source = parseMcpAppSandboxSourceUrl(window.location.href);
const isVisualization = source !== null && isVisualizationSandbox(source.subdomain);
if (source?.local && source.initId && source.origin === window.location.origin) {
  // A Mod's view is drawn here, without the remote widget shell.
  startLocalMcpAppShell({ ...source, local: source.local, initId: source.initId });
}
if (isVisualization && source.initId && window.top === window) {
  const { initId, origin } = source;
  window.addEventListener(
    "DOMContentLoaded",
    () => {
      const ports = startVisualizationGuest();
      ipcRenderer.postMessage(
        MCP_APP_SANDBOX_GUEST_MESSAGE_CHANNEL,
        {
          initId,
          origin,
          portNames: [...RESPONSE_PORTS],
          type: "init",
        },
        ports,
      );
    },
    { once: true },
  );
}
let initializationConsumed = isVisualization || Boolean(source?.local);

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function isMessagePort(value: unknown): value is MessagePort {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as MessagePort).postMessage === "function" &&
    typeof (value as MessagePort).start === "function"
  );
}

window.addEventListener("message", (event) => {
  if (
    initializationConsumed ||
    !source?.initId ||
    source.origin !== window.location.origin ||
    event.source !== window
  ) {
    return;
  }

  const data = asRecord(event.data);
  const ports = asRecord(data?.ports);
  const replyPort = data?.replyPort;
  if (data?.type !== "init" || !ports || !isMessagePort(replyPort)) return;

  const allPortNames = [...MCP_APP_REQUIRED_GUEST_PORT_NAMES, ...MCP_APP_OPTIONAL_GUEST_PORT_NAMES];
  const portNames = allPortNames.filter((name) => isMessagePort(ports[name]));
  if (MCP_APP_REQUIRED_GUEST_PORT_NAMES.some((name) => !isMessagePort(ports[name]))) {
    return;
  }
  const transferredPorts = portNames.map((name) => ports[name] as MessagePort);

  initializationConsumed = true;
  ipcRenderer.postMessage(
    MCP_APP_SANDBOX_GUEST_MESSAGE_CHANNEL,
    {
      initId: source.initId,
      origin: window.location.origin,
      portNames,
      type: "init",
    },
    [...transferredPorts, replyPort],
  );
});
