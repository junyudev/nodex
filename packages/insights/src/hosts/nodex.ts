import { fromUsageHistory, type UsageHistory } from "../data";
import type { HistoryAccess, InsightsHost } from "../host";
import { localPreferences } from "../host";
import { setLocale } from "../i18n";

/** The parts of the MCP Apps host context Insights follows. */
interface HostContext {
  readonly theme?: "light" | "dark";
  readonly locale?: string;
  readonly timeZone?: string;
  readonly styles?: { readonly variables?: Readonly<Record<string, string>> };
}

interface CallToolResult {
  readonly isError?: boolean;
  readonly structuredContent?: unknown;
  readonly content?: readonly { readonly type: string; readonly text?: string }[];
}

type Pending = { resolve(value: unknown): void; reject(error: Error): void };

/** JSON-RPC with the Nodex window that holds this view. */
function connect(onContext: (context: HostContext) => void) {
  const pending = new Map<number, Pending>();
  let nextId = 0;
  const post = (message: object) => window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
  window.addEventListener("message", ({ source, data }) => {
    if (source !== window.parent || data?.jsonrpc !== "2.0") return;
    if (data.method === undefined) {
      const waiter = pending.get(data.id);
      if (!waiter) return;
      pending.delete(data.id);
      if (data.error) waiter.reject(new Error(String(data.error.message ?? "Request failed")));
      else waiter.resolve(data.result);
      return;
    }
    if (data.method === "ui/notifications/host-context-changed") onContext(data.params ?? {});
    if (data.method === "ui/resource-teardown") post({ id: data.id, result: {} });
  });
  const request = <Result>(method: string, params?: object) =>
    new Promise<Result>((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve: (value) => resolve(value as Result), reject });
      post({ id, method, params });
    });
  return { request, notify: (method: string) => post({ method }) };
}

function applyContext(context: HostContext) {
  const root = document.documentElement;
  if (context.theme) {
    root.dataset.theme = context.theme;
    root.style.colorScheme = context.theme;
  }
  for (const [token, value] of Object.entries(context.styles?.variables ?? {})) {
    if (token.startsWith("--")) root.style.setProperty(token, value);
  }
  if (context.locale) setLocale(context.locale);
}

/** Inside Nodex: a Mod view that reads usage history through the Nodex tool its Mod declares. */
export async function connectNodexHost(): Promise<InsightsHost> {
  const bridge = connect(applyContext);
  const initialized = await bridge.request<{ readonly hostContext?: HostContext }>(
    "ui/initialize",
    {
      appInfo: { name: "insights", version: "1.0.0" },
      appCapabilities: {},
      protocolVersion: "2026-01-26",
    },
  );
  const context = initialized.hostContext ?? {};
  applyContext(context);
  bridge.notify("ui/notifications/initialized");
  const timeZone = context.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

  return {
    kind: "nodex",
    timeZone,
    span: null,
    origins: true,
    async load(origin) {
      const result = await bridge.request<CallToolResult>("app.jyu.nodex/tools/call", {
        name: "get_usage_history",
        arguments: { timeZone, origin },
      });
      if (result.isError || typeof result.structuredContent !== "object") {
        throw new Error(result.content?.[0]?.text ?? "Usage history is unavailable.");
      }
      const history = result.structuredContent as UsageHistory;
      return {
        access: history.access,
        scan: history.scan,
        data: fromUsageHistory(history),
        readMs: Date.now(),
      };
    },
    async setAccess(granted) {
      const result = await bridge.request<{ readonly access: HistoryAccess }>(
        "app.jyu.nodex/access/set",
        { access: "agent-history", granted },
      );
      return result.access;
    },
    async copyImage(pngDataUrl) {
      await bridge.request("app.jyu.nodex/clipboard/write", { image: pngDataUrl });
    },
    async saveImage(pngDataUrl, fileName) {
      const result = await bridge.request<{ readonly status: "saved" | "cancelled" }>(
        "app.jyu.nodex/files/save",
        { dataUrl: pngDataUrl, suggestedName: fileName, mimeType: "image/png" },
      );
      return result.status;
    },
    async openLink(url) {
      await bridge.request("ui/open-link", { url });
    },
    preferences: localPreferences,
  };
}
