import { subscribeProviderComponentReadiness } from "@/features/app-components/use-app-components";
import { getIntl } from "@/lib/i18n";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "@/components/ui/toast";
import { publishAgentCatalogRefresh, subscribeAgentCatalogRefresh } from "./agent-catalog-refresh";
import { agentRuntimeRuntime } from "./agent-runtime-runtime";
import { readableIpcError } from "./ipc-error-message";
import { queryKeys } from "./query-keys";
import { resolveRendererTransport } from "./renderer-transport";

export const agentRuntimeProvidersQueryOptions = () =>
  queryOptions({
    queryKey: queryKeys.agentRuntime.providers(),
    // Main owns the identity-checked catalog. Opening a picker must not force discovery.
    queryFn: () => agentRuntimeRuntime.catalog({ waitForChecks: false }),
    staleTime: 0,
  });

/** Reuse the last projection while Main refreshes it, including after Agent settings change. */
export function useAgentRuntimeProviders() {
  const client = useQueryClient();
  useEffect(() => {
    const transport = resolveRendererTransport();
    const invalidate = () => {
      void client.invalidateQueries({
        queryKey: queryKeys.agentRuntime.providers(),
        exact: true,
      });
    };
    const stopSettings = transport.subscribeAgentSettingsChanges(invalidate);
    const stopPolicy = transport.subscribeModelPolicyChanges(invalidate);
    const stopCatalog = subscribeAgentCatalogRefresh(invalidate);
    const stopReadiness = subscribeProviderComponentReadiness(invalidate);
    return () => {
      stopSettings();
      stopPolicy();
      stopCatalog();
      stopReadiness();
    };
  }, [client]);
  return useQuery(agentRuntimeProvidersQueryOptions());
}

/** Asks every Agent to check its models again, and publishes what they report. */
export function useRefreshAgentRuntimeProviders() {
  const client = useQueryClient();
  return () =>
    void agentRuntimeRuntime
      .catalog({ refresh: true })
      .then((providers) => client.setQueryData(queryKeys.agentRuntime.providers(), providers))
      .catch((error: unknown) =>
        toast.danger(
          readableIpcError(
            error,
            getIntl().formatMessage({
              id: "lib.useAgentRuntimeProviders.toast.checkFailed",
              defaultMessage: "Agents could not be checked",
            }),
          ),
        ),
      );
}

/**
 * Asks one Agent which models its account offers now, and settles once it has answered. An answer
 * that never reached its models is a failure: the list shown may be out of date.
 */
export function useRefreshAgentModels(instanceId: string) {
  return useMutation({
    mutationFn: async () => {
      const providers = await agentRuntimeRuntime.catalog({
        instanceIds: [instanceId],
        refresh: true,
        waitForChecks: true,
      });
      const provider = providers.find((entry) => entry.instanceId === instanceId);
      if (!provider || provider.status === "error" || provider.modelsProvisional)
        throw new Error(provider?.status === "error" ? provider.message : "");
    },
    onError: (error) =>
      toast.danger(
        getIntl().formatMessage({
          id: "lib.useRefreshAgentModels.failed",
          defaultMessage: "Couldn’t refresh models. This list may be out of date.",
        }),
        { description: readableIpcError(error, "") || undefined },
      ),
    onSettled: publishAgentCatalogRefresh,
  });
}
