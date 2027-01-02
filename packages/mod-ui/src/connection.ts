import { MOD_UI_METHODS, type ModUiEvent } from "../../../src/shared/mods/ui/protocol";

/** The view's end of its MCP Apps connection with Nodex: JSON-RPC over `postMessage`. */

type Json = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is Json =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export interface HostContext {
  readonly theme?: "light" | "dark";
  readonly locale?: string;
  readonly timeZone?: string;
}

const waiting = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>();
const notified = new Map<string, Set<(params: Json) => void>>();
let nextRequest = 0;
let hostContext: HostContext = {};
let teardown: () => void = () => {};

const post = (message: Json) => window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*");

/** Asks Nodex for something. Rejects with the reason Nodex gives. */
export function request(method: string, params: Json = {}): Promise<unknown> {
  const id = ++nextRequest;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    post({ id, method, params });
  });
}

/** Listens to one of Nodex's notifications. */
export function listen(method: string, listener: (params: Json) => void): () => void {
  const listeners = notified.get(method) ?? new Set();
  listeners.add(listener);
  notified.set(method, listeners);
  return () => listeners.delete(listener);
}

export const readHostContext = () => hostContext;
export const CONTEXT_CHANGED = "ui/notifications/host-context-changed";

window.addEventListener("message", ({ source, data }: MessageEvent<unknown>) => {
  if (source !== window.parent || !isRecord(data) || data.jsonrpc !== "2.0") return;
  const { id, method, params } = data;
  if (typeof method !== "string") {
    const pending = waiting.get(id as number);
    if (!pending) return;
    waiting.delete(id as number);
    if (isRecord(data.error)) pending.reject(new Error(String(data.error.message)));
    else pending.resolve(data.result);
    return;
  }
  const input = isRecord(params) ? params : {};
  if (method === "ui/resource-teardown") {
    teardown();
    post({ id, result: {} });
    return;
  }
  if (method === CONTEXT_CHANGED) hostContext = { ...hostContext, ...input };
  for (const listener of notified.get(method) ?? []) listener(input);
});

/** Opens the connection. Nodex accepts other requests once this resolves. */
export async function connect(onTeardown: () => void): Promise<void> {
  teardown = onTeardown;
  const opened = await request("ui/initialize", {
    protocolVersion: "2026-01-26",
    appInfo: { name: "nodex-mod-view", version: "1" },
    appCapabilities: {},
  });
  if (isRecord(opened) && isRecord(opened.hostContext)) hostContext = opened.hostContext;
  post({ method: "ui/notifications/initialized", params: {} });
}

export const onUiEvent = (listener: (event: ModUiEvent) => void) =>
  listen(MOD_UI_METHODS.event, (params) => listener(params as unknown as ModUiEvent));
