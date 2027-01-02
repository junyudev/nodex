import {
  selectPluginAppEntries,
  type PluginAppCatalogEntry,
} from "../../shared/agent-plugins/app-entrypoints";
import { pluginAppBindingKey, type PluginAppBinding } from "../../shared/agent-plugins/app-binding";
import { useAppLocale } from "./i18n";
import { localizePluginApp } from "../../shared/mods/localize";
import { usePluginAppEntries } from "./plugin-app-adapter";
import { sidebarModSectionId, type SidebarModSectionId } from "./sidebar-section-prefs";

type GlobalBinding = Extract<PluginAppBinding, { kind: "global" }>;
type SidebarBinding = Extract<PluginAppBinding, { kind: "sidebar" }>;

interface WorkbenchModRailEntry {
  readonly id: string;
  readonly label: string;
  readonly binding: GlobalBinding;
}

export interface WorkbenchModRailNavigation {
  readonly entries: readonly WorkbenchModRailEntry[];
  readonly open: (binding: GlobalBinding, title: string) => void;
}

/** A Mod goes by its name alone, unless it has several views in the same place. */
function labelled(entries: readonly PluginAppCatalogEntry[], locale: string) {
  return entries.map(({ pluginId, entry, ...presentation }) => {
    const hasOtherView = entries.some(
      (item) => item.pluginId === pluginId && item.entry.id !== entry.id,
    );
    const localized = localizePluginApp(presentation, locale);
    const pluginName = localized.pluginName ?? presentation.pluginName;
    const label = hasOtherView
      ? `${pluginName} · ${localized.entryTitle ?? entry.title}`
      : pluginName;
    return { pluginId, entry, presentation, label };
  });
}

/** The rail and palette use the same Project, order and display labels. */
export function useWorkbenchModRailEntries(projectId: string | null): WorkbenchModRailEntry[] {
  const locale = useAppLocale();
  const entries = usePluginAppEntries(projectId).filter(({ entry }) => entry.kind === "global");
  return labelled(entries, locale).map(({ pluginId, entry, presentation, label }) => {
    const binding: GlobalBinding = {
      kind: "global",
      pluginId,
      projectId,
      entryId: entry.id,
      presentation,
    };
    return { id: `mod-view:${pluginAppBindingKey(binding)}`, label, binding };
  });
}

interface SidebarModSection {
  readonly id: SidebarModSectionId;
  readonly label: string;
  readonly binding: SidebarBinding;
}

/** The sections Mods add to Home, by name. Home belongs to no Project, so neither do they. */
export function useSidebarModSections(): readonly SidebarModSection[] {
  const locale = useAppLocale();
  const entries = selectPluginAppEntries(usePluginAppEntries(null), { kind: "sidebar" });
  return labelled(entries, locale).map(({ pluginId, entry, presentation, label }) => ({
    id: sidebarModSectionId(pluginId, entry.modViewId ?? entry.id),
    label,
    binding: { kind: "sidebar", pluginId, projectId: null, entryId: entry.id, presentation },
  }));
}
