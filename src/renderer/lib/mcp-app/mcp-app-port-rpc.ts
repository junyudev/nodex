import type { RESPONSE_ACTIONS } from "../../../shared/mcp-app/visualization-sandbox";
import {
  RESPONSE_PORTS,
  MCP_APP_REQUIRED_GUEST_PORT_NAMES,
  appendMcpAppSandboxInitId,
  parseMcpAppSandboxHostInitMessage,
  type McpAppGuestPortName,
} from "../../../shared/mcp-app/mcp-app-sandbox-contract";

import {
  abortError,
  timeoutError,
  createMcpAppPortCall,
  createMcpAppHostHandlerPort,
  GENERATOR_GENERATE,
  type McpAppPortCall,
} from "../../../shared/mcp-app/mcp-app-port-wire";

export { createMcpAppPortCall, createMcpAppHostHandlerPort, type McpAppPortCall };

export interface McpAppHostApiHandlers {
  callMcp: (...args: unknown[]) => unknown | Promise<unknown>;
  callTool: (...args: unknown[]) => unknown | Promise<unknown>;
  notifyBackgroundColor: (...args: unknown[]) => unknown | Promise<unknown>;
  notifyEnvironmentError: (...args: unknown[]) => unknown | Promise<unknown>;
  notifyIntrinsicHeight: (...args: unknown[]) => unknown | Promise<unknown>;
  notifyIntrinsicWidth: (...args: unknown[]) => unknown | Promise<unknown>;
  notifyNavigation: (...args: unknown[]) => unknown | Promise<unknown>;
  notifySecurityPolicyViolation: (...args: unknown[]) => unknown | Promise<unknown>;
  openExternal: (...args: unknown[]) => unknown | Promise<unknown>;
  requestDisplayMode: (...args: unknown[]) => unknown | Promise<unknown>;
  sendFollowUpMessage: (...args: unknown[]) => unknown | Promise<unknown>;
  sendInstrument: (...args: unknown[]) => unknown | Promise<unknown>;
  updateWidgetState: (...args: unknown[]) => unknown | Promise<unknown>;
}

export interface McpAppSkybridgeApi {
  navigate: McpAppPortCall;
  notifyMcpAppsHostContext: McpAppPortCall;
  notifyMcpAppsMcpNotification: McpAppPortCall | null;
  notifyMcpAppsToolCancelled: McpAppPortCall;
  notifyMcpAppsToolInput: McpAppPortCall;
  notifyMcpAppsToolResult: McpAppPortCall;
  requestMcpAppsResourceTeardown: (input: unknown) => Promise<unknown>;
  runWidgetCode: (input: unknown) => AsyncGenerator<unknown, unknown, void>;
  setAdditionalGlobals: McpAppPortCall;
  setSafeArea: McpAppPortCall;
  setTheme: McpAppPortCall;
  setWidgetData: McpAppPortCall;
  setWidgetView: McpAppPortCall;
}

export interface ConnectedMcpAppSandbox {
  api: McpAppSkybridgeApi;
  readonly initId?: string;
  dispose(): void;
}

function createHostHandlerPorts(handlers: ResponseHostHandlers | McpAppHostApiHandlers) {
  const entries = Object.entries(handlers).map(
    ([name, handler]) => [name, createMcpAppHostHandlerPort(handler)] as const,
  );
  return {
    ports: Object.fromEntries(entries),
    values: entries.map(([, port]) => port),
  };
}

function mapNamedPorts(
  required: readonly McpAppGuestPortName[],
  names: McpAppGuestPortName[],
  ports: readonly MessagePort[],
): Partial<Record<McpAppGuestPortName, MessagePort>> | null {
  const named: Partial<Record<McpAppGuestPortName, MessagePort>> = {};
  for (const [index, name] of names.entries()) {
    const port = ports[index];
    if (!port || typeof port.postMessage !== "function") return null;
    named[name] = port;
  }
  if (!required.every((name) => named[name])) return null;
  return named;
}

function requiredPort(
  ports: Partial<Record<McpAppGuestPortName, MessagePort>>,
  name: McpAppGuestPortName,
): MessagePort {
  const port = ports[name];
  if (!port) throw new Error(`Missing MCP App port: ${name}`);
  return port;
}

function createRunWidgetCode(
  port: MessagePort,
  signal: AbortSignal,
): (input: unknown) => AsyncGenerator<unknown, unknown, void> {
  port.start();
  return async function* runWidgetCode(input: unknown) {
    const asyncDispose = new MessageChannel();
    const next = new MessageChannel();
    const returnChannel = new MessageChannel();
    const throwChannel = new MessageChannel();
    const callDispose = createMcpAppPortCall(asyncDispose.port1, signal);
    const callNext = createMcpAppPortCall(next.port1, signal);
    const callReturn = createMcpAppPortCall(returnChannel.port1, signal);
    const callThrow = createMcpAppPortCall(throwChannel.port1, signal);
    port.postMessage(
      [
        GENERATOR_GENERATE,
        {
          asyncDispose: asyncDispose.port2,
          next: next.port2,
          return: returnChannel.port2,
          throw: throwChannel.port2,
        },
        input,
      ],
      [asyncDispose.port2, next.port2, returnChannel.port2, throwChannel.port2],
    );

    try {
      let result = await callNext(undefined, { timeoutMs: null });
      while (
        typeof result === "object" &&
        result !== null &&
        "done" in result &&
        !(result as IteratorResult<unknown>).done
      ) {
        yield (result as IteratorResult<unknown>).value;
        result = await callNext(undefined, { timeoutMs: null });
      }
      return (result as IteratorResult<unknown>).value;
    } catch (error) {
      if (!signal.aborted) await callThrow(error).catch(() => undefined);
      if (!signal.aborted) throw error;
      return undefined;
    } finally {
      if (!signal.aborted) {
        await Promise.allSettled([callDispose(undefined), callReturn(undefined)]);
      }
      [asyncDispose.port1, next.port1, returnChannel.port1, throwChannel.port1].forEach(
        (messagePort) => messagePort.close(),
      );
    }
  };
}

export type ResponseHostHandlers = Pick<McpAppHostApiHandlers, (typeof RESPONSE_ACTIONS)[number]>;
interface GuestConnectionInput<Handlers = McpAppHostApiHandlers> {
  expectedOrigin: string;
  expectedSandboxId: string;
  handlers: Handlers;
  onSkybridgeCacheState?(state: "cold" | "warming" | "warm"): void;
  signal: AbortSignal;
  sourceUrl: string;
  timeoutMs?: number;
  webview: HTMLElement;
}
async function connectGuest(
  input: GuestConnectionInput<ResponseHostHandlers>,
  required: readonly McpAppGuestPortName[],
) {
  const timeoutMs = input.timeoutMs ?? 20_000;
  const expectedInitId = crypto.randomUUID();
  const handshake = await new Promise<{
    namedPorts: Partial<Record<McpAppGuestPortName, MessagePort>>;
    replyPort: MessagePort;
  }>((resolve, reject) => {
    if (input.signal.aborted) {
      reject(abortError());
      return;
    }
    function cleanup() {
      clearTimeout(timeout);
      window.removeEventListener("message", handleMessage);
      input.signal.removeEventListener("abort", handleAbort);
    }
    function handleAbort() {
      cleanup();
      reject(abortError());
    }
    function handleMessage(event: MessageEvent) {
      const init = parseMcpAppSandboxHostInitMessage(event.data);
      if (
        !init ||
        init.origin !== input.expectedOrigin ||
        init.sandboxId !== input.expectedSandboxId ||
        init.initId !== expectedInitId ||
        event.ports.length !== init.portNames.length + 1
      ) {
        return;
      }
      const namedPorts = mapNamedPorts(required, init.portNames, event.ports);
      const replyPort = event.ports[init.portNames.length];
      if (!namedPorts || !replyPort) return;
      if (init.skybridgeCacheState) {
        input.onSkybridgeCacheState?.(init.skybridgeCacheState);
      }
      cleanup();
      resolve({ namedPorts, replyPort });
    }
    const timeout = setTimeout(() => {
      cleanup();
      reject(timeoutError());
    }, timeoutMs);
    window.addEventListener("message", handleMessage);
    input.signal.addEventListener("abort", handleAbort, { once: true });
    const sourceUrl = appendMcpAppSandboxInitId(input.sourceUrl, expectedInitId);
    if (input.webview.getAttribute("src") !== sourceUrl) {
      input.webview.setAttribute("src", sourceUrl);
    }
  });

  const hostPorts = createHostHandlerPorts(input.handlers);
  handshake.replyPort.postMessage(hostPorts.ports, hostPorts.values);
  handshake.replyPort.start();

  return {
    namedPorts: handshake.namedPorts,
    initId: expectedInitId,
    dispose: () => {
      handshake.replyPort.close();
      for (const port of Object.values(handshake.namedPorts)) port?.close();
      for (const port of hostPorts.values) port.close();
    },
  };
}

export interface ResponseGuestApi {
  mount: (input: { html: string; widgetId: string; widgetState: unknown }) => Promise<unknown>;
  update: (globals: Record<string, unknown>) => Promise<unknown>;
  close: () => Promise<unknown>;
}
export interface ConnectedResponseGuest {
  api: ResponseGuestApi;
  readonly initId?: string;
  dispose(): void;
}
export async function connectResponseGuest(
  input: GuestConnectionInput<ResponseHostHandlers>,
): Promise<ConnectedResponseGuest> {
  const { namedPorts, ...connection } = await connectGuest(input, RESPONSE_PORTS);
  const mount = createMcpAppPortCall(requiredPort(namedPorts, "mountResponse"), input.signal);
  const close = createMcpAppPortCall(requiredPort(namedPorts, "closeResponse"));
  return {
    ...connection,
    api: {
      mount: (value) => mount(value, { timeoutMs: null }),
      update: createMcpAppPortCall(requiredPort(namedPorts, "updateResponse"), input.signal),
      close: () => close(null, { timeoutMs: 500 }),
    },
  };
}
export async function connectMcpAppSandbox(
  input: GuestConnectionInput,
): Promise<ConnectedMcpAppSandbox> {
  const { namedPorts, ...connection } = await connectGuest(
    input,
    MCP_APP_REQUIRED_GUEST_PORT_NAMES,
  );
  const call = (name: (typeof MCP_APP_REQUIRED_GUEST_PORT_NAMES)[number]) =>
    createMcpAppPortCall(requiredPort(namedPorts, name), input.signal);
  const api: McpAppSkybridgeApi = {
    navigate: call("navigate"),
    notifyMcpAppsHostContext: call("notifyMcpAppsHostContext"),
    notifyMcpAppsMcpNotification: namedPorts.notifyMcpAppsMcpNotification
      ? createMcpAppPortCall(namedPorts.notifyMcpAppsMcpNotification, input.signal)
      : null,
    notifyMcpAppsToolCancelled: call("notifyMcpAppsToolCancelled"),
    notifyMcpAppsToolInput: call("notifyMcpAppsToolInput"),
    notifyMcpAppsToolResult: call("notifyMcpAppsToolResult"),
    requestMcpAppsResourceTeardown: createMcpAppPortCall(
      requiredPort(namedPorts, "requestMcpAppsResourceTeardown"),
    ),
    runWidgetCode: createRunWidgetCode(requiredPort(namedPorts, "runWidgetCode"), input.signal),
    setAdditionalGlobals: call("setAdditionalGlobals"),
    setSafeArea: call("setSafeArea"),
    setTheme: call("setTheme"),
    setWidgetData: call("setWidgetData"),
    setWidgetView: call("setWidgetView"),
  };

  return { ...connection, api };
}
