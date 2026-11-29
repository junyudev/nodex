import { LruCache } from "./lru-cache";
import { invokeRendererControl } from "./renderer-command";

type AssistantStreamingDebugFields = Record<string, unknown>;

const ASSISTANT_STREAMING_DEBUG_MESSAGE = "Assistant streaming debug";
let stateKeys: LruCache<string, string> | undefined;

export function enableAssistantStreamingDebug(): void {
  stateKeys ??= new LruCache(1024);
}

export function isAssistantStreamingDebugEnabled(): boolean {
  return stateKeys !== undefined;
}

function sendAssistantStreamingDebugLog(
  phase: string,
  fields: AssistantStreamingDebugFields,
): void {
  if (typeof window === "undefined" || typeof window.api?.invoke !== "function") {
    return;
  }

  void invokeRendererControl("diagnostics:renderer-log", {
    message: ASSISTANT_STREAMING_DEBUG_MESSAGE,
    fields: {
      phase,
      ...fields,
    },
  }).catch(() => undefined);
}

export function logAssistantStreamingDebugState(
  phase: string,
  key: string,
  stateKey: string,
  fields: AssistantStreamingDebugFields = {},
): void {
  if (!stateKeys || stateKeys.get(key) === stateKey) {
    return;
  }

  stateKeys.set(key, stateKey);
  sendAssistantStreamingDebugLog(phase, fields);
}
