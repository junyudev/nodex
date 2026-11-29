import { NodexButton } from "@/components/ui/button";
import { PageEmptyState } from "@/components/ui/section-header";
import { AppComponentRequirement } from "@/features/app-components/app-component-requirement";
import { providerComponentReadiness } from "@/features/app-components/provider-component-setup";
import { useAppComponent } from "@/features/app-components/use-app-components";
import { useIntl } from "@/lib/i18n";
import { useAgentRuntimeProviders } from "@/lib/use-agent-runtime-providers";
import type { CustomizeNavigation } from "../customize-navigation";

/** What Customize knows about Codex, which alone serves the ChatGPT directory and marketplaces. */
function useCodexPluginsState() {
  const codex = useAgentRuntimeProviders().data?.find(({ instanceId }) => instanceId === "codex");
  const component = useAppComponent("codex");
  const readiness = providerComponentReadiness(component);
  return {
    codex,
    component,
    unavailable:
      codex?.componentUnavailableReason !== undefined ||
      (!codex?.installed && (readiness === "installing" || readiness === "failed")),
  };
}

/** Whether Codex can serve its own part of Customize: the ChatGPT directory and its marketplaces. */
export const useCodexPluginsUnavailable = (): boolean => useCodexPluginsState().unavailable;

/**
 * Stands in for the parts of Customize that only Codex serves. Mods, Skills and MCP servers keep
 * working without it.
 */
export function CodexRequiredState({ navigation }: { readonly navigation: CustomizeNavigation }) {
  const intl = useIntl();
  const { codex, component } = useCodexPluginsState();
  const external = codex?.componentUnavailableReason === "external-unusable";
  return (
    <PageEmptyState
      title={intl.formatMessage({
        id: "plugins.pluginsRoute.needsCodex",
        defaultMessage: "The ChatGPT directory needs Codex",
      })}
      description={
        external
          ? codex.message
          : intl.formatMessage({
              id: "plugins.pluginsRoute.installDescription",
              defaultMessage:
                "Install Codex to browse the ChatGPT directory and Codex marketplaces. Your Mods work without it.",
            })
      }
      actions={
        external ? (
          <NodexButton size="xs" variant="secondary" onClick={navigation.onOpenAgentsSettings}>
            {intl.formatMessage({
              id: "conversation.agentReadinessNotice.settings",
              defaultMessage: "Settings",
            })}
          </NodexButton>
        ) : component ? (
          <AppComponentRequirement id={component.id} />
        ) : null
      }
    />
  );
}
