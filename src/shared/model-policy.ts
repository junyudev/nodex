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
  readonly preset?: "workbuddy" | undefined;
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
export const isModelSwitchOn = (
  policy: ModelPolicy,
  provider: PolicyProvider,
  model: string,
): boolean => onByDefault(provider) !== policy.exceptions.includes(policyModelKey(provider, model));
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
  return { ...policy, exceptions: on === onByDefault(provider) ? others : [...others, key] };
}
export const isFreeModel = (model: string): boolean => model.endsWith("-free");

export interface QuotedModel {
  readonly slug: string;
  readonly creditMultiplier?: number | undefined;
}

/** WorkBuddy's dedicated connection offers only models with an explicit zero-credit quote. */
export const modelHasAllowedRate = (provider: PolicyProvider, model: QuotedModel): boolean =>
  provider.preset !== "workbuddy" || model.creditMultiplier === 0;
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
        on: modelHasAllowedRate(provider, model) && isModelOn(policy, provider, model.slug),
        switchOn: isModelSwitchOn(policy, provider, model.slug),
        spendsCredit: spendsNodexCredit(provider),
      },
    })),
  }));
}
export const modelIsOn = (model: {
  readonly policy?: { readonly on: boolean } | undefined;
}): boolean => model.policy?.on !== false;
export function automaticModelCatalog<
  P extends PolicyProvider & {
    readonly models: readonly {
      readonly slug: string;
      readonly policy?: { readonly on: boolean } | undefined;
    }[];
  },
>(providers: readonly P[]): P[] {
  return providers
    .filter((provider) => !spendsNodexCredit(provider))
    .map((provider) => ({ ...provider, models: provider.models.filter(modelIsOn) }));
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
