import type { CustomizeItem } from "../customize-navigation";
import type { PluginRow } from "../plugin-management";
import { resolveCustomizeHomePage } from "../plugins-routes";

/** The Customize page the Home shows, which its sidebar row marks; null outside Customize. */
export type CustomizeHomeSection = "instructions" | "skills" | "plugins" | null;

export function customizeHomeSection(path: string | null): CustomizeHomeSection {
  if (path === null) return null;
  const { page } = resolveCustomizeHomePage(path);
  return page === "directory" ? "plugins" : page;
}

/** A plugin item names its plugin by native ID; remote rows may also be named by remote ID. */
export function isPluginRowSelected(row: PluginRow, item: CustomizeItem | null): boolean {
  if (item?.kind !== "plugin") return false;
  const { pluginId } = item.target;
  return (
    row.nativeId === pluginId ||
    row.stableIdentity === pluginId ||
    row.summary.remotePluginId === pluginId
  );
}
