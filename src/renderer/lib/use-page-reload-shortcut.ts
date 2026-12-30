import { useEffect, useEffectEvent, type RefObject } from "react";
import {
  matchesKeyboardEventToAccelerator,
  RELOAD_SHORTCUTS,
} from "../../shared/command-keybindings";
import { resolveCodexRendererCommandPlatform } from "./codex-window-runtime";
import { listenForAppShortcuts } from "./keyboard-action-runtime";
import { findSurfaceInFocus } from "./surface-in-focus";

const shown = (element: Element | null): Element | null =>
  element?.checkVisibility?.({ visibilityProperty: true }) === false ? null : element;

/**
 * Loads a page again with the app's Reload shortcut while the keyboard is beside the page: on its
 * tab, in its address field, on the message that it failed to load. With the keyboard in the page
 * itself the application menu does so, which everywhere else reloads the window. `reload` is null
 * while `surface` shows no page.
 */
export function usePageReloadShortcut(
  surface: RefObject<Element | null>,
  reload: ((ignoreCache: boolean) => void) | null,
): void {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (!reload || event.defaultPrevented || !(event.target instanceof Element)) return;
    const platform = resolveCodexRendererCommandPlatform();
    const pressed = (shortcut: string) =>
      matchesKeyboardEventToAccelerator(event, shortcut, platform);
    const ignoreCache = pressed(RELOAD_SHORTCUTS.forceReload);
    if (!ignoreCache && !pressed(RELOAD_SHORTCUTS.reload)) return;
    if (!findSurfaceInFocus([{ root: () => shown(surface.current) }], [event.target])) return;
    event.preventDefault();
    if (!event.repeat) reload(ignoreCache);
  });
  useEffect(() => listenForAppShortcuts(resolveCodexRendererCommandPlatform(), onKeyDown), []);
}
