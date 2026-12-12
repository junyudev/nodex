import { resolveProjectedDefaultModel } from "@/lib/agent-runtime-model-selection";
import type { AgentRuntimeProvider } from "@/features/local-conversation/agent-runtime-conversation-adapter";
import { automaticModelCatalog, isRecommendedModel } from "../../../shared/model-policy";
import type { InstructionTarget } from "../../../shared/agent-instructions-settings";
import { instructionAgentLabel } from "../../../shared/agent-instruction-targets";

type ProviderModel = AgentRuntimeProvider["models"][number];
export type InstructionModelOption = NonNullable<
  NonNullable<ProviderModel["capabilities"]>["optionDescriptors"]
>[number];

export interface InstructionTargetModel {
  readonly slug: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly isRecommended: boolean;
  readonly options: readonly InstructionModelOption[];
}

/** An Agent work can be handed to, with the models it can run now. */
export interface InstructionTargetAgent {
  readonly instanceId: string;
  readonly driver: string;
  readonly label: string;
  readonly models: readonly InstructionTargetModel[];
}

function canRun(provider: AgentRuntimeProvider): boolean {
  return provider.enabled && provider.installed && provider.availability !== "unavailable";
}

/**
 * The Agents and models a hand-off or review can name: those on and installed now, paid for by
 * the Agent's own account. Standing instructions never spend Nodex credits.
 */
export function instructionTargetAgents(
  providers: readonly AgentRuntimeProvider[],
): InstructionTargetAgent[] {
  return automaticModelCatalog(providers.filter(canRun)).flatMap((provider) => {
    const models = provider.models;
    if (models.length === 0) return [];
    return [
      {
        instanceId: provider.instanceId,
        driver: provider.driver,
        label: instructionAgentLabel(provider),
        models: models.map((model) => ({
          slug: model.slug,
          name: model.name,
          isDefault: model.isDefault === true,
          isRecommended: isRecommendedModel(model),
          options: model.capabilities?.optionDescriptors ?? [],
        })),
      },
    ];
  });
}

/** The model a target runs: the chosen one, or the Agent's default when none is chosen. */
export function targetModel(
  agent: InstructionTargetAgent | undefined,
  model: string | null,
): InstructionTargetModel | null {
  if (!agent) return null;
  if (model !== null) return agent.models.find(({ slug }) => slug === model) ?? null;
  return resolveProjectedDefaultModel(agent.models) ?? null;
}

/** Keeps only the option selections the new model offers, so a target never asks for a choice its model lacks. */
export function fitTargetOptions(
  options: InstructionTarget["options"],
  model: InstructionTargetModel | null,
): InstructionTarget["options"] {
  const fitted: Record<string, string | boolean> = {};
  for (const descriptor of model?.options ?? []) {
    const value = options[descriptor.id];
    if (value === undefined) continue;
    if (
      descriptor.type === "boolean"
        ? typeof value === "boolean"
        : descriptor.options.some(({ id }) => id === value)
    )
      fitted[descriptor.id] = value;
  }
  return fitted;
}

/** The choice a select option makes when the target leaves it to the model's default. */
export function defaultChoice(option: InstructionModelOption): string | null {
  if (option.type !== "select") return null;
  return (option.options.find(({ isDefault }) => isDefault) ?? option.options[0])?.label ?? null;
}

/** The label of a target's choice for one option, falling back to the model's default. */
export function optionChoiceLabel(
  option: InstructionModelOption,
  value: string | boolean | undefined,
): string | null {
  if (option.type !== "select") return null;
  if (typeof value === "string")
    return option.options.find(({ id }) => id === value)?.label ?? null;
  return defaultChoice(option);
}

/** The option that sets how hard a model thinks, whatever its Agent calls it. */
export function reasoningOption(
  model: InstructionTargetModel | null,
): InstructionModelOption | undefined {
  return model?.options.find(
    (option) =>
      option.type === "select" &&
      (option.role === "reasoning" || option.id === "reasoningEffort" || option.id === "effort"),
  );
}

/** A target in one line: its model and how hard it thinks, as in `GPT-6.2-Sol · Extra High`. */
export function targetLine(
  agents: readonly InstructionTargetAgent[],
  target: InstructionTarget,
  defaultModelLabel: string,
): string | null {
  const agent = agents.find(({ instanceId }) => instanceId === target.providerInstanceId);
  if (!agent) return null;
  const model = targetModel(agent, target.model);
  const reasoning = reasoningOption(model);
  const chosen = reasoning && target.model !== null ? target.options[reasoning.id] : undefined;
  const effort = reasoning && chosen !== undefined ? optionChoiceLabel(reasoning, chosen) : null;
  const name = target.model === null ? defaultModelLabel : (model?.name ?? target.model);
  return effort ? `${name} · ${effort}` : name;
}
