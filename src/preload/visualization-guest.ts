import { RESPONSE_PORTS } from "../shared/mcp-app/mcp-app-sandbox-contract";
import { RESPONSE_ACTIONS, visualizationPolicy } from "../shared/mcp-app/visualization-sandbox";

type Globals = Record<string, unknown>;

// Serialized into the opaque child. Only the parent's admitted response actions cross this boundary.
function installResponseApi(initial: Globals) {
  const bridge = new MessageChannel();
  parent.postMessage({ method: "connect" }, "*", [bridge.port2]);
  const call = (method: string, ...args: unknown[]) =>
    new Promise<unknown>((resolve, reject) => {
      const channel = new MessageChannel();
      channel.port1.addEventListener(
        "message",
        ({ data }) => {
          channel.port1.close();
          if (data[0] === "RESOLVE") resolve(data[1]);
          else reject(new Error(data[1]?.message ?? "Response action unavailable"));
        },
        { once: true },
      );
      channel.port1.start();
      bridge.port1.postMessage({ method, args }, [channel.port2]);
    });
  const api: Globals = {
    ...initial,
    callTool: (name: string, args: unknown) => call("callTool", name, args),
    openExternal: (request: unknown) => call("openExternal", request),
    sendFollowUpMessage: (request: unknown) => call("sendFollowUpMessage", request),
    requestDisplayMode: (request: unknown) => call("requestDisplayMode", request),
    setWidgetState: async (state: unknown) => {
      api.widgetState = state;
      const result = (await call("updateWidgetState", initial.widgetId, state)) as
        | { ok?: boolean }
        | undefined;
      if (result?.ok === false) throw new Error("Could not save the selection");
    },
  };
  Object.assign(window, { openai: api });
  bridge.port1.start();
  bridge.port1.addEventListener("message", (event) => {
    if (event.data?.type !== "globals") return;
    Object.assign(api, event.data.globals);
    window.dispatchEvent(new CustomEvent("openai:set_globals", { detail: { globals: api } }));
  });
  window.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    const href = link?.getAttribute("href");
    if (event.defaultPrevented || !href || href.startsWith("#") || link?.hasAttribute("download"))
      return;
    event.preventDefault();
    void call("openExternal", { href }).catch(() => undefined);
  });
  window.addEventListener(
    "DOMContentLoaded",
    () => bridge.port1.postMessage({ method: "mounted" }),
    { once: true },
  );
}

const allowed = new Set<string>(RESPONSE_ACTIONS);
/** One document per isolated Electron guest. The same named ports serve cold and prepared guests. */
export function startVisualizationGuest(): MessagePort[] {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("title", "Interactive response");
  frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0";
  const globals: Globals = {};
  const handshake = new MessageChannel();
  const host = new Promise<Record<string, MessagePort>>((resolve) => {
    handshake.port1.addEventListener("message", (event) => resolve(event.data), { once: true });
    handshake.port1.start();
  });
  // Focusing the guest from outside lands on this shell, where Escape would otherwise do nothing.
  window.addEventListener("keydown", async (event) => {
    if (event.key !== "Escape" || globals.displayMode !== "fullscreen") return;
    const { port2 } = new MessageChannel();
    (await host).requestDisplayMode?.postMessage(["CALL", { mode: "inline" }], [port2]);
  });
  let mounted = false;
  let markReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  let documentPort: MessagePort | undefined;
  const publish = () => documentPort?.postMessage({ type: "globals", globals }, []);
  const receive = async (event: MessageEvent) => {
    const { method, args } = event.data ?? {};
    if (method === "mounted") {
      mounted = true;
      markReady();
      publish();
      return;
    }
    const reply = event.ports[0];
    if (!reply || !allowed.has(method) || !Array.isArray(args)) return;
    (await host)[method]?.postMessage(["CALL", ...args], [reply]);
  };
  window.addEventListener("message", (event) => {
    if (documentPort || !frame.contentWindow || event.source !== frame.contentWindow) return;
    if (event.data?.method !== "connect" || !event.ports[0]) return;
    documentPort = event.ports[0];
    documentPort.addEventListener("message", receive);
    documentPort.start();
  });
  const serve = (port: MessagePort, run: (value: Globals) => unknown) => {
    port.addEventListener("message", async (event) => {
      const reply = event.ports[0];
      if (!reply) return;
      try {
        reply.postMessage(["RESOLVE", await run(event.data[1])], []);
      } catch (error) {
        reply.postMessage(["REJECT", error], []);
      } finally {
        reply.close();
      }
    });
    port.start();
  };
  const ports = RESPONSE_PORTS.map((name) => {
    const channel = new MessageChannel();
    serve(channel.port1, (value) => {
      if (name === "closeResponse") {
        documentPort?.close();
        frame.remove();
        return;
      }
      if (name === "updateResponse") {
        Object.assign(globals, value);
        if (mounted) publish();
        return;
      }
      if (frame.isConnected || typeof value.html !== "string")
        throw new Error("Invalid response document");
      const json = JSON.stringify({
        ...globals,
        widgetState: value.widgetState,
        widgetId: value.widgetId,
      }).replaceAll("<", "\\u003c");
      frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${visualizationPolicy}"><script>(${installResponseApi.toString()})(${json})</script>${value.html}`;
      document.body.replaceChildren(frame);
      return ready;
    });
    return channel.port2;
  });
  return [...ports, handshake.port2];
}
