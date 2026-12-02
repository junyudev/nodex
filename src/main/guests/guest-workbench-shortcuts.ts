import type { KeyboardShortcutEventLike } from "../../shared/command-keybindings";

export function nativeGuestShortcutEvent(input: Electron.Input): KeyboardShortcutEventLike {
  return {
    key: input.key,
    code: input.code,
    metaKey: input.meta,
    ctrlKey: input.control,
    altKey: input.alt,
    shiftKey: input.shift,
  };
}

export function mayRouteNativeShortcut(input: Electron.Input): boolean {
  return (
    (input.type === "keyDown" || input.type === "keyUp") &&
    !input.isComposing &&
    !["Process", "Dead", "AltGraph"].includes(input.key) &&
    !input.modifiers?.some((modifier) => ["altgr", "altgraph"].includes(modifier.toLowerCase()))
  );
}
