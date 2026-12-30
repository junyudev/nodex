import { CoreRequestClass } from "../core-runtime/CoreRequestClass";
import { ApplicationMenuSnapshots } from "../application-menu-snapshot";
import type { ApplicationMenuSnapshot } from "../../shared/application-menu";
import type { IpcEvents } from "../../shared/ipc-api";
import type { BrowserWindow } from "electron";
import { WebContentsDestructionSubscriptions } from "../platform/electron/WebContentsDestructionSubscriptions";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import {
  app,
  Menu,
  webContents,
  nativeTheme,
  type WebContents,
  type MenuItemConstructorOptions,
  type MessageBoxOptions,
  type MessageBoxReturnValue,
} from "electron";
import {
  EXECUTE_FOCUSED_HISTORY_CHANNEL,
  type FocusedHistoryPublication,
  type SurfaceHistorySnapshot,
} from "../../shared/surface-history";
import { join } from "node:path";
import type { CommandKeymapState } from "../../shared/command-keybindings";
import {
  commandTitleMessage,
  getPrimaryCommandAccelerator,
  matchesKeyboardEventToAccelerator,
  NEXT_PANEL_TAB_COMMAND_ID,
  PREVIOUS_PANEL_TAB_COMMAND_ID,
  toElectronAccelerator,
} from "../../shared/command-keybindings";
import { PAGE_FILE_HTML_SCHEME } from "../../shared/page-file-html";
import {
  CLOSE_PANEL_TAB_HOST_CHANNEL,
  CYCLE_PANEL_TAB_NEXT_HOST_CHANNEL,
  CYCLE_PANEL_TAB_PREVIOUS_HOST_CHANNEL,
  NAVIGATE_BACK_HOST_CHANNEL,
  NAVIGATE_FORWARD_HOST_CHANNEL,
  WORKBENCH_CONTENT_SEARCH_COMMAND,
  WORKBENCH_THREAD_RENAME_COMMAND,
  WORKBENCH_SIDEBAR_TOGGLE_COMMAND,
  type WorkbenchContentSearchHostChannel,
  type WorkbenchNavigationHostChannel,
  type WorkbenchPanelTabCloseHostChannel,
  type WorkbenchPanelTabCycleHostChannel,
  type WorkbenchSidebarToggleHostChannel,
  type WorkbenchThreadRenameHostChannel,
} from "../../shared/window-navigation";
import {
  EXECUTE_WORKBENCH_COMMAND_HOST_CHANNEL,
  type WorkbenchCommandInvocation,
} from "../../shared/workbench-commands";
import {
  buildEmbeddedPageShortcuts,
  buildNodexSetupMenuItems,
  buildWindowFileMenu,
  buildWindowEditMenu,
  buildWorkbenchViewMenu,
  newWindowMenuLabel,
  readAppShortcuts,
  windowHistoryMenuLabel,
} from "../application-menu";
import { runAgentSkillSetup } from "../agent-skill-setup";
import { installCliCommand } from "../cli-command-installer";
import { safeSendToWindow } from "../ipc-safe-send";
import { getLogger } from "../logging/logger";
import { ScopedCallbackRuntime } from "../app/ScopedCallbackRuntime";
import type { AppUpdateRuntimeError } from "./AppUpdateRuntime";
import type { WindowRuntimeService } from "../window-runtime/WindowRuntime";
import type { BrowserGuestHost } from "../browser-application/BrowserApplication";
import { browserShortcutEvent } from "../browser-application/browser-guest-shortcuts";
import { syncWindowNavigationChrome, type WindowZoomCommand } from "../window-navigation-chrome";
import { getMainIntl, onMainLocaleChange } from "../i18n/main-intl";
import { getFocusedFrameOwner } from "../platform/electron/FocusedWebContents";

type MenuContents = Pick<
  WebContents,
  | "id"
  | "getURL"
  | "getZoomLevel"
  | "isDestroyed"
  | "redo"
  | "reload"
  | "reloadIgnoringCache"
  | "setZoomLevel"
  | "toggleDevTools"
  | "undo"
> & { readonly hostWebContents?: Pick<WebContents, "id"> | null };

export interface ApplicationMenuNativePort {
  readonly shouldUseDarkColors: () => boolean;
  readonly getFocusedWebContents: () => MenuContents | null;
  /** The page that a page's developer tools belong to, or null when it is no such tools. */
  readonly findInspected: (contents: MenuContents) => MenuContents | null;
  readonly buildFromTemplate: (template: MenuItemConstructorOptions[]) => Menu;
  readonly homePath: string;
  readonly isInApplicationsFolder: boolean;
  readonly setApplicationMenu: (menu: Menu | null) => void;
  readonly setDockMenu: (menu: Menu | null) => void;
  readonly subscribe: (listeners: {
    readonly focusChanged: () => void;
    /** Before the page that has the keyboard gets a key, and long before the menu does. */
    readonly keyPressed: (
      contents: Pick<WebContents, "setIgnoreMenuShortcuts">,
      input: Electron.Input,
    ) => void;
  }) => () => void;
}

export interface ApplicationMenuRuntimeOptions {
  readonly browser: Pick<BrowserGuestHost, "reloadPage" | "restorePageZooms" | "zoomPage">;
  readonly checkForUpdates: Effect.Effect<unknown, AppUpdateRuntimeError>;
  readonly environmentPath?: string;
  readonly initialCommandKeymap: CommandKeymapState;
  readonly isPackaged: boolean;
  readonly native?: ApplicationMenuNativePort;
  readonly onKeymapChanged?: (keymap: CommandKeymapState) => void;
  readonly platform: NodeJS.Platform;
  readonly requestNewWindow: () => void;
  readonly resourcesPath: string;
  readonly showMessage: (options: MessageBoxOptions) => Effect.Effect<MessageBoxReturnValue>;
  readonly windows: WindowRuntimeService;
}

export class ApplicationMenuRuntime extends Context.Service<
  ApplicationMenuRuntime,
  {
    readonly snapshot: (webContentsId: number) => Effect.Effect<ApplicationMenuSnapshot>;
    readonly invoke: (webContentsId: number, itemId: string) => Effect.Effect<boolean>;
    readonly refresh: (commandKeymap: CommandKeymapState) => void;
    readonly bindHistory: (webContentsId: number) => Effect.Effect<number>;
    readonly publishHistory: (
      webContentsId: number,
      publication: FocusedHistoryPublication,
    ) => Effect.Effect<void>;
  }
>()("nodex/main/host-runtime/ApplicationMenuRuntime") {}

const electronNative = (
  rendererDestruction: WebContentsDestructionSubscriptions["Service"],
): ApplicationMenuNativePort => ({
  shouldUseDarkColors: () => nativeTheme.shouldUseDarkColors,
  getFocusedWebContents: getFocusedFrameOwner,
  findInspected: (tools) =>
    webContents
      .getAllWebContents()
      .find((contents) => contents.devToolsWebContents?.id === tools.id) ?? null,
  buildFromTemplate: (template) => Menu.buildFromTemplate(template),
  homePath: app.getPath("home"),
  isInApplicationsFolder:
    typeof app.isInApplicationsFolder !== "function" || app.isInApplicationsFolder(),
  setApplicationMenu: (menu) => Menu.setApplicationMenu(menu),
  setDockMenu: (menu) => app.dock?.setMenu(menu ?? Menu.buildFromTemplate([])),
  subscribe: ({ focusChanged, keyPressed }) => {
    const releases = new Map<WebContents, () => void>();
    const attach = (contents: WebContents) => {
      if (contents.isDestroyed() || releases.has(contents)) return;
      const onInput = (_event: Electron.Event, input: Electron.Input) => {
        if (input.type === "keyDown") keyPressed(contents, input);
      };
      const release = () => {
        contents.off("focus", focusChanged);
        contents.off("blur", focusChanged);
        contents.off("before-input-event", onInput);
        releaseDestruction();
        releases.delete(contents);
      };
      const destroyed = () => {
        release();
        focusChanged();
      };
      contents.on("focus", focusChanged);
      contents.on("blur", focusChanged);
      contents.on("before-input-event", onInput);
      const releaseDestruction = rendererDestruction.subscribe(contents, destroyed);
      releases.set(contents, release);
    };
    const created = (_event: Electron.Event, contents: WebContents) => attach(contents);
    webContents.getAllWebContents().forEach(attach);
    app.on("web-contents-created", created);
    app.on("browser-window-focus", focusChanged);
    return () => {
      app.off("web-contents-created", created);
      app.off("browser-window-focus", focusChanged);
      for (const release of releases.values()) release();
    };
  },
});

export const live = (
  options: ApplicationMenuRuntimeOptions,
): Layer.Layer<ApplicationMenuRuntime, never, ScopedCallbackRuntime> =>
  Layer.effect(
    ApplicationMenuRuntime,
    Effect.gen(function* () {
      const rendererDestruction = yield* WebContentsDestructionSubscriptions;
      const callbacks = yield* ScopedCallbackRuntime;
      const logger = getLogger({ component: "application-menu-runtime" });
      const native = options.native ?? electronNative(rendererDestruction);
      const reportFailure = (operation: string) =>
        Effect.catchCause((cause) =>
          Effect.sync(() => logger.warn("Application menu action failed", { operation, cause })),
        );
      const fork = <A, E>(operation: string, effect: Effect.Effect<A, E>): void => {
        callbacks.fork(
          effect.pipe(
            Effect.provideService(CoreRequestClass, "interactive"),
            reportFailure(operation),
            Effect.asVoid,
          ),
        );
      };
      const snapshots = new ApplicationMenuSnapshots();
      let invocationWindow: BrowserWindow | null = null;
      const targetWindow = () => invocationWindow ?? options.windows.getLastFocused();
      const focusedContents = () => {
        const focused = native.getFocusedWebContents();
        if (!invocationWindow) return focused;
        if (focused?.id === invocationWindow.webContents.id) return focused;
        const owner = focused?.hostWebContents;
        return owner?.id === invocationWindow.webContents.id
          ? focused
          : invocationWindow.webContents;
      };
      const zoomFocusedContents = (command: WindowZoomCommand): void => {
        const window = targetWindow();
        const focused = focusedContents() ?? window?.webContents;
        if (!focused || focused.isDestroyed()) return;
        if (options.browser.zoomPage(focused.id, command)) return;
        focused.setZoomLevel(
          command === "reset" ? 0 : focused.getZoomLevel() + (command === "in" ? 0.5 : -0.5),
        );
        if (focused.id !== window?.webContents.id) return;
        // Electron zooms everything embedded in a window along with it.
        options.browser.restorePageZooms();
        // Chromium shares normal page zoom by origin, including other app windows.
        for (const candidate of options.windows.all()) {
          syncWindowNavigationChrome(candidate, options.platform, native.shouldUseDarkColors());
        }
      };
      /** Loads what has the keyboard again if it is a page of its own, and the window otherwise. */
      const reloadFocusedContents = (ignoreCache: boolean): void => {
        const focused = focusedContents();
        if (focused && options.browser.reloadPage(focused.id, ignoreCache)) return;
        const contents = focused?.getURL().startsWith(`${PAGE_FILE_HTML_SCHEME}:`)
          ? focused
          : targetWindow()?.webContents;
        if (!contents || contents.isDestroyed()) return;
        if (ignoreCache) contents.reloadIgnoringCache();
        else contents.reload();
      };
      const toggleDevTools = (): void => {
        const focused = focusedContents() ?? targetWindow()?.webContents;
        if (!focused || focused.isDestroyed()) return;
        (native.findInspected(focused) ?? focused).toggleDevTools();
      };
      let applicationMenu: Menu | null = null;
      let historyGeneration = 0;
      const historyByWindow = new Map<number, FocusedHistoryPublication>();
      const updateHistoryItems = () => {
        const window = targetWindow();
        const focused = focusedContents();
        const hostId = window?.webContents.id;
        const snapshot: SurfaceHistorySnapshot | null =
          hostId !== undefined && (!focused || focused.id === hostId)
            ? (historyByWindow.get(hostId)?.snapshot ?? null)
            : null;
        for (const direction of ["undo", "redo"] as const) {
          const item = applicationMenu?.getMenuItemById(`edit.${direction}`);
          if (!item) continue;
          const capability = snapshot?.[direction];
          item.label = windowHistoryMenuLabel(direction, capability?.label);
          item.enabled = capability?.acceptsIntent ?? true;
        }
      };
      const bindHistory = Effect.fn("ApplicationMenuRuntime.bindHistory")((webContentsId: number) =>
        Effect.sync(() => {
          const generation = ++historyGeneration;
          historyByWindow.set(webContentsId, { generation, sequence: -1, snapshot: null });
          updateHistoryItems();
          return generation;
        }),
      );
      const publishHistory = Effect.fn("ApplicationMenuRuntime.publishHistory")(
        (webContentsId: number, publication: FocusedHistoryPublication) =>
          Effect.sync(() => {
            const previous = historyByWindow.get(webContentsId);
            if (
              !previous ||
              previous.generation !== publication.generation ||
              previous.sequence >= publication.sequence
            )
              return;
            const before = previous.snapshot;
            const next = publication.snapshot;
            if (
              before &&
              next &&
              before.ownerId === next.ownerId &&
              (before.generation > next.generation ||
                (before.generation === next.generation && before.revision > next.revision))
            )
              return;
            historyByWindow.set(webContentsId, publication);
            updateHistoryItems();
          }),
      );
      const installCommandLineTool = Effect.gen(function* () {
        const result = yield* Effect.sync(() =>
          installCliCommand({
            environmentPath: options.environmentPath,
            sourcePath: join(options.resourcesPath, "bin/nodex"),
            targetPath: join(native.homePath, ".local/bin/nodex"),
          }),
        );
        const statusMessage =
          result.status === "already-installed"
            ? getMainIntl().formatMessage({
                id: "main.dialog.installCli.alreadyInstalled",
                defaultMessage: "The Nodex command line tool is already installed.",
              })
            : result.status === "updated"
              ? getMainIntl().formatMessage({
                  id: "main.dialog.installCli.updated",
                  defaultMessage: "The Nodex command line tool was updated.",
                })
              : getMainIntl().formatMessage({
                  id: "main.dialog.installCli.installed",
                  defaultMessage: "The Nodex command line tool was installed.",
                });
        const pathMessage = result.pathConfigured
          ? getMainIntl().formatMessage(
              {
                id: "main.dialog.installCli.configuredDetail",
                defaultMessage: "Run it as:\n\n{command}\n\nInstalled link: {path}",
              },
              { command: "nodex --help", path: result.targetPath },
            )
          : getMainIntl().formatMessage(
              {
                id: "main.dialog.installCli.configurePathDetail",
                defaultMessage:
                  "Installed link: {path}\n\nAdd this line to your shell profile, then open a new terminal:\n\n{command}",
              },
              { path: result.targetPath, command: 'export PATH="$HOME/.local/bin:$PATH"' },
            );
        yield* options.showMessage({
          type: "info",
          buttons: [
            getMainIntl().formatMessage({ id: "main.dialog.common.ok", defaultMessage: "OK" }),
          ],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
          message: statusMessage,
          detail: pathMessage,
        });
        yield* runAgentSkillSetup({
          cliPath: result.sourcePath,
          onlyWhenMissing: true,
          pathConfigured: result.pathConfigured,
          showMessageBox: options.showMessage,
        });
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() =>
            logger.error("Could not install the Nodex command line tool", { cause }),
          ).pipe(
            Effect.andThen(
              options.showMessage({
                type: "error",
                buttons: [
                  getMainIntl().formatMessage({
                    id: "main.dialog.common.ok",
                    defaultMessage: "OK",
                  }),
                ],
                defaultId: 0,
                cancelId: 0,
                noLink: true,
                message: getMainIntl().formatMessage({
                  id: "main.dialog.installCli.failed",
                  defaultMessage: "Could not install the Nodex command line tool.",
                }),
                detail: Cause.pretty(cause),
              }),
            ),
          ),
        ),
      );
      const setupAgentSkills = runAgentSkillSetup({
        cliPath: join(options.resourcesPath, "bin/nodex"),
        showMessageBox: options.showMessage,
      });

      const snapshot = (webContentsId: number) =>
        Effect.sync(() => {
          const window = options.windows.get(webContentsId);
          if (
            !window ||
            window.isDestroyed() ||
            window.webContents.isDestroyed() ||
            options.platform !== "win32"
          )
            return { menus: [] };
          invocationWindow = window;
          try {
            updateHistoryItems();
          } finally {
            invocationWindow = null;
          }
          return snapshots.read(webContentsId, applicationMenu);
        });
      const invoke = (webContentsId: number, itemId: string) =>
        Effect.sync(() => {
          const window = options.windows.get(webContentsId);
          if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return false;
          invocationWindow = window;
          try {
            updateHistoryItems();
            const item = snapshots.resolve(webContentsId, itemId);
            if (!item) return false;
            item.click(
              { triggeredByAccelerator: false } as Electron.KeyboardEvent,
              window,
              focusedContents() as WebContents,
            );
            return true;
          } finally {
            invocationWindow = null;
          }
        });
      let currentCommandKeymap = options.initialCommandKeymap;
      /** A shortcut acts once, however long its keys are held, but a menu acts on every repeat. */
      const keepHeldShortcutFromMenu = (
        contents: Pick<WebContents, "setIgnoreMenuShortcuts">,
        input: Electron.Input,
      ): void => {
        const press = browserShortcutEvent(input);
        const { platform } = currentCommandKeymap;
        contents.setIgnoreMenuShortcuts(
          input.isAutoRepeat &&
            readAppShortcuts(currentCommandKeymap).some((shortcut) =>
              matchesKeyboardEventToAccelerator(press, shortcut, platform),
            ),
        );
      };
      const refresh = (commandKeymap: CommandKeymapState): void => {
        currentCommandKeymap = commandKeymap;
        options.onKeymapChanged?.(commandKeymap);
        const checkForUpdatesLabel = getMainIntl().formatMessage({
          id: "main.appMenu.app.checkForUpdates",
          defaultMessage: "Check for Updates…",
        });
        const accelerator = (commandId: string): string | undefined =>
          toElectronAccelerator(getPrimaryCommandAccelerator(commandKeymap, commandId));
        const commandLabel = ({ id, label }: { id: string; label: string }) =>
          getMainIntl().formatMessage(commandTitleMessage({ id, title: label }));
        const sendWorkbenchCommand = (invocation: WorkbenchCommandInvocation): void => {
          safeSendToWindow(targetWindow(), EXECUTE_WORKBENCH_COMMAND_HOST_CHANNEL, [invocation]);
        };
        const sendNavigationMessage = (
          channel:
            | WorkbenchNavigationHostChannel
            | WorkbenchSidebarToggleHostChannel
            | WorkbenchThreadRenameHostChannel
            | WorkbenchContentSearchHostChannel
            | WorkbenchPanelTabCycleHostChannel
            | WorkbenchPanelTabCloseHostChannel,
        ): void => {
          safeSendToWindow(targetWindow(), channel);
        };
        const dockTemplate: MenuItemConstructorOptions[] = [
          {
            label: newWindowMenuLabel(),
            accelerator: accelerator("newWindow"),
            click: options.requestNewWindow,
          },
        ];
        native.setDockMenu(native.buildFromTemplate(dockTemplate));

        const appTemplate: MenuItemConstructorOptions[] = [
          ...(options.platform === "darwin"
            ? [
                {
                  role: "appMenu",
                  submenu: [
                    {
                      label: checkForUpdatesLabel,
                      click: () => fork("check-for-updates", options.checkForUpdates),
                    },
                    ...buildNodexSetupMenuItems({
                      enabled: options.isPackaged && native.isInApplicationsFolder,
                      onInstallCli: () => fork("install-cli", installCommandLineTool),
                      onSetupAgentSkills: () => fork("setup-agent-skills", setupAgentSkills),
                    }),
                  ],
                } satisfies MenuItemConstructorOptions,
              ]
            : []),
          buildWindowFileMenu({
            commandKeymapState: commandKeymap,
            onNewWindow: options.requestNewWindow,
            onCloseWindow: () => {
              const window = targetWindow();
              if (!window || window.isDestroyed()) return;
              window.close();
            },
          }),
          buildWindowEditMenu(options.platform, (direction) => {
            const window = targetWindow();
            const focused = focusedContents();
            if (focused && focused.id !== window?.webContents.id) {
              if (!focused.isDestroyed()) focused[direction]();
              return;
            }
            safeSendToWindow(window, EXECUTE_FOCUSED_HISTORY_CHANNEL, [direction]);
          }),
          {
            id: "menu.navigate",
            label: getMainIntl().formatMessage({
              id: "main.appMenu.navigate.title",
              defaultMessage: "Navigate",
            }),
            submenu: [
              {
                label: getMainIntl().formatMessage({
                  id: "main.appMenu.navigate.back",
                  defaultMessage: "Back",
                }),
                accelerator: accelerator("navigateBack"),
                click: () => sendNavigationMessage(NAVIGATE_BACK_HOST_CHANNEL),
              },
              {
                label: getMainIntl().formatMessage({
                  id: "main.appMenu.navigate.forward",
                  defaultMessage: "Forward",
                }),
                accelerator: accelerator("navigateForward"),
                click: () => sendNavigationMessage(NAVIGATE_FORWARD_HOST_CHANNEL),
              },
              { type: "separator" },
              {
                label: commandLabel(WORKBENCH_CONTENT_SEARCH_COMMAND),
                accelerator: accelerator(WORKBENCH_CONTENT_SEARCH_COMMAND.id),
                click: () => sendNavigationMessage(WORKBENCH_CONTENT_SEARCH_COMMAND.hostChannel),
              },
              { type: "separator" },
              {
                label: getMainIntl().formatMessage({
                  id: "main.appMenu.navigate.previousPanelTab",
                  defaultMessage: "Previous Panel Tab",
                }),
                accelerator: accelerator(PREVIOUS_PANEL_TAB_COMMAND_ID),
                click: () => sendNavigationMessage(CYCLE_PANEL_TAB_PREVIOUS_HOST_CHANNEL),
              },
              {
                label: getMainIntl().formatMessage({
                  id: "main.appMenu.navigate.nextPanelTab",
                  defaultMessage: "Next Panel Tab",
                }),
                accelerator: accelerator(NEXT_PANEL_TAB_COMMAND_ID),
                click: () => sendNavigationMessage(CYCLE_PANEL_TAB_NEXT_HOST_CHANNEL),
              },
              {
                label: getMainIntl().formatMessage({
                  id: "main.appMenu.navigate.closePanelTab",
                  defaultMessage: "Close Panel Tab",
                }),
                accelerator: accelerator("closeTab"),
                click: () => sendNavigationMessage(CLOSE_PANEL_TAB_HOST_CHANNEL),
              },
              { type: "separator" },
              {
                label: commandLabel(WORKBENCH_SIDEBAR_TOGGLE_COMMAND),
                accelerator: accelerator("toggleSidebar"),
                click: () => sendNavigationMessage(WORKBENCH_SIDEBAR_TOGGLE_COMMAND.hostChannel),
              },
              {
                label: commandLabel(WORKBENCH_THREAD_RENAME_COMMAND),
                accelerator: accelerator("renameThread"),
                click: () => sendNavigationMessage(WORKBENCH_THREAD_RENAME_COMMAND.hostChannel),
              },
            ],
          },
          buildWorkbenchViewMenu({
            commandKeymapState: commandKeymap,
            onExecuteCommand: sendWorkbenchCommand,
            onReload: reloadFocusedContents,
            onToggleDevTools: toggleDevTools,
            onZoom: zoomFocusedContents,
          }),
          // Other systems have these in the window's frame, and there the role would take ⌃W and ⌃M.
          ...(options.platform === "darwin"
            ? [{ role: "windowMenu" } satisfies MenuItemConstructorOptions]
            : []),
        ];
        if (options.platform === "win32") {
          const file = appTemplate.find((item) => item.id === "menu.file")!;
          (file.submenu as MenuItemConstructorOptions[]).push(
            { type: "separator" },
            { role: "quit", accelerator: "Ctrl+Q" },
          );
          const edit = appTemplate.find((item) => item.role === "editMenu")!;
          edit.label = getMainIntl().formatMessage({
            id: "main.appMenu.edit.title",
            defaultMessage: "Edit",
          });
          (edit.submenu as MenuItemConstructorOptions[]).push(
            { type: "separator" },
            {
              label: getMainIntl().formatMessage({
                id: "main.appMenu.edit.settings",
                defaultMessage: "Settings",
              }),
              accelerator: accelerator("settings"),
              click: () => sendWorkbenchCommand({ commandId: "settings", source: "menu" }),
            },
          );
          const navigationIndex = appTemplate.findIndex((item) => item.id === "menu.navigate");
          const [navigation] = appTemplate.splice(navigationIndex, 1);
          const view = appTemplate.find((item) => item.id === "menu.view")!;
          (view.submenu as MenuItemConstructorOptions[]).push({ type: "separator" }, navigation!);
          appTemplate.push({
            label: getMainIntl().formatMessage({
              id: "main.appMenu.help.title",
              defaultMessage: "Help",
            }),
            submenu: [
              {
                label: checkForUpdatesLabel,
                click: () => fork("check-for-updates", options.checkForUpdates),
              },
              { type: "separator" },
              { role: "about" },
            ],
          });
        }
        const view = appTemplate.find((item) => item.id === "menu.view")!;
        (view.submenu as MenuItemConstructorOptions[]).push(
          ...buildEmbeddedPageShortcuts(commandKeymap, appTemplate, (shortcut) => {
            const window = targetWindow();
            const page = focusedContents();
            if (!page || page.hostWebContents?.id !== window?.webContents.id) return;
            const channel = "guest-shortcut-unused" satisfies keyof IpcEvents;
            const payload: IpcEvents[typeof channel] = { webContentsId: page.id, shortcut };
            safeSendToWindow(window, channel, [payload]);
          }),
        );
        snapshots.clear();
        applicationMenu = native.buildFromTemplate(appTemplate);
        native.setApplicationMenu(applicationMenu);
        updateHistoryItems();
      };

      yield* Effect.acquireRelease(
        Effect.sync(() =>
          native.subscribe({
            focusChanged: updateHistoryItems,
            keyPressed: keepHeldShortcutFromMenu,
          }),
        ),
        (release) => Effect.sync(release),
      );
      yield* options.windows.events.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            if (event.kind === "released") {
              historyByWindow.delete(event.window.webContentsId);
              snapshots.release(event.window.webContentsId);
            }
            updateHistoryItems();
          }),
        ),
        Effect.forkScoped,
      );

      return yield* Effect.acquireRelease(
        Effect.sync(() => {
          refresh(currentCommandKeymap);
          const releaseLocale = onMainLocaleChange(() => refresh(currentCommandKeymap));
          return {
            service: ApplicationMenuRuntime.of({
              refresh,
              bindHistory,
              publishHistory,
              snapshot,
              invoke,
            }),
            releaseLocale,
          };
        }),
        ({ releaseLocale }) =>
          Effect.sync(() => {
            releaseLocale();
            native.setDockMenu(null);
            native.setApplicationMenu(null);
            applicationMenu = null;
            historyByWindow.clear();
            snapshots.clear();
          }),
      ).pipe(Effect.map(({ service }) => service));
    }),
  ).pipe(Layer.provide(WebContentsDestructionSubscriptions.live));
