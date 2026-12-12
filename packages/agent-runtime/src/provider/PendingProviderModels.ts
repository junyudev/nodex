import { ProviderDriverKind } from "@nodex/runtime-contracts";

import { BUNDLED_MODEL_MANIFEST, resolveProviderCatalog } from "./ModelManifest.ts";
import type { PendingProviderModels } from "./ProviderInstanceRegistry.ts";

const pendingCodexModels = (
  resolveProviderCatalog(BUNDLED_MODEL_MANIFEST, ProviderDriverKind.make("codex"))?.models ?? []
)
  .filter((model) => model.status === "current")
  .map(({ slug, name, capabilities }, index) => ({
    slug,
    name,
    capabilities,
    isCustom: false,
    // The bundled catalog leads with the newest model, which Codex itself offers first.
    isDefault: index === 0,
  }));

/** Codex lists its current catalog while its Component installs; other instances list none. */
export const pendingProviderModels: PendingProviderModels = (rawInstanceId) =>
  rawInstanceId === "codex" ? pendingCodexModels : undefined;
