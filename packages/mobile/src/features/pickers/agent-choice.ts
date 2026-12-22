import type { AgentCatalog, AgentChoice, AgentEffort, AgentModel } from "@nodex/mobile-protocol";

import type { ChatAgentChange } from "../../runtime";

const NO_EFFORTS: readonly AgentEffort[] = [];

/** A model by its identity alone, whatever effort it runs at. */
export type AgentModelChoice = Pick<AgentChoice, "providerInstanceId" | "model">;

export const sameModel = (left: AgentModelChoice, right: AgentModelChoice): boolean =>
  left.providerInstanceId === right.providerInstanceId && left.model === right.model;

const modelOf = (catalog: AgentCatalog | null, choice: AgentModelChoice): AgentModel | undefined =>
  catalog?.providers
    .find((provider) => provider.instanceId === choice.providerInstanceId)
    ?.models.find((model) => model.id === choice.model);

/** The reasoning efforts a choice's model offers; none when it offers no choice or isn't known. */
export const offeredEfforts = (
  catalog: AgentCatalog | null,
  choice: AgentChoice | null,
): readonly AgentEffort[] => (choice && modelOf(catalog, choice)?.efforts) || NO_EFFORTS;

/**
 * A choice at the effort it would really run at: `picked` or else its own while its model offers
 * that one, else the model's own. Until the catalog names the model, the choice stands as it is.
 */
export const atOfferedEffort = (
  catalog: AgentCatalog | null,
  choice: AgentChoice,
  picked: string | null = null,
): AgentChoice => {
  const model = modelOf(catalog, choice);
  if (!model) return choice;
  const offers = (effort: string | null | undefined) =>
    model.efforts.some((offered) => offered.id === effort);
  const reasoningEffort = offers(picked)
    ? picked
    : offers(choice.reasoningEffort)
      ? choice.reasoningEffort
      : model.defaultEffort;
  return reasoningEffort === choice.reasoningEffort ? choice : { ...choice, reasoningEffort };
};

/** The choice that takes effect: the person's own while it still exists, else the Host's default. */
export const effectiveAgentChoice = (
  catalog: AgentCatalog | null,
  chosen: AgentChoice | null,
): AgentChoice | null => {
  if (!catalog) return chosen;
  const stillOffered =
    chosen !== null &&
    catalog.providers.some(
      (provider) =>
        provider.instanceId === chosen.providerInstanceId &&
        provider.unavailableReason === null &&
        provider.models.some((model) => model.id === chosen.model),
    );
  const choice = stillOffered ? chosen : catalog.defaultChoice;
  return choice && atOfferedEffort(catalog, choice);
};

/** A model's own name, or its id until the catalog names it. */
export const modelLabel = (catalog: AgentCatalog | null, choice: AgentModelChoice): string =>
  modelOf(catalog, choice)?.label ?? choice.model;

/** A choice as the person reads it: its model's own name, then its effort where it has one. */
export const agentLabel = (catalog: AgentCatalog | null, choice: AgentChoice): string => {
  const effort = offeredEfforts(catalog, choice).find(({ id }) => id === choice.reasoningEffort);
  return [modelLabel(catalog, choice), effort?.label].filter(Boolean).join(" · ");
};

/** The Composer chip's words: what a chat started now would run on. */
export const agentChipLabel = (
  catalog: AgentCatalog | null,
  chosen: AgentChoice | null,
): string => {
  const choice = effectiveAgentChoice(catalog, chosen);
  return choice ? agentLabel(catalog, choice) : "Agent";
};

/** What the person changed for a chat's next messages; null leaves that part to the chat. */
export interface ChatAgentPick {
  readonly model: AgentModelChoice | null;
  readonly reasoningEffort: string | null;
}

/** Moves a pick to another model. An effort picked for one Agent says nothing about the next one. */
export const pickChatModel = (
  reported: AgentChoice,
  pick: ChatAgentPick | null,
  model: AgentModelChoice,
): ChatAgentPick => {
  const from = pick?.model ?? reported;
  const sameAgent = from.providerInstanceId === model.providerInstanceId;
  return { model, reasoningEffort: (sameAgent && pick?.reasoningEffort) || null };
};

/**
 * What a chat's next message runs on: what its host reports, changed by the person's pick. The
 * effort in force follows to another model of the same Agent that offers it, while another Agent
 * starts at its model's own. A picked model that is no longer offered stays picked, so its host
 * says why it cannot run instead of the chat quietly keeping the last one.
 */
export const nextChatAgent = (
  catalog: AgentCatalog | null,
  reported: AgentChoice,
  pick: ChatAgentPick | null,
): AgentChoice => {
  const model = pick?.model;
  const moved =
    !model || sameModel(model, reported)
      ? reported
      : {
          ...model,
          reasoningEffort:
            model.providerInstanceId === reported.providerInstanceId
              ? reported.reasoningEffort
              : null,
        };
  return atOfferedEffort(catalog, moved, pick?.reasoningEffort);
};

/**
 * What a message asks its host to change. A message that keeps the model never names it, so one
 * chosen on a desktop meanwhile is not undone.
 */
export const chatAgentChange = (reported: AgentChoice, next: AgentChoice): ChatAgentChange => {
  if (!sameModel(reported, next)) return { agent: next };
  return next.reasoningEffort === reported.reasoningEffort
    ? {}
    : { reasoningEffort: next.reasoningEffort };
};

/**
 * What is left of a pick its host does not run at yet; null once it runs at all of it. An effort
 * the chat's model does not offer goes too, or it would return with a model chosen later elsewhere.
 */
export const outstandingPick = (
  catalog: AgentCatalog | null,
  reported: AgentChoice,
  pick: ChatAgentPick,
): ChatAgentPick | null => {
  // An effort picked with a model waits for that model.
  if (pick.model && !sameModel(pick.model, reported)) return pick;
  const effort = pick.reasoningEffort;
  if (effort === null || effort === reported.reasoningEffort) return null;
  const model = modelOf(catalog, reported);
  if (model && !model.efforts.some((offered) => offered.id === effort)) return null;
  return pick.model ? { model: null, reasoningEffort: effort } : pick;
};
