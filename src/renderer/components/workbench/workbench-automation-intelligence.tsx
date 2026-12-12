import { CODEX_AGENT_BACKEND_BINDING } from "../../../shared/agent-backend";
import { agentDefinition } from "../../../shared/agents/registry";
import { FormattedMessage, useIntl } from "@/lib/i18n";
import { AgentModelPicker } from "@/components/shared/agent-runtime/agent-model-picker";
import type { AgentIntelligenceDropdownProps } from "@/components/shared/agent-runtime/agent-intelligence-dropdown";
import { defaultModelPresentation } from "@/lib/default-model-presentation";
import { listedModelCatalog } from "@/lib/listed-agent-model-catalog";
import {
  projectAgentRuntimeModel,
  resolveProjectedDefaultModel,
} from "@/lib/agent-runtime-model-selection";
import { useCurrentAgentRuntimeProviders } from "@/lib/use-current-agent-runtime-providers";
import { automaticModelCatalog } from "../../../shared/model-policy";
import {
  NodexDropdownMenu,
  NodexDropdownItem,
  NodexDropdownSelectedIcon,
  NodexSettingsDropdownTrigger,
} from "@/components/ui/dropdown";
import { useAgentInstances } from "@/features/local-conversation/use-agent-instances";
import {
  DEFAULT_AUTOMATION_INTELLIGENCE,
  type WorkbenchAutomationDraft,
} from "./workbench-automation-draft";
import { normalizeCodexServiceTier } from "../../../shared/codex-service-tier";

interface AutomationDraftEditor {
  readonly draft: WorkbenchAutomationDraft;
  readonly onChange: (draft: WorkbenchAutomationDraft) => void;
}

/** The Agents an automation can run with, and switching between them. */
export function useAutomationAgent({ draft, onChange }: AutomationDraftEditor) {
  const intl = useIntl();
  const { instances } = useAgentInstances();
  const binding = draft.backendBinding;
  const value = binding.instanceId;
  const definition = agentDefinition(binding.driver);
  const modelSource = definition.capabilities.automation?.modelSource;
  const defaultBinding = CODEX_AGENT_BACKEND_BINDING;
  const defaultDefinition = agentDefinition(defaultBinding.driver);
  const scheduled = instances.filter(
    ({ enabled, binding }) =>
      enabled &&
      binding.instanceId !== defaultBinding.instanceId &&
      agentDefinition(binding.driver).capabilities.automation !== undefined,
  );
  const current = instances.find((instance) => instance.binding.instanceId === value);
  const label =
    current?.label ??
    (modelSource === "discovery" || modelSource === "account"
      ? intl.formatMessage({
          id: "workbench.workbenchAutomationIntelligence.unavailableAgent",
          defaultMessage: "Unavailable Agent",
        })
      : definition.label);
  const options = [
    { value: defaultBinding.instanceId, label: defaultDefinition.label },
    ...scheduled.map((instance) => ({
      value: instance.binding.instanceId,
      label: instance.label,
    })),
  ];
  const select = (next: string) => {
    if (next === value) return;
    const backendBinding =
      next === defaultBinding.instanceId
        ? defaultBinding
        : scheduled.find((instance) => instance.binding.instanceId === next)?.binding;
    if (!backendBinding) return;
    onChange({
      ...draft,
      backendBinding,
      ...DEFAULT_AUTOMATION_INTELLIGENCE,
      localEnvironmentConfigPath: "",
    });
  };
  return { label, value, options, select };
}

export type AutomationAgent = ReturnType<typeof useAutomationAgent>;

export function AutomationAgentDropdown({
  agent,
  disabled,
}: {
  readonly agent: AutomationAgent;
  readonly disabled: boolean;
}) {
  const intl = useIntl();
  return (
    <NodexDropdownMenu
      disabled={disabled}
      triggerButton={
        <NodexSettingsDropdownTrigger
          aria-label={intl.formatMessage({
            id: "workbench.workbenchAutomationIntelligence.agent",
            defaultMessage: "Automations agent",
          })}
        >
          {agent.label}
        </NodexSettingsDropdownTrigger>
      }
    >
      {agent.options.map((option) => (
        <NodexDropdownItem
          key={option.value}
          onSelect={() => agent.select(option.value)}
          rightSlot={option.value === agent.value ? <NodexDropdownSelectedIcon /> : null}
        >
          {option.label}
        </NodexDropdownItem>
      ))}
    </NodexDropdownMenu>
  );
}

/** The model, effort and modes a task that starts new chats runs its Agent with. */
export function AutomationModelPicker({
  agent,
  draft,
  disabled,
  onChange,
}: AutomationDraftEditor & { readonly agent: AutomationAgent; readonly disabled: boolean }) {
  const intl = useIntl();
  const inventory = useCurrentAgentRuntimeProviders();
  const binding = draft.backendBinding;
  const modelSource = agentDefinition(binding.driver).capabilities.automation?.modelSource;
  const usesAppServer = modelSource === "appServer";
  const provider = inventory.data?.find(({ instanceId }) => instanceId === binding.instanceId);
  const discovered =
    modelSource === "account"
      ? Boolean(provider?.models.length && provider.auth.status !== "unauthenticated")
      : modelSource !== "discovery" || provider?.discovery?.status === "ready";
  const offered =
    provider && discovered ? (automaticModelCatalog([provider])[0]?.models ?? []) : [];
  const models = provider ? offered.map((model) => projectAgentRuntimeModel(provider, model)) : [];
  const defaultModel = resolveProjectedDefaultModel(offered);
  const defaultChoice = defaultModelPresentation(intl, defaultModel?.name);
  // An event trigger keeps an exact model; saving one without a choice fixes today's default.
  const floats = draft.trigger.kind !== "event";
  const model = draft.model || (floats ? "" : (defaultModel?.slug ?? ""));
  const selection = {
    kind: binding.driver,
    model,
    reasoningEffort: draft.reasoningEffort || "default",
    serviceTier: usesAppServer ? normalizeCodexServiceTier(draft.serviceTier) : null,
  };
  const onSelectionChange: AgentIntelligenceDropdownProps["onSelectionChange"] = (next) => {
    const model = models.find(({ id }) => id === next.model);
    if (!model) return;
    const effort = [next.reasoningEffort, model.defaultReasoningEffort].find((reasoningEffort) =>
      model.supportedReasoningEfforts.some((option) => option.reasoningEffort === reasoningEffort),
    );
    onChange({
      ...draft,
      model: next.model,
      reasoningEffort: effort ?? "",
      serviceTier: usesAppServer ? (next.serviceTier ?? "") : "",
    });
  };
  const picker = (
    <AgentModelPicker
      disabled={disabled}
      models={models}
      catalog={{
        ...listedModelCatalog({
          binding,
          label: agent.label,
          models,
          selection,
          onSelectionChange,
        }),
        loading: inventory.isPending,
      }}
      options={models.some(({ id }) => id === model) ? "all" : "none"}
      triggerStyle="settings"
      selection={selection}
      onSelectionChange={onSelectionChange}
      allowInherit={floats}
      inheritance={model === "" ? "inherited" : "explicit"}
      inheritLabel={defaultChoice.label}
      inheritHint={defaultChoice.detail}
      onInherit={() => onChange({ ...draft, ...DEFAULT_AUTOMATION_INTELLIGENCE })}
    />
  );
  if (inventory.isPending || discovered) return picker;
  return (
    <span className="flex min-w-0 flex-col items-end gap-1">
      {picker}
      <span className="text-xs text-token-description-foreground">
        <FormattedMessage
          id="workbench.workbenchAutomationIntelligence.connectAgent"
          defaultMessage="Connect {agent} in Settings to choose its model."
          values={{ agent: agent.label }}
        />
      </span>
    </span>
  );
}
