import type { CommandKeymapState } from "../../shared/command-keybindings";
import { makeGuestShortcutBindings } from "../../shared/guest-workbench-shortcuts";
import {
  FIND_NEXT_COMMAND_ID,
  FIND_PREVIOUS_COMMAND_ID,
  type WorkbenchCommandId,
} from "../../shared/workbench-commands";

/** Main acts on these itself: a new window, or the page's own history. */
type MainGuestShortcutCommand = "newWindow" | "navigateBack" | "navigateForward";

const RESERVED_COMMANDS = [
  "newThread",
  "newWindow",
  "focusBrowserAddressBar",
  "openBrowserTab",
  "closeTab",
  "toggleBottomPanel",
  "toggleFullView",
  "navigateBack",
  "navigateForward",
] as const satisfies readonly (WorkbenchCommandId | MainGuestShortcutCommand)[];

const PAGE_FIRST_COMMANDS = [
  "openCommandMenu",
  "searchPages",
  "findInThread",
  FIND_NEXT_COMMAND_ID,
  FIND_PREVIOUS_COMMAND_ID,
  "previousThread",
  "nextThread",
  "nextThreadNeedingAttention",
] as const satisfies readonly WorkbenchCommandId[];

type ReservedCommand = (typeof RESERVED_COMMANDS)[number];
type PageFirstCommand = (typeof PAGE_FIRST_COMMANDS)[number];
export type BrowserGuestShortcutCommand = ReservedCommand | PageFirstCommand;

export function makeBrowserGuestShortcuts(keymap: CommandKeymapState) {
  return makeGuestShortcutBindings<BrowserGuestShortcutCommand>(
    keymap,
    RESERVED_COMMANDS,
    PAGE_FIRST_COMMANDS,
  );
}
export type BrowserGuestShortcuts = ReturnType<typeof makeBrowserGuestShortcuts>;
