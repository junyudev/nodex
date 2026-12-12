import {
  automaticDefaultModel,
  isModelOn,
  type ModelPolicy,
  type PolicyProvider,
} from "../../shared/model-policy";

export interface CreditWork {
  /** The chat the work belongs to; subagents of one chat count once. */
  readonly rootThreadId: string;
  readonly instanceId: string;
  readonly model: string;
}

interface CreditProvider extends PolicyProvider {
  readonly models: readonly { readonly slug: string; readonly name: string }[];
}

export interface StoppedCreditWork {
  readonly chats: number;
  /** The models that work runs on, by name. */
  readonly models: readonly string[];
  /** Whether a chat stops although its own model stays on. */
  readonly stopsAllowedModels: boolean;
}

/**
 * What a policy change would stop, so the person can be asked first. Claude applies restrictions
 * per process, so narrowing any Nodex Claude model restarts every Claude chat on that instance.
 */
export function creditWorkStoppedBy(input: {
  readonly work: readonly CreditWork[];
  readonly providers: readonly CreditProvider[];
  readonly current: ModelPolicy;
  readonly next: ModelPolicy;
}): StoppedCreditWork | null {
  const { work, providers, current, next } = input;
  const providerOf = (instanceId: string) =>
    providers.find((provider) => provider.instanceId === instanceId);
  const narrowsClaude = (provider: CreditProvider) =>
    provider.driver === "claudeAgent" &&
    provider.models.some(
      ({ slug }) => isModelOn(current, provider, slug) && !isModelOn(next, provider, slug),
    );
  const stopped = work.flatMap((item) => {
    const provider = providerOf(item.instanceId);
    if (!provider) return [];
    const ownModelOff = !isModelOn(next, provider, item.model);
    return ownModelOff || narrowsClaude(provider) ? [{ item, provider, ownModelOff }] : [];
  });
  if (stopped.length === 0) return null;
  return {
    chats: new Set(stopped.map(({ item }) => item.rootThreadId)).size,
    models: [
      ...new Set(
        stopped.map(
          ({ item, provider }) =>
            provider.models.find(({ slug }) => slug === item.model)?.name ?? item.model,
        ),
      ),
    ],
    stopsAllowedModels: stopped.some(({ ownModelOff }) => !ownModelOff),
  };
}

/** An Automation as a policy change reads it: which model of which Agent it runs. */
interface AutomationOnModel {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly model: string | null;
  readonly backendBinding: { readonly instanceId: string };
}

interface ModelCatalogProvider extends CreditProvider {
  readonly models: readonly {
    readonly slug: string;
    readonly name: string;
    readonly isDefault?: boolean | undefined;
    readonly isRecommended?: boolean | undefined;
  }[];
}

export interface StoppedAutomations<A extends AutomationOnModel> {
  /** Active Automations whose model the change turns off. */
  readonly automations: readonly A[];
  /** The turned-off models they use, by name. */
  readonly models: readonly string[];
  /** The one model they can all move to instead, when they share an Agent with one left on. */
  readonly replacement: { readonly slug: string; readonly name: string } | null;
}

/** How many Automations, active or paused, name a model of an Agent. */
export function automationsOnModel(
  automations: readonly AutomationOnModel[],
  instanceId: string,
  slug: string,
): number {
  return automations.filter(
    (automation) =>
      automation.status !== "DELETED" &&
      automation.backendBinding.instanceId === instanceId &&
      automation.model === slug,
  ).length;
}

/**
 * The Automations a policy change would stop from starting, so Settings can ask first and offer to
 * move them. An Automation that names no model follows its Agent's default and is never stopped.
 */
export function automationsStoppedBy<A extends AutomationOnModel>(input: {
  readonly automations: readonly A[];
  readonly providers: readonly ModelCatalogProvider[];
  readonly current: ModelPolicy;
  readonly next: ModelPolicy;
}): StoppedAutomations<A> | null {
  const { automations, providers, current, next } = input;
  const stopped = automations.flatMap((automation) => {
    if (automation.status !== "ACTIVE" || !automation.model) return [];
    const provider = providers.find(
      (candidate) => candidate.instanceId === automation.backendBinding.instanceId,
    );
    if (!provider) return [];
    const turnedOff =
      isModelOn(current, provider, automation.model) &&
      !isModelOn(next, provider, automation.model);
    return turnedOff ? [{ automation, provider }] : [];
  });
  if (stopped.length === 0) return null;
  const agents = new Set(stopped.map(({ provider }) => provider.instanceId));
  const provider = stopped[0]!.provider;
  const replacement =
    agents.size === 1
      ? (automaticDefaultModel(next, provider) ??
        provider.models.find(({ slug }) => isModelOn(next, provider, slug)))
      : undefined;
  return {
    automations: stopped.map(({ automation }) => automation),
    models: [
      ...new Set(
        stopped.map(
          ({ automation, provider: owner }) =>
            owner.models.find(({ slug }) => slug === automation.model)?.name ??
            automation.model ??
            "",
        ),
      ),
    ],
    replacement: replacement ? { slug: replacement.slug, name: replacement.name } : null,
  };
}
