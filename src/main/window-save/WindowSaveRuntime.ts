import { join } from "node:path";
import { BrowserWindow, desktopCapturer, nativeImage, systemPreferences } from "electron";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type {
  CommandKeybindingRejection,
  CommandKeymapState,
} from "../../shared/command-keybindings";
import type { WindowSavePermission } from "../../shared/mini";
import { MainConfig } from "../app/MainConfig";
import { ScopedCallbackRuntime } from "../app/ScopedCallbackRuntime";
import { GlobalCommandShortcut } from "../global-command-shortcut";
import { MiniRuntime } from "../mini/MiniRuntime";
import { ElectronDesktop } from "../platform/electron/ElectronDesktop";
import { ApplicationSettings } from "../settings/ApplicationSettings";
import { WindowRuntime } from "../window-runtime/WindowRuntime";
import { makeWindowSave, WindowSaveError, type WindowSave } from "./window-save";

const PICTURE_HEIGHT = 72;

export class WindowSaveRuntime extends Context.Service<
  WindowSaveRuntime,
  WindowSave & {
    readonly syncCommandKeymap: (
      state: CommandKeymapState,
    ) => Effect.Effect<CommandKeybindingRejection | null, WindowSaveError>;
    readonly decorateKeymap: (state: CommandKeymapState) => CommandKeymapState;
  }
>()("nodex/main/window-save/WindowSaveRuntime") {}

const PRIVACY_PANES: Record<WindowSavePermission, string> = {
  "screen-recording":
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
};

export const live = Layer.effect(
  WindowSaveRuntime,
  Effect.gen(function* () {
    const config = yield* MainConfig;
    const mini = yield* MiniRuntime;
    const { panel } = mini;
    if (!config.capabilities.appshot || !panel)
      return WindowSaveRuntime.of({
        save: Effect.void,
        act: () => Effect.void,
        syncCommandKeymap: () => Effect.succeed(null),
        decorateKeymap: (state) => state,
      });

    const windows = yield* WindowRuntime;
    const desktop = yield* ElectronDesktop;
    const settings = yield* ApplicationSettings;
    const callbacks = yield* ScopedCallbackRuntime;
    const { act, save } = yield* makeWindowSave({
      outboxRoot: join(config.nodexHome, "window-saves"),
      notices: {
        current: () => panel.windowSave,
        present: (next) => panel.presentWindowSave(next),
      },
      platform: {
        nodexInFront: () => {
          const focused = BrowserWindow.getFocusedWindow();
          return focused !== null && windows.has(focused.webContents.id);
        },
        thumbnail: (picture) => {
          const image = nativeImage.createFromBuffer(Buffer.from(picture));
          return image.isEmpty() ? null : image.resize({ height: PICTURE_HEIGHT }).toDataURL();
        },
        requestPermission: async (permission) => {
          // macOS lists an app in these settings only once it has asked.
          if (permission === "accessibility") systemPreferences.isTrustedAccessibilityClient(true);
          else
            await desktopCapturer
              .getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } })
              .catch(() => undefined);
          await desktop.shell.openExternal(PRIVACY_PANES[permission]);
        },
      },
    });
    const pressed = (): void => void callbacks.fork(save);
    // An isolated development instance can exercise the real handler without Accessibility access
    // to synthesize a system-wide keystroke.
    if (!config.isPackaged && config.environment.NODEX_DEV_WINDOW_SAVE_SIGNAL === "1")
      yield* Effect.acquireRelease(
        Effect.sync(() => void process.on("SIGUSR1", pressed)),
        () => Effect.sync(() => void process.off("SIGUSR1", pressed)),
      );
    const shortcut = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new GlobalCommandShortcut({
            commandId: "saveWindowToInbox",
            lockName: "nodex-save-window",
            onPressed: pressed,
          }),
      ),
      (owner) => Effect.sync(() => owner.dispose()),
    );
    const syncCommandKeymap = (state: CommandKeymapState) =>
      Effect.try({
        try: () => shortcut.sync(state),
        catch: (cause) => new WindowSaveError({ operation: "register-shortcut", cause }),
      });
    yield* settings.snapshot().pipe(
      Effect.flatMap((snapshot) => syncCommandKeymap(snapshot.commandKeymap)),
      Effect.catch((error) =>
        Effect.logWarning("Could not register the save-window shortcut", error),
      ),
    );
    return WindowSaveRuntime.of({
      save,
      act,
      syncCommandKeymap,
      decorateKeymap: (state) => shortcut.decorate(state),
    });
  }),
);
