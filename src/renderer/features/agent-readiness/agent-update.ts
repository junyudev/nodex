import { useMutation, useMutationState } from "@tanstack/react-query";
import { toast } from "@/components/ui/toast";
import { agentRuntimeRuntime } from "@/lib/agent-runtime-runtime";
import { toastFailure } from "@/lib/failure-toast";
import { useIntl } from "@/lib/i18n";
import { agentDefinition } from "../../../shared/agents/registry";
import type { AgentReadinessProvider } from "../../../shared/agents/readiness";
import { agentUpdateOffer, type AgentUpdateOffer } from "../../../shared/agents/updates";

/** One installation's newer release and the Agents that run on it. */
export interface AgentUpdate {
  readonly offer: AgentUpdateOffer;
  /** The Agent's product name, which its versions belong to. */
  readonly label: string;
  readonly providers: readonly [AgentReadinessProvider, ...AgentReadinessProvider[]];
}

/** What these Agents can update, each installation once however many Agents share it. */
export function agentUpdates(providers: readonly AgentReadinessProvider[]): readonly AgentUpdate[] {
  const updates = new Map<string, AgentUpdate>();
  for (const provider of providers) {
    const definition = agentDefinition(provider.driver);
    const offer = agentUpdateOffer(definition, provider);
    if (!offer) continue;
    const key = `${provider.driver}:${offer.installation}`;
    const shared = updates.get(key);
    updates.set(key, {
      label: definition.label,
      providers: shared ? [...shared.providers, provider] : [provider],
      offer: shared
        ? {
            ...shared.offer,
            models: [...new Set([...shared.offer.models, ...offer.models])],
            running: shared.offer.running || offer.running,
          }
        : offer,
    });
  }
  return [...updates.values()];
}

interface AgentUpdateTarget {
  readonly instanceId: string;
  readonly label: string;
}

const agentUpdateMutationKey = ["agentRuntime", "update"] as const;

/** Updating belongs to the installation, so it goes on when the surface that asked is gone. */
export function useAgentUpdate() {
  const intl = useIntl();
  const { mutateAsync } = useMutation({
    mutationKey: agentUpdateMutationKey,
    networkMode: "always",
    retry: false,
    mutationFn: ({ instanceId }: AgentUpdateTarget) =>
      agentRuntimeRuntime.updateProvider({ instanceId }),
    onSuccess: ({ version }, { label }) => {
      toast.success(
        intl.formatMessage(
          { id: "agentUpdate.updated", defaultMessage: "{label} updated to {version}" },
          { label, version },
        ),
      );
    },
    onError: (cause, { label }) => {
      toastFailure(
        intl.formatMessage(
          { id: "agentUpdate.failed", defaultMessage: "Couldn’t update {label}" },
          { label },
        ),
        cause,
      );
    },
  });
  const asked = useMutationState({
    filters: { mutationKey: agentUpdateMutationKey, exact: true, status: "pending" },
    select: ({ state }) => (state.variables as AgentUpdateTarget | undefined)?.instanceId,
  });
  return {
    /** Settles once the update has ended; its outcome is reported here. */
    start: ({ instanceId, label }: AgentUpdateTarget): Promise<void> =>
      mutateAsync({ instanceId, label }).then(
        () => undefined,
        () => undefined,
      ),
    /** The installation shows its own progress shortly after someone asks for it. */
    running: ({ offer, providers }: AgentUpdate) =>
      offer.running || providers.some(({ instanceId }) => asked.includes(instanceId)),
  };
}
