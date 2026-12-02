import type { CommandKeymapState } from "../command-keybindings";
import type { GuestShortcutBindings } from "../guest-workbench-shortcuts";

export const MCP_APP_SHORTCUTS_CHANNEL = "mcp-app:workbench-shortcuts";
export const MCP_APP_PAGE_SHORTCUT_CHANNEL = "mcp-app:workbench-page-shortcut";

export interface McpAppWorkbenchShortcuts<
  Command extends string = string,
> extends GuestShortcutBindings<Command> {
  readonly revision: number;
  readonly sequenceKeymap: CommandKeymapState;
}
