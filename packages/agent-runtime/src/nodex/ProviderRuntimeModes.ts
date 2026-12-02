import { usesManagedAcp } from "@nodex/provider-acp-registry/settings";
import { RuntimeMode, type ServerProvider } from "@nodex/runtime-contracts";

/** Catalog choices reflect the execution modes a native provider can enforce. */
export const withSupportedRuntimeModes = <
  T extends Pick<ServerProvider, "driver" | "supportedRuntimeModes">,
>(
  provider: T,
): T & { readonly supportedRuntimeModes: readonly RuntimeMode[] } => ({
  ...provider,
  supportedRuntimeModes:
    provider.supportedRuntimeModes ??
    (usesManagedAcp(provider.driver) || provider.driver === "opencode"
      ? ["approval-required", "full-access"]
      : RuntimeMode.literals),
});
