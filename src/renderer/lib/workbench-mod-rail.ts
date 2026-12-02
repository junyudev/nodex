import { pluginAppBindingKey, type PluginAppBinding } from "../../shared/agent-plugins/app-binding";
import { useAppLocale } from "./i18n";
import { localizePluginApp } from "./mod-localization";
import { usePluginAppEntries } from "./plugin-app-adapter";

type GlobalBinding = Extract<PluginAppBinding, { kind: "global" }>;

interface WorkbenchModRailEntry {
  readonly id: string;
  readonly label: string;
  readonly binding: GlobalBinding;
}

export interface WorkbenchModRailNavigation {
  readonly entries: readonly WorkbenchModRailEntry[];
  readonly open: (binding: GlobalBinding, title: string) => void;
}

/** The rail and palette use the same Project, order and display labels. */
export function useWorkbenchModRailEntries(projectId: string | null): WorkbenchModRailEntry[] {
  const locale = useAppLocale();
  const railEntries = usePluginAppEntries(projectId).filter(({ entry }) => entry.kind === "global");
  return railEntries.map(({ pluginId, entry, ...presentation }) => {
    const hasOtherView = railEntries.some(
      (item) => item.pluginId === pluginId && item.entry.id !== entry.id,
    );
    const localized = localizePluginApp(presentation, locale);
    const pluginName = localized.pluginName ?? presentation.pluginName;
    const label = hasOtherView
      ? `${pluginName} · ${localized.entryTitle ?? entry.title}`
      : pluginName;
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
