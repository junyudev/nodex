import type { QueryKey } from "@tanstack/react-query";
import { spaceQueryKey } from "./renderer-space";
import type { PluginContext } from "../../shared/codex-plugin-management";

/**
 * Plugin replies are kept by what the person is looking at: a host and a Project. Main fences
 * every reply to its current Codex session, account and Project sources, and its change events
 * say when held replies must be revalidated or discarded, so reopening Plugins can paint from
 * the cache while it revalidates.
 */
export const pluginManagementKeys = {
  all: (hostId: string) => spaceQueryKey(["plugin-management", hostId] as const),
  scope: (context: PluginContext) =>
    spaceQueryKey(["plugin-management", context.hostId, context.projectId] as const),
  resource: (context: PluginContext, resource: string, args: unknown = null) =>
    [...pluginManagementKeys.scope(context), resource, args] as const,
};

/** The Project and resource a plugin query key names, if it is one. */
export function pluginQueryParts(queryKey: QueryKey): {
  readonly hostId: string;
  readonly projectId: string | null;
  readonly resource: string;
} | null {
  // Measured per call: the Space prefix is bound after this module loads.
  const scopeLength = pluginManagementKeys.scope({ hostId: "", projectId: null }).length;
  if (queryKey[scopeLength - 3] !== "plugin-management" || queryKey.length <= scopeLength)
    return null;
  return {
    hostId: String(queryKey[scopeLength - 2]),
    projectId: (queryKey[scopeLength - 1] as string | null) ?? null,
    resource: String(queryKey[scopeLength]),
  };
}
