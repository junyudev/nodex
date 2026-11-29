import type { CustomizeNavigation, CustomizeOpenOptions } from "../customize-navigation";
import { pluginDisplayName } from "../model/plugin-labels";
import { rememberPluginTitle } from "../model/plugin-title-hints";
import { selectorToRouteTarget, type PluginRow } from "../plugin-management";

/** Opens a listed plugin's page beside the list, titled right away. */
export function useOpenPluginDetail(
  navigation: CustomizeNavigation,
): (row: PluginRow, options?: CustomizeOpenOptions) => void {
  return (row, options) => {
    const target = selectorToRouteTarget(row);
    const title = pluginDisplayName(row);
    rememberPluginTitle(target.pluginId, title);
    navigation.openItem({ kind: "plugin", target }, { title, ...options });
  };
}
