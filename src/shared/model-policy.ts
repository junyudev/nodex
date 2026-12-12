import { workBuddyAgent } from "./agents/workbuddy.ts";
import { agentDefinition } from "./agents/registry.ts";
import { z } from "zod";

/**
 * Profile authority. Entries are exceptions, so newly advertised models follow their provider.
 * Nodex is the one provider with a switch of its own, because it spends credits; every other
 * provider is on while its Agent is, and its models switch one by one. An Agent's default model
 * follows its recommendation until the person chooses one.
 */
export const ModelPolicySchema = z
  .object({
    nodexOff: z.boolean(),
    exceptions: z.array(z.string().min(1)).max(65536),
    agentsMayChooseCredit: z.boolean(),
    workBuddyRateLimits: z.record(z.string(), z.number().positive()).optional(),
    /** The person's default model for each Agent, keyed by `policyAgentKey`. */
    defaultModels: z.record(z.string().min(1), z.string().trim().min(1).max(256)).optional(),
  })
  .strict();
export type ModelPolicy = z.infer<typeof ModelPolicySchema>;
export const DEFAULT_MODEL_POLICY: ModelPolicy = {
  nodexOff: false,
  exceptions: [],
  agentsMayChooseCredit: false,
};
export const MODEL_POLICY_CHANGED_CHANNEL = "model-policy-changed";
export interface PolicyProvider {
  readonly instanceId: string;
  readonly driver: string;
  readonly models?: readonly QuotedModel[] | undefined;
  readonly source?: string | undefined;
  readonly displayName?: string | null | undefined;
}
export type ModelPolicyOrigin = "person" | "nodex-agent" | "agent" | "automatic";
export const spendsNodexCredit = (provider: PolicyProvider): boolean =>
  provider.source === "nodex" || provider.instanceId.startsWith("nodex_");
/** Nodex has one master switch; model identities include the protocol, never the account hash. */
export const policyProviderKey = (provider: PolicyProvider): string =>
  spendsNodexCredit(provider) ? "nodex" : provider.instanceId;
const policyAgentParts = (provider: PolicyProvider): string[] => [
  policyProviderKey(provider),
  ...(spendsNodexCredit(provider) ? [provider.driver] : []),
];
/** One Agent's identity in policy, which outlives a Nodex account change. */
export const policyAgentKey = (provider: PolicyProvider): string =>
  JSON.stringify(policyAgentParts(provider));
export const policyModelKey = (provider: PolicyProvider, model: string): string =>
  JSON.stringify([...policyAgentParts(provider), model]);
export const isProviderOn = (policy: ModelPolicy, provider: PolicyProvider): boolean =>
  !spendsNodexCredit(provider) || !policy.nodexOff;
/** OpenCode's models run on third parties' terms, so a person turns them on; others start on. */
const onByDefault = (provider: PolicyProvider): boolean =>
  agentDefinition(provider.driver).capabilities.modelsOptIn !== true;
export const isWorkBuddy = (provider: PolicyProvider) => provider.driver === workBuddyAgent.driver;
export const isModelSwitchOn = (
  policy: ModelPolicy,
  provider: PolicyProvider,
  model: string,
  quotedRate?: number,
): boolean => {
  const key = policyModelKey(provider, model);
  const rate =
    quotedRate ??
    (isWorkBuddy(provider)
      ? provider.models?.find((entry) => entry.slug === model)?.creditMultiplier
      : undefined);
  if (isWorkBuddy(provider) && rate !== undefined && rate > 0)
    return !policy.exceptions.includes(key) && rate <= (policy.workBuddyRateLimits?.[key] ?? 0);
  return onByDefault(provider) !== policy.exceptions.includes(key);
};
export const isModelOn = (policy: ModelPolicy, provider: PolicyProvider, model: string): boolean =>
  isProviderOn(policy, provider) && isModelSwitchOn(policy, provider, model);
export function setModelOn(
  policy: ModelPolicy,
  provider: PolicyProvider,
  model: string,
  on: boolean,
): ModelPolicy {
  const key = policyModelKey(provider, model);
  const others = policy.exceptions.filter((entry) => entry !== key);
  const exceptions = on === onByDefault(provider) ? others : [...others, key];
  if (!isWorkBuddy(provider)) return { ...policy, exceptions };
  const rate = provider.models?.find((entry) => entry.slug === model)?.creditMultiplier;
  const { [key]: _old, ...limits } = policy.workBuddyRateLimits ?? {};
  if (on && rate !== undefined && rate > 0) limits[key] = rate;
  return { ...policy, exceptions, workBuddyRateLimits: limits };
}
export const isFreeModel = (model: string): boolean => model.endsWith("-free");

export interface QuotedModel {
  readonly slug: string;
  readonly creditMultiplier?: number | undefined;
  readonly policy?: { readonly on: boolean } | undefined;
}

/** Only a known quote within the configured allowance may enter a picker. */
export const modelHasAllowedRate = (
  provider: PolicyProvider,
  model: QuotedModel,
  policy?: ModelPolicy,
): boolean =>
  !isWorkBuddy(provider) ||
  model.creditMultiplier === 0 ||
  (model.creditMultiplier !== undefined &&
    model.creditMultiplier > 0 &&
    (policy
      ? isModelSwitchOn(policy, provider, model.slug, model.creditMultiplier)
      : model.policy?.on === true));
/** Turns on a provider's free models and leaves its other switches as they are. */
export const withFreeModelsOn = (
  policy: ModelPolicy,
  provider: PolicyProvider & { readonly models: readonly { readonly slug: string }[] },
): ModelPolicy =>
  provider.models
    .filter((model) => isFreeModel(model.slug))
    .reduce((next, model) => setModelOn(next, provider, model.slug, true), policy);
/** The model the person chose as an Agent's default, whether or not it can run now. */
export const chosenDefaultModel = (
  policy: ModelPolicy,
  provider: PolicyProvider,
): string | undefined => policy.defaultModels?.[policyAgentKey(provider)];

/** Chooses an Agent's default model; null returns it to the Agent's recommendation. */
export function setDefaultModel(
  policy: ModelPolicy,
  provider: PolicyProvider,
  model: string | null,
): ModelPolicy {
  const key = policyAgentKey(provider);
  const { [key]: _previous, ...others } = policy.defaultModels ?? {};
  const defaultModels = model === null ? others : { ...others, [key]: model };
  const { defaultModels: _stored, ...rest } = policy;
  return Object.keys(defaultModels).length ? { ...rest, defaultModels } : rest;
}

/** A catalog row as default resolution reads it. */
export interface DefaultModelCandidate {
  readonly slug: string;
  /** Before policy projection, the Agent's recommendation; after it, the resolved default. */
  readonly isDefault?: boolean | undefined;
  /** The Agent's own recommendation, kept once policy projection has resolved `isDefault`. */
  readonly isRecommended?: boolean | undefined;
}

/** Whether the Agent itself recommends a row, before or after policy projection. */
export const isRecommendedModel = (model: DefaultModelCandidate): boolean =>
  model.isRecommended ?? model.isDefault === true;

/**
 * The model an Agent's default runs: the person's choice, else the Agent's recommendation, else
 * its first model, taking the first of these the caller can use. Attended choices use what is on;
 * automatic work also leaves out what it may not start.
 */
export function resolveDefaultModel<M extends DefaultModelCandidate>(
  models: readonly M[],
  chosen: string | undefined,
  usable: (model: M) => boolean,
): M | undefined {
  return [
    models.find(({ slug }) => slug === chosen),
    models.find(isRecommendedModel),
    ...models,
  ].find((model): model is M => model !== undefined && usable(model));
}

/** An Agent's default for automatic work, such as a delegated task or an Automation that names no model. */
export const automaticDefaultModel = <M extends DefaultModelCandidate>(
  policy: ModelPolicy,
  provider: Omit<PolicyProvider, "models"> & { readonly models: readonly M[] },
): M | undefined =>
  resolveDefaultModel(provider.models, chosenDefaultModel(policy, provider), (model) =>
    canStartModel(policy, provider, model.slug, "automatic"),
  );

export const setNodexOn = (policy: ModelPolicy, on: boolean): ModelPolicy => ({
  ...policy,
  nodexOff: !on,
});
export function modelPolicyFailure(
  policy: ModelPolicy,
  provider: PolicyProvider,
  model: string,
  origin: ModelPolicyOrigin = "person",
  label = model,
): {
  readonly code: "model_off" | "credit_requires_person";
  readonly message: string;
  readonly retryable: false;
} | null {
  if (!isModelOn(policy, provider, model))
    return {
      code: "model_off",
      message: `${label} on ${spendsNodexCredit(provider) ? "Nodex" : (provider.displayName ?? provider.instanceId)} is off in Settings → Agents. Choose another model.`,
      retryable: false,
    };
  if (
    spendsNodexCredit(provider) &&
    (origin === "automatic" || (origin === "agent" && !policy.agentsMayChooseCredit))
  )
    return {
      code: "credit_requires_person",
      message: "Only the person can start Nodex models. Choose another provider.",
      retryable: false,
    };
  return null;
}
export const canStartModel = (
  policy: ModelPolicy,
  provider: PolicyProvider,
  model: string,
  origin: ModelPolicyOrigin,
): boolean => modelPolicyFailure(policy, provider, model, origin) === null;
export const sameModelPolicy = (left: ModelPolicy, right: ModelPolicy): boolean =>
  left.agentsMayChooseCredit === right.agentsMayChooseCredit &&
  left.nodexOff === right.nodexOff &&
  Object.keys(left.workBuddyRateLimits ?? {}).length ===
    Object.keys(right.workBuddyRateLimits ?? {}).length &&
  Object.entries(left.workBuddyRateLimits ?? {}).every(
    ([key, rate]) => right.workBuddyRateLimits?.[key] === rate,
  ) &&
  JSON.stringify([...left.exceptions].sort()) === JSON.stringify([...right.exceptions].sort()) &&
  sameRecord(left.defaultModels, right.defaultModels);
const sameRecord = (
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>> | undefined,
): boolean =>
  Object.keys(left ?? {}).length === Object.keys(right ?? {}).length &&
  Object.entries(left ?? {}).every(([key, value]) => right?.[key] === value);

/**
 * A full renderer catalog retains off rows. Automatic consumers use this projection. Projection
 * resolves each Agent's default: `isDefault` then marks the model "Default model" runs, the
 * person's choice when it is on, and `isRecommended` keeps the Agent's own recommendation.
 * Projecting a projected catalog again re-resolves from the same recommendation.
 */
export function projectModelPolicyCatalog<
  P extends PolicyProvider & { readonly models: readonly (QuotedModel & DefaultModelCandidate)[] },
>(providers: readonly P[], policy: ModelPolicy) {
  return providers.map((provider) => {
    const models = provider.models.map((model) => ({
      ...model,
      isRecommended: isRecommendedModel(model),
      policy: {
        on: modelHasAllowedRate(provider, model, policy) && isModelOn(policy, provider, model.slug),
        switchOn: isModelSwitchOn(policy, provider, model.slug),
        spendsCredit: spendsNodexCredit(provider),
      },
    }));
    // With nothing on, the default still names the model it would run once one is on.
    const resolved =
      resolveDefaultModel(models, chosenDefaultModel(policy, provider), modelIsOn) ??
      resolveDefaultModel(models, chosenDefaultModel(policy, provider), () => true);
    return {
      ...provider,
      policy: { key: policyProviderKey(provider), on: isProviderOn(policy, provider) },
      models: models.map((model) => ({ ...model, isDefault: model === resolved })),
    };
  });
}
export const modelIsOn = (model: {
  readonly policy?: { readonly on: boolean } | undefined;
}): boolean => model.policy?.on !== false;
/** Automatic selections have no person accepting a positive per-chat rate. */
export const modelHasAutomaticRate = (provider: PolicyProvider, model: QuotedModel) =>
  !isWorkBuddy(provider) || model.creditMultiplier === 0;

export function automaticModelCatalog<
  P extends PolicyProvider & { readonly models: readonly QuotedModel[] },
>(providers: readonly P[]): P[] {
  return providers
    .filter((provider) => !spendsNodexCredit(provider))
    .map((provider) => ({
      ...provider,
      models: provider.models.filter(
        (model) => modelIsOn(model) && modelHasAutomaticRate(provider, model),
      ),
    }));
}

/** Preserve the two actionable, non-retryable policy failures through transport wrappers. */
export function readModelPolicyFailure(error: unknown): {
  readonly code: "model_off" | "credit_requires_person";
  readonly message: string;
  readonly retryable: false;
} | null {
  try {
    let current = error;
    for (let depth = 0; depth < 16 && typeof current === "object" && current !== null; depth++) {
      if (
        "code" in current &&
        (current.code === "model_off" || current.code === "credit_requires_person") &&
        "message" in current &&
        typeof current.message === "string"
      )
        return { code: current.code, message: current.message, retryable: false };
      current = "cause" in current ? current.cause : null;
    }
  } catch {
    return null;
  }
  return null;
}
