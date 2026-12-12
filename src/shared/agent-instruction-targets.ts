import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import type { InstructionTarget } from "./agent-instructions-settings.ts";
import { agentDefinition } from "./agents/registry.ts";
import { automaticModelCatalog, spendsNodexCredit } from "./model-policy.ts";

type Provider = AgentRuntimeOperations["providers.read"]["output"][number];
/** What deciding a target needs of the live catalog, the one `list_agent_models` reads. */
export type InstructionTargetProvider = Pick<
  Provider,
  | "instanceId"
  | "driver"
  | "source"
  | "displayName"
  | "enabled"
  | "installed"
  | "availability"
  | "models"
>;

/** Why an instruction's target cannot take work now. */
export type InstructionTargetProblem =
  | "unknown-agent"
  | "agent-off"
  | "unknown-model"
  | "model-off"
  | "spends-credit";

export type InstructionTargetStatus =
  | {
      readonly status: "ready";
      /** The Agent's name, as Agents see it in `list_agent_models`. */
      readonly agentLabel: string;
      /** The chosen model's name, or null for the Agent's default model. */
      readonly modelLabel: string | null;
    }
  | {
      readonly status: "unavailable";
      readonly problem: InstructionTargetProblem;
      /** The Agent's name when it is still configured. */
      readonly agentLabel: string | null;
    };

export function instructionAgentLabel(provider: Pick<Provider, "displayName" | "driver">): string {
  return provider.displayName ?? agentDefinition(provider.driver).label;
}

/** Standing instructions never spend Nodex credits, as automatic model choices never do. */
const spendsCredit = (model: Provider["models"][number]) => model.policy?.spendsCredit === true;

/**
 * Whether a hand-off or review target can run now: its Agent is configured, on and installed,
 * and its model, when one is chosen, is listed, on under the Profile's model policy, and paid
 * for by the Agent's own account rather than Nodex credits. Without a chosen model, the Agent
 * needs a model of that kind for delegation to choose.
 */
export function instructionTargetStatus(
  providers: readonly InstructionTargetProvider[],
  target: InstructionTarget,
): InstructionTargetStatus {
  const provider = providers.find(({ instanceId }) => instanceId === target.providerInstanceId);
  if (!provider) return { status: "unavailable", problem: "unknown-agent", agentLabel: null };
  const agentLabel = instructionAgentLabel(provider);
  if (!provider.enabled || !provider.installed || provider.availability === "unavailable")
    return { status: "unavailable", problem: "agent-off", agentLabel };
  if (target.model === null)
    return automaticModelCatalog([provider])[0]?.models.some((model) => !spendsCredit(model))
      ? { status: "ready", agentLabel, modelLabel: null }
      : {
          status: "unavailable",
          problem: spendsNodexCredit(provider) ? "spends-credit" : "model-off",
          agentLabel,
        };
  const model = provider.models.find(({ slug }) => slug === target.model);
  if (!model) return { status: "unavailable", problem: "unknown-model", agentLabel };
  if (model.policy?.on === false)
    return { status: "unavailable", problem: "model-off", agentLabel };
  if (spendsCredit(model)) return { status: "unavailable", problem: "spends-credit", agentLabel };
  return { status: "ready", agentLabel, modelLabel: model.name };
}

/** The `describeTarget` an instruction recipient needs, read from one catalog snapshot. */
export function describeInstructionTarget(
  providers: readonly InstructionTargetProvider[],
): (target: InstructionTarget) => string | null {
  return (target) => {
    const status = instructionTargetStatus(providers, target);
    return status.status === "ready" ? status.agentLabel : null;
  };
}
