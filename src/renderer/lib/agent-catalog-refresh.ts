import { WORKBUDDY_INSTANCE_ID } from "../../shared/acp-agent-settings";
import { agentRuntimeRuntime } from "./agent-runtime-runtime";
import { resolveRendererTransport } from "./renderer-transport";

const listeners = new Set<() => void>();

/** An Agent became usable outside the Composer, so open Composers read the catalog again. */
export function publishAgentCatalogRefresh(): void {
  for (const listener of listeners) listener();
}

/** Recheck one signed-in WorkBuddy connection when someone opens its models. */
export function refreshWorkBuddyCatalog(): void {
  void agentRuntimeRuntime
    .catalog({ instanceIds: [WORKBUDDY_INSTANCE_ID], refresh: true })
    .then(publishAgentCatalogRefresh, () => undefined);
}

export function subscribeAgentCatalogRefresh(listener: () => void): () => void {
  listeners.add(listener);
  const stop = resolveRendererTransport().subscribeAgentRuntimeCatalogChanges?.(listener);
  return () => {
    stop?.();
    listeners.delete(listener);
  };
}
