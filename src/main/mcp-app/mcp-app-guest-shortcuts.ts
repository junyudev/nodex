import type { IpcMainEvent, WebContents } from "electron";
import type { CommandKeymapState } from "../../shared/command-keybindings";
import {
  guestShortcutUsesNativeIngress,
  isGuestEditingChord,
  makeGuestShortcutBindings,
  matchGuestShortcut,
} from "../../shared/guest-workbench-shortcuts";
import {
  MCP_APP_PAGE_SHORTCUT_CHANNEL,
  MCP_APP_SHORTCUTS_CHANNEL,
  type McpAppWorkbenchShortcuts,
} from "../../shared/mcp-app/mcp-app-workbench-shortcuts";
import {
  EXECUTE_WORKBENCH_COMMAND_HOST_CHANNEL,
  FIND_NEXT_COMMAND_ID,
  FIND_PREVIOUS_COMMAND_ID,
  type WorkbenchCommandId,
  type WorkbenchCommandInvocation,
} from "../../shared/workbench-commands";
import {
  mayRouteNativeShortcut,
  nativeGuestShortcutEvent,
} from "../guests/guest-workbench-shortcuts";
import { safeSendToWebContents } from "../ipc-safe-send";

// Window, layout, and Workbench navigation chords belong to Nodex even inside an app.
// Unmodified or Ctrl+Alt remaps go through the page so typing and AltGraph stay local.
const RESERVED_COMMANDS = [
  "openCommandMenu",
  "newThread",
  "newWindow",
  "settings",
  "toggleSidebar",
  "toggleBottomPanel",
  "toggleFullView",
  "navigateBack",
  "navigateForward",
  "captureToInbox",
] as const satisfies readonly WorkbenchCommandId[];

// A view may handle search or navigation keys itself. Its isolated preload forwards
// these only when the focused document leaves the trusted keydown unconsumed.
const PAGE_FIRST_COMMANDS = [
  "searchAll",
  "searchPages",
  "searchChats",
  "searchFiles",
  "findInThread",
  FIND_NEXT_COMMAND_ID,
  FIND_PREVIOUS_COMMAND_ID,
  "previousThread",
  "nextThread",
  "nextThreadNeedingAttention",
  "goToPages",
  "goToSettled",
  "goToSettings",
  "openPage",
  "openChat",
  "showKeyboardShortcuts",
] as const satisfies readonly WorkbenchCommandId[];

type McpAppShortcutCommand =
  | (typeof RESERVED_COMMANDS)[number]
  | (typeof PAGE_FIRST_COMMANDS)[number];
type McpAppGuestShortcuts = McpAppWorkbenchShortcuts<McpAppShortcutCommand>;

export function makeMcpAppGuestShortcuts(
  keymap: CommandKeymapState,
  revision: number,
): McpAppGuestShortcuts {
  const bindings = makeGuestShortcutBindings<McpAppShortcutCommand>(
    keymap,
    RESERVED_COMMANDS,
    PAGE_FIRST_COMMANDS,
  );
  const pageFirstIds = new Set<string>(PAGE_FIRST_COMMANDS);
  return {
    ...bindings,
    revision,
    sequenceKeymap: {
      ...keymap,
      entries: keymap.entries.filter(
        (entry) => entry.allowsSequences && pageFirstIds.has(entry.id),
      ),
    },
  };
}

export function installMcpAppGuestShortcuts(
  guest: WebContents,
  owner: WebContents,
  getShortcuts: () => McpAppGuestShortcuts | undefined,
) {
  const dispatch = (commandId: McpAppShortcutCommand): boolean =>
    safeSendToWebContents(owner, EXECUTE_WORKBENCH_COMMAND_HOST_CHANNEL, [
      { commandId, source: "keyboard_shortcut" } satisfies WorkbenchCommandInvocation,
    ]);

  const onInput = (event: Electron.Event, input: Electron.Input) => {
    const shortcuts = getShortcuts();
    const key = nativeGuestShortcutEvent(input);
    const match =
      shortcuts && mayRouteNativeShortcut(input) && !isGuestEditingChord(key)
        ? matchGuestShortcut(key, shortcuts)
        : null;
    guest.setIgnoreMenuShortcuts(match !== null);
    if (
      input.type !== "keyDown" ||
      match?.pageFirst !== false ||
      !guestShortcutUsesNativeIngress(key)
    )
      return;
    if (input.isAutoRepeat || dispatch(match.commandId)) event.preventDefault();
  };

  const onShortcut = (event: IpcMainEvent, revision: unknown, commandId: unknown) => {
    const shortcuts = getShortcuts();
    if (
      !shortcuts ||
      revision !== shortcuts.revision ||
      !event.senderFrame ||
      event.sender !== guest ||
      event.senderFrame !== guest.focusedFrame
    )
      return;
    const command = [...shortcuts.pageFirst, ...shortcuts.reserved].find(
      (item) => item.commandId === commandId && item.bindings.length > 0,
    );
    if (command) dispatch(command.commandId);
  };

  const send = () => {
    if (guest.isDestroyed()) return;
    const shortcuts = getShortcuts();
    for (const frame of guest.mainFrame.framesInSubtree)
      safeSendToWebContents(frame, MCP_APP_SHORTCUTS_CHANNEL, [shortcuts]);
  };

  const onFrameReady = (event: IpcMainEvent) => {
    if (event.sender !== guest || !event.senderFrame) return;
    safeSendToWebContents(event.senderFrame, MCP_APP_SHORTCUTS_CHANNEL, [getShortcuts()]);
  };

  guest.on("before-input-event", onInput);
  guest.ipc.on(MCP_APP_SHORTCUTS_CHANNEL, onFrameReady);
  guest.ipc.on(MCP_APP_PAGE_SHORTCUT_CHANNEL, onShortcut);
  return {
    send,
    release: () => {
      if (guest.isDestroyed()) return;
      guest.off("before-input-event", onInput);
      guest.ipc.off(MCP_APP_SHORTCUTS_CHANNEL, onFrameReady);
      guest.ipc.off(MCP_APP_PAGE_SHORTCUT_CHANNEL, onShortcut);
      guest.setIgnoreMenuShortcuts(false);
    },
  };
}
