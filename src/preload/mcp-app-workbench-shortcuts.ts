import { ipcRenderer } from "electron";
import {
  EMPTY_KEYBOARD_SHORTCUT_SEQUENCE_STATE,
  matchKeyboardShortcutSequence,
} from "../shared/command-keybindings";
import {
  guestShortcutUsesNativeIngress,
  isGuestEditingChord,
  matchGuestShortcut,
} from "../shared/guest-workbench-shortcuts";
import {
  MCP_APP_PAGE_SHORTCUT_CHANNEL,
  MCP_APP_SHORTCUTS_CHANNEL,
  type McpAppWorkbenchShortcuts,
} from "../shared/mcp-app/mcp-app-workbench-shortcuts";
import { isGuestTextInput, mayUseGuestShortcut } from "./guest-workbench-shortcuts";

/** Runs in the isolated preload of each frame that can receive the guest's keys. */
export function installMcpAppWorkbenchShortcuts(): void {
  let shortcuts: McpAppWorkbenchShortcuts | undefined;
  let sequence = EMPTY_KEYBOARD_SHORTCUT_SEQUENCE_STATE;
  let sequenceGeneration = 0;
  const resetSequence = () => {
    sequenceGeneration++;
    sequence = EMPTY_KEYBOARD_SHORTCUT_SEQUENCE_STATE;
  };
  window.addEventListener("blur", resetSequence);
  // Actual text entry also crosses a closed shadow root, where keydown hides the editor.
  window.addEventListener(
    "beforeinput",
    (event) => {
      if (event.isTrusted) resetSequence();
    },
    true,
  );
  ipcRenderer.on(MCP_APP_SHORTCUTS_CHANNEL, (_event, next: typeof shortcuts) => {
    shortcuts = next;
    sequence = EMPTY_KEYBOARD_SHORTCUT_SEQUENCE_STATE;
  });
  ipcRenderer.send(MCP_APP_SHORTCUTS_CHANNEL);

  window.addEventListener(
    "keydown",
    (event) => {
      const config = shortcuts;
      if (!config || !event.isTrusted || event.repeat) return;
      const editable = isGuestTextInput(event);
      const eligible =
        mayUseGuestShortcut(event) &&
        !isGuestEditingChord(event) &&
        (!editable || event.metaKey || event.ctrlKey);
      const match = eligible ? matchGuestShortcut(event, config) : null;
      // A trusted key can arrive directly in a subframe, bypassing before-input-event.
      // When Main consumes a reserved key, Chromium never dispatches this DOM event.
      if (match?.pageFirst === false && guestShortcutUsesNativeIngress(event)) {
        resetSequence();
        event.preventDefault();
        event.stopImmediatePropagation();
        ipcRenderer.send(MCP_APP_PAGE_SHORTCUT_CHANNEL, config.revision, match.commandId);
        return;
      }

      const generation = sequenceGeneration;
      // The page gets the whole keydown dispatch, including handlers added after the preload.
      setTimeout(() => {
        if (config !== shortcuts || generation !== sequenceGeneration) return;
        if (!eligible || event.defaultPrevented) {
          sequence = EMPTY_KEYBOARD_SHORTCUT_SEQUENCE_STATE;
          return;
        }

        const result = matchKeyboardShortcutSequence(event, config.sequenceKeymap, sequence, {
          commandAvailable: (id) =>
            !editable ||
            Boolean(
              config.sequenceKeymap.entries.find((entry) => entry.id === id)?.keyboardActionPolicy
                .runWithEditableFocus,
            ),
        });
        sequence = result.state;
        const commandId =
          result.kind === "matched"
            ? result.commandId
            : result.kind === "none"
              ? match?.commandId
              : undefined;
        if (commandId) ipcRenderer.send(MCP_APP_PAGE_SHORTCUT_CHANNEL, config.revision, commandId);
      }, 0);
    },
    true,
  );
}
