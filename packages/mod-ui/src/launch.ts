import type { PluginAppLaunchInput } from "../../../src/shared/agent-plugins/launch-input";
import type { ModUiSurface } from "../../../src/shared/mods/ui/protocol";

/** What the view's default export receives as props. */
export type ModUiLaunch = PluginAppLaunchInput & { readonly surface: ModUiSurface };

let launch: ModUiLaunch = { surface: "rail" };
export const readLaunch = () => launch;
export const setLaunch = (next: ModUiLaunch) => {
  launch = next;
};
