import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as Effect from "effect/Effect";
import { app, BrowserWindow, ipcMain, webContents, type WebContents } from "electron";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import {
  followKeyboard,
  keyboardArrival,
  settleKeyboard,
} from "../../../src/main/guests/guest-keyboard";
import { reportGuestPresses } from "../../../src/main/guests/guest-press";

declare global {
  /** Answers once Main has dealt with whatever the window has told it of the keyboard. */
  var hearOfKeyboard: () => Promise<void>;
  /** Answers which document gets what is typed, once a page is also where it is being taken. */
  var findKeyboard: () => Promise<string | undefined>;
  /** Has the mouse do something in the first page, at its field. */
  var useMouse: (type: "mouseDown" | "mouseMove" | "mouseUp") => void;
  /** Has someone press a key. Main hears of that, but not of the keys that Playwright makes up. */
  var useKeyboard: (contents?: WebContents) => void;
  /** What someone does in a page just as it is being taken back to where they were. */
  var meanwhile: (contents?: WebContents) => void;
}

const argument = (name: string) => process.argv[process.argv.indexOf(name) + 1]!;
app.setPath("userData", path.join(argument("--home"), "user-data"));

/** A window that shares its input and its keyboard with the pages it embeds, as the app's do. */
const program = Effect.gen(function* () {
  yield* Effect.promise(() => app.whenReady());
  const window = new BrowserWindow({
    width: 800,
    height: 600,
    webPreferences: {
      contextIsolation: false,
      preload: path.join(__dirname, "preload.js"),
      webviewTag: true,
    },
  });
  followKeyboard(window);
  const attached = new Promise<WebContents>((resolve) =>
    window.webContents.on("did-attach-webview", (_event, page) => {
      reportGuestPresses(window, page);
      resolve(page);
    }),
  );
  const hear = async (movedAt: number, to?: number) => {
    // oxlint-disable-next-line nodex/no-real-time-wait-in-tests -- What Chromium tells Main about the keyboard takes another way, and can be there first.
    await setTimeout(10);
    const settled = settleKeyboard(window, movedAt, to);
    if (to !== undefined) globalThis.meanwhile(webContents.fromId(to));
    await settled;
  };
  const focused = () => {
    const frame = window.webContents.focusedFrame;
    return frame ? webContents.fromFrame(frame) : undefined;
  };
  globalThis.useKeyboard = (one = focused()) =>
    one?.sendInputEvent({ keyCode: "Shift", type: "keyDown" });
  globalThis.meanwhile = globalThis.useKeyboard;
  let heard = Promise.resolve();
  ipcMain.handle("embedded-page:keyboard-moved", (_event, movedAt, to) => {
    const dealtWith = hear(movedAt, to);
    heard = heard.then(() => dealtWith);
    return dealtWith;
  });
  globalThis.hearOfKeyboard = async () => {
    const before = heard;
    await before;
    if (heard !== before) await globalThis.hearOfKeyboard();
  };
  yield* Effect.promise(() => window.loadURL(argument("--url")));
  const contents = yield* Effect.promise(() => attached);
  globalThis.useMouse = (type) =>
    contents.sendInputEvent({ button: "left", clickCount: 1, type, x: 4, y: 4 });

  globalThis.findKeyboard = async () => {
    await globalThis.hearOfKeyboard();
    await keyboardArrival(focused() ?? window.webContents);
    return window.webContents.focusedFrame?.url.split("/")[3];
  };
  yield* Effect.callback<void>((resume) => {
    const quit = () => resume(Effect.void);
    app.once("before-quit", quit);
    return Effect.sync(() => app.removeListener("before-quit", quit));
  });
}).pipe(Effect.scoped);
NodeRuntime.runMain(program);
