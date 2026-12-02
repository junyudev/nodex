import { workBuddyAgent } from "./agents/workbuddy.ts";
import { agentDefinition } from "./agents/registry.ts";
import { z } from "zod";

/**
 * Profile authority. Entries are exceptions, so newly advertised models follow their provider.
 * Nodex is the one provider with a switch of its own, because it spends credits; every other
 * provider is on while its Agent is, and its models switch one by one.
 */
export const ModelPolicySchema = z
  .object({
    nodexOff: z.boolean(),
    exceptions: z.array(z.string().min(1)).max(65536),
    agentsMayChooseCredit: z.boolean(),
    workBuddyRateLimits: z.record(z.string(), z.number().positive()).optional(),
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
export const policyModelKey = (provider: PolicyProvider, model: string): string =>
  JSON.stringify([
    policyProviderKey(provider),
    ...(spendsNodexCredit(provider) ? [provider.driver] : []),
    model,
  ]);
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
  JSON.stringify([...left.exceptions].sort()) === JSON.stringify([...right.exceptions].sort());

/** A full renderer catalog retains off rows. Automatic consumers use this projection. */
export function projectModelPolicyCatalog<
  P extends PolicyProvider & { readonly models: readonly QuotedModel[] },
>(providers: readonly P[], policy: ModelPolicy) {
  return providers.map((provider) => ({
    ...provider,
    policy: { key: policyProviderKey(provider), on: isProviderOn(policy, provider) },
    models: provider.models.map((model) => ({
      ...model,
      policy: {
        on: modelHasAllowedRate(provider, model, policy) && isModelOn(policy, provider, model.slug),
        switchOn: isModelSwitchOn(policy, provider, model.slug),
        spendsCredit: spendsNodexCredit(provider),
      },
    })),
  }));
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
