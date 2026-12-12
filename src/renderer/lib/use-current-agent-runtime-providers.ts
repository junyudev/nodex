import { useMemo } from "react";
import { useModelPolicy } from "@/features/model-policy/model-policy";
import { projectModelPolicyCatalog } from "../../shared/model-policy";
import { isHostedChat } from "./hosted-chat";
import { useAgentRuntimeProviders } from "./use-agent-runtime-providers";

/** Reproject the cached inventory as soon as the current Profile's policy changes. */
export function useCurrentAgentRuntimeProviders() {
  const catalog = useAgentRuntimeProviders();
  const { settings, isLoading, error } = useModelPolicy();
  const canProject = !isHostedChat() && !isLoading && !error;
  const data = useMemo(
    () =>
      catalog.data && canProject ? projectModelPolicyCatalog(catalog.data, settings) : catalog.data,
    [catalog.data, canProject, settings],
  );
  return { ...catalog, data };
}
