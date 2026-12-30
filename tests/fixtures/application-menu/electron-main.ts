import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { app, BrowserWindow, webContents } from "electron";
import path from "node:path";
import { layer as callbacks } from "../../../src/main/app/ScopedCallbackRuntime";
import * as ApplicationMenuRuntime from "../../../src/main/host-runtime/ApplicationMenuRuntime";
import { resolveCodexTitleBarOptions } from "../../../src/main/window-navigation-chrome";
import type { WindowRuntimeService } from "../../../src/main/window-runtime/WindowRuntime";
import { createCommandKeymapState } from "../../../src/shared/command-keybindings";
import { resolveRuntimePlatform } from "../../../src/shared/runtime-platform";

/** What the window's document was told, oldest first. */
export type ApplicationMenuFixture = { channel: string; payload: unknown }[];
declare global {
  var toldToWindow: ApplicationMenuFixture;
}

const argument = (name: string) => process.argv[process.argv.indexOf(name) + 1]!;
const home = argument("--home");
app.setPath("userData", path.join(home, "user-data"));

/** The app's own menu over a window that is framed as the app frames its windows. */
const program = Effect.gen(function* () {
  yield* Effect.promise(() => app.whenReady());
  const window = new BrowserWindow({
    width: 640,
    height: 480,
    autoHideMenuBar: process.platform === "win32",
    ...resolveCodexTitleBarOptions({ platform: process.platform }),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
    },
  });
  // A test window that stays out of the desktop never gets the keyboard from the system.
  if (!window.isFocusable()) window.webContents.isFocused = () => true;
  globalThis.toldToWindow = [];
  window.webContents.send = (channel, payload) => {
    globalThis.toldToWindow.push({ channel, payload });
  };
  const menu = ApplicationMenuRuntime.live({
    browser: {
      reloadPage: (id) => {
        webContents.fromId(id)!.reload();
        return true;
      },
      restorePageZooms: () => {},
      zoomPage: () => false,
    },
    checkForUpdates: Effect.void,
    initialCommandKeymap: createCommandKeymapState({}, resolveRuntimePlatform()),
    isPackaged: false,
    platform: process.platform,
    requestNewWindow: () => {},
    resourcesPath: home,
    showMessage: () => Effect.succeed({ response: 0, checkboxChecked: false }),
    windows: {
      all: () => [window],
      events: Stream.never,
      get: () => window,
      getLastFocused: () => window,
    } as unknown as WindowRuntimeService,
  }).pipe(Layer.provide(callbacks));
  yield* Effect.promise(() => window.loadURL(argument("--url")));
  yield* Layer.launch(menu);
}).pipe(
  Effect.raceFirst(
    Effect.callback<void>((resume) => {
      const quit = () => resume(Effect.void);
      app.once("before-quit", quit);
      return Effect.sync(() => app.removeListener("before-quit", quit));
    }),
  ),
);
NodeRuntime.runMain(program, { disableErrorReporting: true });
