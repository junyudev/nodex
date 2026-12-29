import { useEffect, useEffectEvent, type RefObject } from "react";
import { matchesKeyboardEventToCommand } from "../../shared/command-keybindings";
import { useResolvedCommandKeymapState } from "./use-command-keymap-state";

/** Find moves to a page's own search field, unless the person is already typing somewhere. */
export function useFindFocusesSearch(searchRef: RefObject<HTMLInputElement | null>): void {
  const keymap = useResolvedCommandKeymapState();
  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (!matchesKeyboardEventToCommand(event, keymap, "findInThread")) return;
    const { target } = event;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable || target.matches("input, textarea, select"))
    ) {
      return;
    }
    event.preventDefault();
    searchRef.current?.focus();
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => handleKeyDown(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);
}
