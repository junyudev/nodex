// oxlint-disable-next-line no-restricted-imports -- The document channel belongs to one guest, outside the IpcApi that ./ipc-renderer types; a rejection stays in this shell.
import { ipcRenderer } from "electron";
import {
  MCP_APP_LOCAL_DOCUMENT_CHANNEL,
  MCP_APP_OPTIONAL_GUEST_PORT_NAMES,
  MCP_APP_REQUIRED_GUEST_PORT_NAMES,
  MCP_APP_SANDBOX_GUEST_MESSAGE_CHANNEL,
  buildLocalMcpAppContentOrigin,
  buildLocalMcpAppContentUrl,
  type McpAppOptionalGuestPortName,
  type McpAppRequiredGuestPortName,
  type ParsedMcpAppSandboxSource,
} from "../shared/mcp-app/mcp-app-sandbox-contract";
import {
  createMcpAppPortCall,
  GENERATOR_GENERATE,
  handleMcpAppPortCalls,
  type McpAppPortCall,
} from "../shared/mcp-app/mcp-app-port-wire";

type HostCalls = Record<string, McpAppPortCall>;
type RpcParams = Record<string, unknown>;
const PROTOCOL_VERSION = "2026-01-26";
const TOOL_INPUT = "ui/notifications/tool-input";
const TOOL_RESULT = "ui/notifications/tool-result";
const TOOL_CANCELLED = "ui/notifications/tool-cancelled";
const HOST_CONTEXT_CHANGED = "ui/notifications/host-context-changed";

function asRecord(value: unknown): RpcParams {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as RpcParams)
    : {};
}

class LocalMcpAppView {
  readonly #frame = document.createElement("iframe");
  readonly #origin: string;
  readonly #host: HostCalls;
  readonly #mcpApps: RpcParams;
  readonly #pendingNotifications = new Map<string, unknown>();
  #context: RpcParams;
  #initState: "new" | "negotiated" | "ready" = "new";
  #teardown: (() => void) | undefined;
  #retiring = false;

  constructor(contentOrigin: string, mcpApps: RpcParams, host: HostCalls) {
    this.#origin = contentOrigin;
    this.#mcpApps = mcpApps;
    this.#host = host;
    this.#context = asRecord(mcpApps.hostContext);
    // A separate origin keeps the shell inaccessible while the app can use its own storage.
    this.#frame.sandbox.add("allow-scripts", "allow-same-origin");
    this.#frame.setAttribute("title", "MCP App");
    window.addEventListener("message", this.#onMessage);
  }

  async load(url: string): Promise<void> {
    const loaded = new Promise<void>((resolve) => {
      this.#frame.addEventListener("load", () => resolve(), { once: true });
    });
    this.#frame.src = url;
    if (document.readyState === "loading")
      await new Promise<void>((resolve) =>
        document.addEventListener("DOMContentLoaded", () => resolve(), { once: true }),
      );
    document.body.append(this.#frame);
    await loaded;
  }

  updateContext(update: RpcParams): void {
    const changed = Object.fromEntries(
      Object.entries(update).filter(
        ([key, value]) => JSON.stringify(value) !== JSON.stringify(this.#context[key]),
      ),
    );
    if (!Object.keys(changed).length) return;
    this.#context = { ...this.#context, ...changed };
    if (this.#initState === "ready") this.notify(HOST_CONTEXT_CHANGED, changed);
    // Changes made after the initialize reply must arrive once the guest is ready.
    if (this.#initState === "negotiated") {
      const queued = asRecord(this.#pendingNotifications.get(HOST_CONTEXT_CHANGED));
      this.#pendingNotifications.set(HOST_CONTEXT_CHANGED, { ...queued, ...changed });
    }
  }

  notify(method: string, params: unknown): void {
    if (this.#retiring) return;
    if (this.#initState === "ready") this.#post({ method, params });
    else this.#pendingNotifications.set(method, params);
  }

  async teardown(timeoutMs: unknown): Promise<void> {
    if (this.#retiring) return;
    this.#retiring = true;
    if (this.#initState === "ready") {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, typeof timeoutMs === "number" ? timeoutMs : 500);
        this.#teardown = () => {
          clearTimeout(timer);
          resolve();
        };
        this.#post({ id: "nodex-teardown", method: "ui/resource-teardown", params: {} });
      });
    }
    this.#teardown = undefined;
    window.removeEventListener("message", this.#onMessage);
    this.#frame.remove();
  }

  #post(message: RpcParams): void {
    this.#frame.contentWindow?.postMessage({ jsonrpc: "2.0", ...message }, this.#origin);
  }

  readonly #onMessage = (event: MessageEvent<unknown>): void => {
    if (event.source !== this.#frame.contentWindow || event.origin !== this.#origin) return;
    const { jsonrpc, id, method, params } = asRecord(event.data);
    if (jsonrpc !== "2.0") return;
    if (this.#retiring) {
      if (method === undefined && id === "nodex-teardown") this.#teardown?.();
      return;
    }
    if (typeof method !== "string") return;
    if (typeof id === "string" || typeof id === "number") {
      void this.#respond(id, method, params);
      return;
    }
    if (method === "ui/notifications/initialized" && this.#initState === "negotiated") {
      this.#initState = "ready";
      for (const [name, value] of this.#pendingNotifications) this.notify(name, value);
      this.#pendingNotifications.clear();
    }
    if (this.#initState !== "ready") return;
    if (method === "ui/notifications/size-changed") {
      const { height, width } = asRecord(params);
      void this.#host.notifyIntrinsicHeight?.({ height }).catch(() => undefined);
      void this.#host.notifyIntrinsicWidth?.({ width }).catch(() => undefined);
    }
    if (method === "notifications/message")
      void this.#host.sendInstrument?.(params).catch(() => undefined);
  };

  async #respond(id: string | number, method: string, params: unknown): Promise<void> {
    try {
      const result = await this.#dispatch(method, params);
      if (!this.#retiring) this.#post({ id, result: result === undefined ? {} : result });
    } catch (error) {
      if (this.#retiring) return;
      const { code, message } = asRecord(error);
      this.#post({
        id,
        error: {
          code: typeof code === "number" && Number.isInteger(code) ? code : -32603,
          message: typeof message === "string" ? message : "MCP App request failed",
        },
      });
    }
  }

  #dispatch(method: string, params: unknown): unknown | Promise<unknown> {
    if (method === "ping") return {};
    if (method === "ui/initialize") {
      if (this.#initState === "new") this.#initState = "negotiated";
      return {
        protocolVersion: PROTOCOL_VERSION,
        hostCapabilities: this.#mcpApps.hostCapabilities,
        hostInfo: this.#mcpApps.hostInfo,
        hostContext: this.#context,
      };
    }
    if (this.#initState !== "ready")
      throw { code: -32000, message: "MCP App initialization is incomplete" };
    if (method === "ui/open-link") return this.#host.openExternal?.({ href: asRecord(params).url });
    if (method === "ui/request-display-mode") return this.#host.requestDisplayMode?.(params);
    return this.#host.callMcp?.({ method, params });
  }
}

export function startLocalMcpAppShell(
  source: ParsedMcpAppSandboxSource & {
    local: NonNullable<ParsedMcpAppSandboxSource["local"]>;
    initId: string;
  },
): void {
  const reply = new MessageChannel();
  const hostCalls = new Promise<HostCalls>((resolve) => {
    reply.port1.addEventListener(
      "message",
      (event) => {
        const entries = Object.entries(asRecord(event.data)).flatMap(([name, port]) =>
          port instanceof MessagePort ? [[name, createMcpAppPortCall(port)] as const] : [],
        );
        resolve(Object.fromEntries(entries));
        reply.port1.close();
      },
      { once: true },
    );
    reply.port1.start();
  });
  const contentUrl = buildLocalMcpAppContentUrl(source.local, source.initId);
  const contentOrigin = buildLocalMcpAppContentOrigin(source.local);
  let view: LocalMcpAppView | undefined;
  const handlers: Record<
    Exclude<McpAppRequiredGuestPortName | McpAppOptionalGuestPortName, "runWidgetCode">,
    (input: unknown) => unknown
  > = {
    // The standard view only receives MCP Apps context and notifications.
    navigate: () => undefined,
    setAdditionalGlobals: () => undefined,
    setWidgetData: () => undefined,
    setWidgetView: (input) => view?.updateContext({ displayMode: asRecord(input).displayMode }),
    setTheme: (input) => {
      const { theme } = asRecord(input);
      if (theme !== "dark" && theme !== "light") return;
      if (document.documentElement) document.documentElement.style.colorScheme = theme;
      view?.updateContext({ theme });
    },
    setSafeArea: (input) =>
      view?.updateContext({ safeAreaInsets: asRecord(asRecord(input).safeArea).insets }),
    notifyMcpAppsHostContext: (input) => view?.updateContext(asRecord(asRecord(input).hostContext)),
    notifyMcpAppsToolInput: (input) => {
      const args = asRecord(input).arguments;
      view?.notify(TOOL_INPUT, args == null ? {} : { arguments: args });
    },
    notifyMcpAppsToolResult: (input) => view?.notify(TOOL_RESULT, input),
    notifyMcpAppsToolCancelled: (input) => view?.notify(TOOL_CANCELLED, asRecord(input)),
    notifyMcpAppsMcpNotification: (input) => {
      const { method, params } = asRecord(input);
      if (typeof method === "string") view?.notify(method, params);
    },
    requestMcpAppsResourceTeardown: (input) => view?.teardown(asRecord(input).timeoutMs),
  };
  const names = [...MCP_APP_REQUIRED_GUEST_PORT_NAMES, ...MCP_APP_OPTIONAL_GUEST_PORT_NAMES];
  const ports = names.map((name) => {
    const channel = new MessageChannel();
    if (name === "runWidgetCode") {
      channel.port1.addEventListener(
        "message",
        (event) => {
          const [type, controls, input] = Array.isArray(event.data) ? event.data : [];
          if (type !== GENERATOR_GENERATE || view) return;
          const { next, asyncDispose, return: returnPort, throw: throwPort } = asRecord(controls);
          if (
            !(next instanceof MessagePort) ||
            !(asyncDispose instanceof MessagePort) ||
            !(returnPort instanceof MessagePort) ||
            !(throwPort instanceof MessagePort)
          )
            return;

          const start = async function* () {
            const { html, csp, mcpApps, theme } = asRecord(input);
            const host = await hostCalls;
            const registered = await ipcRenderer.invoke(MCP_APP_LOCAL_DOCUMENT_CHANNEL, {
              html,
              csp,
            });
            if (registered !== contentUrl) throw new Error("MCP App document is unavailable");
            view = new LocalMcpAppView(contentOrigin, asRecord(mcpApps), host);
            handlers.setTheme({ theme });
            await view.load(contentUrl);
            yield { type: "environment_status", status: 2 };
          };
          const generator = start();
          handleMcpAppPortCalls(next, () => generator.next());
          handleMcpAppPortCalls(returnPort, () => generator.return(undefined), true);
          handleMcpAppPortCalls(throwPort, (error) => generator.throw(error), true);
          handleMcpAppPortCalls(
            asyncDispose,
            () => {
              next.close();
              throwPort.close();
            },
            true,
          );
          channel.port1.close();
        },
        { once: true },
      );
      channel.port1.start();
    } else {
      handleMcpAppPortCalls(channel.port1, handlers[name]);
    }
    return channel.port2;
  });
  ipcRenderer.postMessage(
    MCP_APP_SANDBOX_GUEST_MESSAGE_CHANNEL,
    { type: "init", initId: source.initId, origin: source.origin, portNames: names },
    [...ports, reply.port2],
  );
}
