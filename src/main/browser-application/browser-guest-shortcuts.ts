import {
  getCommandEntry,
  matchesKeyboardEventToAccelerator,
  type CommandKeymapState,
  type KeyboardShortcutEventLike,
} from "../../shared/command-keybindings";
import type { WorkbenchCommandId } from "../../shared/workbench-commands";

/** Main carries these out itself: a new window, and the page's own history. */
type MainGuestShortcutCommand = "newWindow" | "navigateBack" | "navigateForward";

/**
 * What a browser keeps from its pages. A page gets every other shortcut first, and the
 * application menu hears the ones it has no use for.
 */
const RESERVED_COMMANDS = [
  "newThread",
  "chooseNewChatProject",
  "newWindow",
  "focusBrowserAddressBar",
  "openBrowserTab",
  "closeTab",
  "toggleBottomPanel",
  "toggleSidePanel",
  "toggleFullView",
  "navigateBack",
  "navigateForward",
] as const satisfies readonly (WorkbenchCommandId | MainGuestShortcutCommand)[];

export type BrowserGuestShortcutCommand = (typeof RESERVED_COMMANDS)[number];

export function makeBrowserGuestShortcuts(keymap: CommandKeymapState) {
  return {
    platform: keymap.platform,
    reserved: RESERVED_COMMANDS.map((commandId) => ({
      commandId,
      bindings:
        getCommandEntry(keymap, commandId)?.keybindings.flatMap(({ key }) => (key ? [key] : [])) ??
        [],
    })),
  };
}

export type BrowserGuestShortcuts = ReturnType<typeof makeBrowserGuestShortcuts>;

export function browserShortcutEvent(input: Electron.Input): KeyboardShortcutEventLike {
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
    input.type === "keyDown" &&
    !input.isComposing &&
    !["Process", "Dead", "AltGraph"].includes(input.key) &&
    !input.modifiers?.some((modifier) => ["altgr", "altgraph"].includes(modifier.toLowerCase()))
  );
}

export function matchBrowserGuestShortcut(
  event: KeyboardShortcutEventLike,
  shortcuts: BrowserGuestShortcuts,
): BrowserGuestShortcutCommand | null {
  const match = shortcuts.reserved.find(({ bindings }) =>
    bindings.some((key) => matchesKeyboardEventToAccelerator(event, key, shortcuts.platform)),
  );
  return match?.commandId ?? null;
}
