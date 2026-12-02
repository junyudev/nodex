import { moveNativeSubtree } from "../../../src/renderer/lib/move-native-subtree";
import {
  connectMcpAppSandbox,
  type McpAppHostApiHandlers,
} from "../../../src/renderer/lib/mcp-app/mcp-app-port-rpc";
import {
  deriveLocalMcpAppSandboxIdentity,
  parseMcpAppSandboxHostInitMessage,
} from "../../../src/shared/mcp-app/mcp-app-sandbox-contract";

interface PingReply {
  type: "fixture-pong";
  requestId: number;
  nonce: string;
  counter: number;
}

interface FixtureOwnerWindow extends Window {
  fixtureState: { handshake: boolean; portCount: number };
  pingFixturePorts(): Promise<PingReply[]>;
  whenFixturePortsReady(): Promise<void>;
  moveFixtureFrame(target: string): void;
  removeFixtureFrame(): void;
  openLocalView(modId: string, html: string): Promise<number>;
  notifyLocalViewLocale(locale: string): Promise<void>;
  closeLocalView(): Promise<void>;
}

const owner = window as unknown as FixtureOwnerWindow;
const ports: MessagePort[] = [];
let markPortsReady: () => void;
const portsReady = new Promise<void>((resolve) => {
  markPortsReady = resolve;
});
owner.whenFixturePortsReady = () => portsReady;
const pending = new Map<
  number,
  { resolve(reply: PingReply): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }
>();
let sequence = 0;
window.addEventListener("message", (event: MessageEvent<unknown>) => {
  if (event.source !== window || ports.length > 0) return;
  const init = parseMcpAppSandboxHostInitMessage(event.data);
  if (!init || init.initId !== "fixture-init" || event.ports.length !== init.portNames.length + 1)
    return;
  ports.push(...event.ports);
  for (const port of ports) {
    port.addEventListener("message", (message: MessageEvent<PingReply>) => {
      const reply = message.data;
      if (reply.type !== "fixture-pong") return;
      const request = pending.get(reply.requestId);
      if (!request) return;
      pending.delete(reply.requestId);
      clearTimeout(request.timer);
      request.resolve(reply);
    });
    port.start();
  }
  owner.fixtureState.handshake = true;
  owner.fixtureState.portCount = ports.length;
  document.getElementById("status")?.replaceChildren("ready");
  markPortsReady();
});
owner.pingFixturePorts = () =>
  Promise.all(
    ports.map(
      (port) =>
        new Promise<PingReply>((resolve, reject) => {
          const requestId = ++sequence;
          // oxlint-disable-next-line nodex/no-real-time-wait-in-tests -- Reject a hung port request while successful requests resolve on the reply event.
          const timer = setTimeout(() => {
            pending.delete(requestId);
            reject(new Error("Native fixture port stopped responding"));
          }, 3000);
          pending.set(requestId, { resolve, reject, timer });
          port.postMessage({ type: "fixture-ping", requestId });
        }),
    ),
  );
owner.moveFixtureFrame = (target) => {
  const frame = document.getElementById("fixture-frame");
  const parent = document.getElementById(target);
  if (!frame || !parent) throw new Error("Native fixture surface is missing");
  moveNativeSubtree(frame, parent);
};
owner.removeFixtureFrame = () => document.getElementById("fixture-frame")?.remove();
window.addEventListener("pagehide", () => {
  for (const port of ports) port.close();
  for (const request of pending.values()) {
    clearTimeout(request.timer);
    request.reject(new Error("Native fixture owner closed"));
  }
  pending.clear();
});

let localView: {
  readonly connected: Awaited<ReturnType<typeof connectMcpAppSandbox>>;
  readonly webview: HTMLElement;
  readonly abort: AbortController;
} | undefined;

owner.openLocalView = async (modId, html) => {
  const identity = deriveLocalMcpAppSandboxIdentity({ modId, originKey: "fixture-view" });
  const abort = new AbortController();
  const webview = document.createElement("webview") as HTMLElement & { getWebContentsId(): number };
  webview.setAttribute("partition", identity.partition);
  document.body.append(webview);
  const noop = () => undefined;
  const handlers: McpAppHostApiHandlers = {
    callMcp: (request) => {
      const { method, params } = request as { method: string; params: { name: string } };
      if (params.name === "fixture/error") throw Object.assign(new Error("Fixture error"), { code: -32001 });
      return { method, params };
    },
    callTool: noop,
    notifyBackgroundColor: noop,
    notifyEnvironmentError: noop,
    notifyIntrinsicHeight: noop,
    notifyIntrinsicWidth: noop,
    notifyNavigation: noop,
    notifySecurityPolicyViolation: noop,
    openExternal: noop,
    requestDisplayMode: noop,
    sendFollowUpMessage: noop,
    sendInstrument: noop,
    updateWidgetState: noop,
  };
  try {
    const connected = await connectMcpAppSandbox({
      ...identity,
      expectedOrigin: identity.origin,
      expectedSandboxId: identity.sandboxId,
      handlers,
      signal: abort.signal,
      webview,
    });
    localView = { connected, webview, abort };
    for await (const state of connected.api.runWidgetCode({
      html,
      theme: "dark",
      mcpApps: {
        hostInfo: { name: "Nodex", version: "1" },
        hostCapabilities: { serverTools: {} },
        hostContext: { locale: "en-US" },
      },
    })) {
      if ((state as { status: number }).status === 2) {
        await connected.api.notifyMcpAppsToolInput({ arguments: { ready: true } });
      }
    }
    return webview.getWebContentsId();
  } catch (error) {
    abort.abort();
    webview.remove();
    throw error;
  }
};

owner.notifyLocalViewLocale = async (locale) => {
  await localView?.connected.api.notifyMcpAppsHostContext({ hostContext: { locale } });
};

owner.closeLocalView = async () => {
  if (!localView) return;
  const { connected, abort, webview } = localView;
  localView = undefined;
  await connected.api.requestMcpAppsResourceTeardown({ timeoutMs: 500 });
  abort.abort();
  connected.dispose();
  webview.remove();
};
