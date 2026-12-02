import type { PluginAppPresentation } from "../../shared/agent-plugins/app-binding";
import type { ModLocalization, ModLocalizations } from "../../shared/mods/manifest";

/**
 * Resolve one field from the exact tag, the bare language, or the first declared
 * tag with the same primary language. The caller supplies the default string.
 */
export function resolveModLocalization(
  localizations: ModLocalizations | null | undefined,
  locale: string,
  read: (localization: ModLocalization) => string | undefined,
): string | undefined {
  if (!localizations) return undefined;

  const exact = locale.toLowerCase();
  const language = exact.split("-")[0];
  let bare: string | undefined;
  let sibling: string | undefined;
  for (const [tag, localization] of Object.entries(localizations)) {
    const key = tag.toLowerCase();
    if (key === exact) {
      const value = read(localization);
      if (value !== undefined) return value;
    } else if (key === language) {
      bare ??= read(localization);
    } else if (key.startsWith(`${language}-`)) {
      sibling ??= read(localization);
    }
  }
  return bare ?? sibling;
}

export function localizeModContribution(
  localizations: ModLocalizations | null | undefined,
  locale: string,
  kind: "views" | "commands" | "themes",
  { id, title }: { readonly id: string; readonly title: string },
): string {
  const translated = resolveModLocalization(localizations, locale, (entry) => {
    const titles = entry[kind];
    return titles && Object.hasOwn(titles, id) ? titles[id] : undefined;
  });
  return translated ?? title;
}

export function localizePluginApp(presentation: PluginAppPresentation | undefined, locale: string) {
  return {
    pluginName:
      resolveModLocalization(presentation?.localizations, locale, (entry) => entry.displayName) ??
      presentation?.pluginName,
    entryTitle:
      presentation?.modViewId === undefined
        ? presentation?.entryTitle
        : localizeModContribution(presentation.localizations, locale, "views", {
            id: presentation.modViewId,
            title: presentation.entryTitle,
          }),
  };
}
