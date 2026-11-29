import { getIntl, type IntlShape } from "@/lib/i18n";
import type { PluginRow } from "../plugin-management";

/** The name people see: the manifest's display name, else the plugin's name. */
export function pluginDisplayName(row: Pick<PluginRow, "summary">): string {
  const displayName = row.summary.interface?.displayName?.trim();
  return displayName && displayName.length > 0 ? displayName : row.summary.name;
}

/** The one-line description shown under a plugin's name in lists. */
export function pluginShortDescription(row: Pick<PluginRow, "summary">): string | null {
  const description = row.summary.interface?.shortDescription?.trim();
  return description && description.length > 0 ? description : null;
}

/** How a Mod updates from its source, or null when it has none to check. */
export function modUpdateLabel(
  row: Pick<PluginRow, "origin">,
  intl: IntlShape = getIntl(),
): string | null {
  if (row.origin?.kind === "folder")
    return intl.formatMessage({
      id: "plugins.pluginDetailActions.updateFromFolder",
      defaultMessage: "Update from folder",
    });
  if (row.origin?.kind === "git")
    return intl.formatMessage({
      id: "mods.review.checkForUpdates",
      defaultMessage: "Check for updates",
    });
  return null;
}

/** The folder a Mod is read from or was copied from, for revealing it in the file manager. */
export const modSourceFolder = (row: Pick<PluginRow, "origin" | "localFolder">) =>
  row.origin?.kind === "develop" ? row.origin.path : row.localFolder;

/** The folder a Developing Mod is read from, which Keep installs as a reviewed copy. */
export const developingModFolder = (row: Pick<PluginRow, "origin">) =>
  row.origin?.kind === "develop" ? row.origin.path : null;
