import { agentDefinition } from "./agents/registry.ts";
import { modelIsOn } from "./model-policy.ts";

type Purpose = "writing" | "suggestion";

interface PurposeModel {
  readonly slug: string;
  readonly isDefault?: boolean | undefined;
  readonly policy?: { readonly on: boolean } | undefined;
}

interface PurposeCatalog<Model extends PurposeModel> {
  readonly driver: string;
  readonly models: readonly Model[];
}

/** Find the newest available member of the first family the Agent prefers for this purpose. */
export function preferredPurposeModel<Model extends PurposeModel>(
  provider: PurposeCatalog<Model>,
  purpose: Purpose,
): Model | undefined {
  const families = agentDefinition(provider.driver).capabilities.utilityModels?.[purpose] ?? [];
  for (const family of families) {
    const newest = provider.models
      .flatMap((model) => {
        const version = family.exec(model.slug)?.[1];
        return version && modelIsOn(model)
          ? [{ model, version: version.replaceAll("-", ".") }]
          : [];
      })
      .toSorted((left, right) =>
        right.version.localeCompare(left.version, "en", { numeric: true }),
      )[0];
    if (newest) return newest.model;
  }
  return undefined;
}

/** Fall back to the Agent's resolved default, then its first available model. */
export function defaultPurposeModel<Model extends PurposeModel>(
  provider: PurposeCatalog<Model>,
  purpose: Purpose,
): Model | undefined {
  return (
    preferredPurposeModel(provider, purpose) ??
    provider.models.find((model) => modelIsOn(model) && model.isDefault) ??
    provider.models.find(modelIsOn)
  );
}
