import { LruCache } from "@/lib/lru-cache";
import { pluginDisplayName } from "./plugin-labels";
import type { PluginRow } from "../plugin-management";

/*
 * The names of plugins whose pages were just opened, so a page can title its breadcrumb before
 * its details load. Like navigation state, the hints live only as long as the window.
 */
type PluginTitleSource = Pick<PluginRow, "summary" | "localizations">;

const titles = new LruCache<string, PluginTitleSource>(128);

export function rememberPluginTitle(
  pluginId: string,
  { summary, localizations }: PluginTitleSource,
): void {
  titles.set(pluginId, { summary, localizations });
}

export function pluginTitleHint(pluginId: string, locale: string): string | null {
  const row = titles.get(pluginId);
  return row ? pluginDisplayName(row, locale) : null;
}
