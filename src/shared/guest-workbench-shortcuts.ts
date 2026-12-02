import {
  FIND_MATCH_SHORTCUTS,
  getCommandEntry,
  matchesKeyboardEventToAccelerator,
  type CommandKeymapState,
  type KeyboardShortcutEventLike,
} from "./command-keybindings";
import type { RuntimePlatform } from "./runtime-platform";
import { FIND_NEXT_COMMAND_ID, FIND_PREVIOUS_COMMAND_ID } from "./workbench-commands";

const FIXED_FIND_BINDINGS: Partial<Record<string, string>> = {
  [FIND_NEXT_COMMAND_ID]: FIND_MATCH_SHORTCUTS.next,
  [FIND_PREVIOUS_COMMAND_ID]: FIND_MATCH_SHORTCUTS.previous,
};

interface GuestShortcutBinding<Command extends string> {
  readonly commandId: Command;
  readonly bindings: string[];
}

export interface GuestShortcutBindings<Command extends string = string> {
  readonly platform: RuntimePlatform;
  readonly reserved: readonly GuestShortcutBinding<Command>[];
  readonly pageFirst: readonly GuestShortcutBinding<Command>[];
}

export function makeGuestShortcutBindings<Command extends string>(
  keymap: CommandKeymapState,
  reserved: readonly Command[],
  pageFirst: readonly Command[],
): GuestShortcutBindings<Command> {
  const bindingsFor = (commandId: Command): GuestShortcutBinding<Command> => {
    const entry = getCommandEntry(keymap, commandId);
    const fixed = FIXED_FIND_BINDINGS[commandId];
    const bindings =
      entry?.keybindings.flatMap(({ key }) => (key ? [key] : [])) ?? (fixed ? [fixed] : []);
    return { commandId, bindings };
  };
  return {
    platform: keymap.platform,
    reserved: reserved.map(bindingsFor),
    pageFirst: pageFirst.map(bindingsFor),
  };
}

export function matchGuestShortcut<Command extends string>(
  event: KeyboardShortcutEventLike,
  shortcuts: GuestShortcutBindings<Command>,
  kind?: "reserved" | "pageFirst",
): { commandId: Command; binding: string; pageFirst: boolean } | null {
  const groups = kind ? [kind] : (["reserved", "pageFirst"] as const);
  for (const group of groups) {
    for (const { commandId, bindings } of shortcuts[group]) {
      const binding = bindings.find((key) =>
        matchesKeyboardEventToAccelerator(event, key, shortcuts.platform),
      );
      if (binding) return { commandId, binding, pageFirst: group === "pageFirst" };
    }
  }
  return null;
}

/** Leave typing and Ctrl+Alt to the DOM, where Chromium exposes editability and AltGraph. */
export function guestShortcutUsesNativeIngress(event: KeyboardShortcutEventLike): boolean {
  return (event.ctrlKey || event.metaKey) && !(event.ctrlKey && event.altKey);
}

const EDIT_KEYS = new Set([
  "a",
  "c",
  "v",
  "x",
  "y",
  "z",
  "arrowdown",
  "arrowleft",
  "arrowright",
  "arrowup",
  "backspace",
  "delete",
  "end",
  "home",
]);

/** A guest keeps its native editing shortcuts, including copy on a noneditable selection. */
export function isGuestEditingChord(event: KeyboardShortcutEventLike): boolean {
  return (
    (event.metaKey || event.ctrlKey) && !event.altKey && EDIT_KEYS.has(event.key.toLowerCase())
  );
}
