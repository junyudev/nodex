export type ChromeHostRegistration =
  | { readonly kind: "disabled" }
  | { readonly kind: "production" | "development"; readonly homeDirectory: string };

/**
 * Decides whether this instance registers with the person's browsers and connects to them.
 * Launchers declare intent. Only Main grants access.
 */
export function resolveChromeHostRegistration(input: {
  readonly isPackaged: boolean;
  readonly platform: NodeJS.Platform;
  readonly isolatedRunId: string | null;
  readonly homeDirectory: string;
  readonly nodexHome: string;
  readonly personalNodexHome: string;
  readonly launchMode: string | undefined;
  readonly hasScenarioHome: boolean;
}): ChromeHostRegistration {
  // On Windows the registration belongs to the account, whatever home a scenario has.
  if (input.platform === "win32" && input.hasScenarioHome) return { kind: "disabled" };
  if (!input.isPackaged && input.isolatedRunId && input.launchMode === "development") {
    return { kind: "development", homeDirectory: input.homeDirectory };
  }
  if (input.isolatedRunId) return { kind: "disabled" };
  if (input.isPackaged && !input.hasScenarioHome && input.nodexHome === input.personalNodexHome) {
    return { kind: "production", homeDirectory: input.homeDirectory };
  }
  return { kind: "disabled" };
}
