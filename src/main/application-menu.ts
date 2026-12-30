import type { MenuItemConstructorOptions } from "electron";
import type { SurfaceHistoryDirection } from "../shared/surface-history";
import {
  FIND_MATCH_SHORTCUTS,
  getPrimaryCommandAccelerator,
  PROJECT_JUMP_SHORTCUTS,
  RELOAD_SHORTCUTS,
  toElectronAccelerator,
  type CommandKeymapState,
} from "../shared/command-keybindings";
import {
  TOGGLE_BOTTOM_PANEL_COMMAND_ID,
  TOGGLE_FULL_VIEW_COMMAND_ID,
  TOGGLE_SIDE_PANEL_COMMAND_ID,
  type WorkbenchCommandInvocation,
} from "../shared/workbench-commands";
import type { WindowZoomCommand } from "./window-navigation-chrome";
import { getMainIntl, defineMessages } from "./i18n/main-intl";

export const NEW_WINDOW_MENU_ITEM_ID = "file.newWindow";
export const TOGGLE_BOTTOM_PANEL_MENU_ITEM_ID = "view.toggleBottomPanel";
export const TOGGLE_SIDE_PANEL_MENU_ITEM_ID = "view.toggleSidePanel";
export const TOGGLE_FULL_VIEW_MENU_ITEM_ID = "view.toggleFullView";
export const INSTALL_CLI_MENU_ITEM_ID = "app.installCli";
export const SET_UP_AGENT_SKILLS_MENU_ITEM_ID = "app.setupAgentSkills";

const historyMessages = defineMessages({
  undo: { id: "main.appMenu.edit.undo", defaultMessage: "Undo" },
  redo: { id: "main.appMenu.edit.redo", defaultMessage: "Redo" },
});

export function windowHistoryMenuLabel(
  direction: SurfaceHistoryDirection,
  action?: string | null,
): string {
  const intl = getMainIntl();
  if (!action) return intl.formatMessage(historyMessages[direction]);
  return direction === "undo"
    ? intl.formatMessage(
        { id: "main.appMenu.edit.undoAction", defaultMessage: "Undo {action}" },
        { action },
      )
    : intl.formatMessage(
        { id: "main.appMenu.edit.redoAction", defaultMessage: "Redo {action}" },
        { action },
      );
}

export const newWindowMenuLabel = (): string =>
  getMainIntl().formatMessage({ id: "main.appMenu.file.newWindow", defaultMessage: "New Window" });

/** History is application-owned; the other edit actions retain their native roles. */
export function buildWindowEditMenu(
  platform: NodeJS.Platform,
  execute: (direction: SurfaceHistoryDirection) => void,
): MenuItemConstructorOptions {
  return {
    role: "editMenu",
    submenu: [
      {
        id: "edit.undo",
        label: windowHistoryMenuLabel("undo"),
        accelerator: "CommandOrControl+Z",
        click: () => execute("undo"),
      },
      {
        id: "edit.redo",
        label: windowHistoryMenuLabel("redo"),
        accelerator: platform === "darwin" ? "CommandOrControl+Shift+Z" : "Control+Y",
        click: () => execute("redo"),
      },
      { type: "separator" },
      { role: "cut" },
      { role: "copy" },
      { role: "paste" },
      { role: "pasteAndMatchStyle" },
      { role: "delete" },
      { type: "separator" },
      { role: "selectAll" },
      ...(platform === "darwin"
        ? ([
            { type: "separator" },
            {
              label: getMainIntl().formatMessage({
                id: "main.appMenu.edit.speech",
                defaultMessage: "Speech",
              }),
              submenu: [{ role: "startSpeaking" }, { role: "stopSpeaking" }],
            },
          ] satisfies MenuItemConstructorOptions[])
        : []),
    ],
  };
}

interface NodexSetupMenuOptions {
  enabled: boolean;
  onInstallCli: () => void;
  onSetupAgentSkills: () => void;
}

export function buildNodexSetupMenuItems(
  options: NodexSetupMenuOptions,
): MenuItemConstructorOptions[] {
  return [
    {
      id: INSTALL_CLI_MENU_ITEM_ID,
      label: getMainIntl().formatMessage({
        id: "main.appMenu.setup.installCli",
        defaultMessage: "Install Command Line Tool…",
      }),
      enabled: options.enabled,
      click: options.onInstallCli,
    },
    {
      id: SET_UP_AGENT_SKILLS_MENU_ITEM_ID,
      label: getMainIntl().formatMessage({
        id: "main.appMenu.setup.agentSkills",
        defaultMessage: "Set Up Agent Skills…",
      }),
      enabled: options.enabled,
      click: options.onSetupAgentSkills,
    },
  ];
}

interface WindowFileMenuOptions {
  commandKeymapState: CommandKeymapState;
  onNewWindow: () => void;
  onCloseWindow: () => void;
}

export function buildWindowFileMenu(options: WindowFileMenuOptions): MenuItemConstructorOptions {
  const accelerator = (commandId: string): string | undefined =>
    toElectronAccelerator(getPrimaryCommandAccelerator(options.commandKeymapState, commandId));

  return {
    id: "menu.file",
    label: getMainIntl().formatMessage({ id: "main.appMenu.file.title", defaultMessage: "File" }),
    submenu: [
      {
        id: NEW_WINDOW_MENU_ITEM_ID,
        label: newWindowMenuLabel(),
        accelerator: accelerator("newWindow"),
        click: options.onNewWindow,
      },
      { type: "separator" },
      {
        id: "file.closeWindow",
        label: getMainIntl().formatMessage({
          id: "main.appMenu.file.closeWindow",
          defaultMessage: "Close Window",
        }),
        accelerator: accelerator("closeWindow"),
        click: options.onCloseWindow,
      },
    ],
  };
}

interface WorkbenchViewMenuOptions {
  readonly commandKeymapState: CommandKeymapState;
  readonly onExecuteCommand: (invocation: WorkbenchCommandInvocation) => void;
  readonly onReload: (ignoreCache: boolean) => void;
  readonly onToggleDevTools: () => void;
  readonly onZoom: (command: WindowZoomCommand) => void;
}

export function buildWorkbenchViewMenu({
  commandKeymapState,
  onExecuteCommand,
  onReload,
  onToggleDevTools,
  onZoom,
}: WorkbenchViewMenuOptions): MenuItemConstructorOptions {
  const commandItem = (
    id: string,
    commandId: WorkbenchCommandInvocation["commandId"],
    label: string,
  ): MenuItemConstructorOptions => ({
    id,
    label,
    accelerator: toElectronAccelerator(getPrimaryCommandAccelerator(commandKeymapState, commandId)),
    click: () => onExecuteCommand({ commandId, source: "menu" }),
  });
  /** `others` are the keys that do the same without being shown, as in every browser. */
  const zoomItems = (
    id: string,
    command: WindowZoomCommand,
    label: string,
    accelerator: string,
    others: readonly string[],
  ): MenuItemConstructorOptions[] => {
    const click = () => onZoom(command);
    return [
      { id, label, accelerator, click },
      ...others.map((other) => ({ label, accelerator: other, visible: false, click })),
    ];
  };
  return {
    id: "menu.view",
    label: getMainIntl().formatMessage({ id: "main.appMenu.view.title", defaultMessage: "View" }),
    submenu: [
      commandItem(
        TOGGLE_SIDE_PANEL_MENU_ITEM_ID,
        TOGGLE_SIDE_PANEL_COMMAND_ID,
        getMainIntl().formatMessage({
          id: "main.appMenu.view.toggleSidePanel",
          defaultMessage: "Toggle Side Panel",
        }),
      ),
      commandItem(
        TOGGLE_BOTTOM_PANEL_MENU_ITEM_ID,
        TOGGLE_BOTTOM_PANEL_COMMAND_ID,
        getMainIntl().formatMessage({
          id: "main.appMenu.view.toggleBottomPanel",
          defaultMessage: "Toggle Bottom Panel",
        }),
      ),
      commandItem(
        TOGGLE_FULL_VIEW_MENU_ITEM_ID,
        TOGGLE_FULL_VIEW_COMMAND_ID,
        getMainIntl().formatMessage({
          id: "main.appMenu.view.toggleFullView",
          defaultMessage: "Toggle Full View",
        }),
      ),
      { type: "separator" },
      // Electron's own items for these act on any page embedded in the window, shown or not.
      {
        id: "view.reload",
        label: getMainIntl().formatMessage({
          id: "main.appMenu.view.reload",
          defaultMessage: "Reload",
        }),
        accelerator: toElectronAccelerator(RELOAD_SHORTCUTS.reload),
        click: () => onReload(false),
      },
      {
        id: "view.forceReload",
        label: getMainIntl().formatMessage({
          id: "main.appMenu.view.forceReload",
          defaultMessage: "Force Reload",
        }),
        accelerator: toElectronAccelerator(RELOAD_SHORTCUTS.forceReload),
        click: () => onReload(true),
      },
      {
        id: "view.toggleDevTools",
        label: getMainIntl().formatMessage({
          id: "main.appMenu.view.toggleDevTools",
          defaultMessage: "Toggle Developer Tools",
        }),
        accelerator: commandKeymapState.platform === "macOS" ? "Alt+Command+I" : "Control+Shift+I",
        click: onToggleDevTools,
      },
      { type: "separator" },
      ...zoomItems(
        "view.resetZoom",
        "reset",
        getMainIntl().formatMessage({
          id: "main.appMenu.view.actualSize",
          defaultMessage: "Actual Size",
        }),
        "CommandOrControl+0",
        ["CommandOrControl+num0"],
      ),
      ...zoomItems(
        "view.zoomIn",
        "in",
        getMainIntl().formatMessage({
          id: "main.appMenu.view.zoomIn",
          defaultMessage: "Zoom In",
        }),
        "CommandOrControl+Plus",
        ["CommandOrControl+=", "CommandOrControl+numadd"],
      ),
      ...zoomItems(
        "view.zoomOut",
        "out",
        getMainIntl().formatMessage({
          id: "main.appMenu.view.zoomOut",
          defaultMessage: "Zoom Out",
        }),
        "CommandOrControl+-",
        ["CommandOrControl+numsub"],
      ),
      { type: "separator" },
      {
        role: "togglefullscreen",
        ...(commandKeymapState.platform === "windows" ? { accelerator: "F11" } : {}),
      },
    ],
  };
}

const acceleratorsIn = (items: readonly MenuItemConstructorOptions[]): string[] =>
  items.flatMap((item) =>
    Array.isArray(item.submenu) ? acceleratorsIn(item.submenu) : (item.accelerator ?? []),
  );

/** Every shortcut that acts in the app's windows, whether a command has it or it is fixed. */
export function readAppShortcuts(keymap: CommandKeymapState): string[] {
  return [
    ...keymap.entries
      .filter(({ available, shortcutScope }) => available && shortcutScope !== "os-global")
      // Dictation lasts while its key is held, and a menu never hears of a release.
      .filter(({ id }) => id !== "composerDictationHold")
      .flatMap(({ keybindings }) => keybindings.flatMap(({ key }) => key ?? [])),
    ...Object.values(FIND_MATCH_SHORTCUTS),
    ...PROJECT_JUMP_SHORTCUTS,
    ...Object.values(RELOAD_SHORTCUTS),
  ];
}

/**
 * Whether these keys write nothing wherever they are pressed. Keys without a modifier are text, or
 * belong to what has the keyboard, and on a Mac Option writes a character of its own.
 */
function isChord(accelerator: string, platform: CommandKeymapState["platform"]): boolean {
  const keys = accelerator.split("+");
  if (keys.includes("CommandOrControl") || keys.includes("Control")) return true;
  if (!keys.includes("Alt")) return false;
  const key = keys.at(-1)!;
  return platform !== "macOS" || (key.length > 1 && key !== "Space");
}

/**
 * The window's page hears most of the app's shortcuts itself. While a page embedded in it has the
 * keyboard, it hears none, and the keys that page has no use for come to this menu alone. So the
 * menu holds those shortcuts too, out of sight. `onShortcut` must act for an embedded page only:
 * what the window's own page left unused, it left on purpose.
 */
export function buildEmbeddedPageShortcuts(
  keymap: CommandKeymapState,
  shown: readonly MenuItemConstructorOptions[],
  onShortcut: (shortcut: string) => void,
): MenuItemConstructorOptions[] {
  const taken = new Set(acceleratorsIn(shown));
  return readAppShortcuts(keymap).flatMap((shortcut) => {
    const accelerator = toElectronAccelerator(shortcut);
    if (!accelerator || !isChord(accelerator, keymap.platform)) return [];
    if (taken.has(accelerator)) return [];
    taken.add(accelerator);
    return [{ label: shortcut, accelerator, visible: false, click: () => onShortcut(shortcut) }];
  });
}
