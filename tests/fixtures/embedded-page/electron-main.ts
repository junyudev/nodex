import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import { app, BrowserWindow, ipcMain, webContents, type WebContents } from "electron";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import {
  BrowserPageSearches,
  type BrowserPageSearchOptions,
} from "../../../src/main/browser/browser-page-searches";
import {
  followKeyboard,
  keyboardArrival,
  settleKeyboard,
} from "../../../src/main/guests/guest-keyboard";
import { hearOut, reportGuestPresses } from "../../../src/main/guests/guest-press";
import type { EmbeddedPageHandover } from "../../../src/shared/ipc-api";

/** Searches the first page. */
export interface PageSearchFixture {
  /** Answers with the match the page goes to and how many it has: "2/6". */
  readonly search: (query: string, options?: BrowserPageSearchOptions) => Promise<string>;
  readonly step: (forward: boolean) => Promise<string>;
  readonly end: (atMatch: boolean) => void;
  /** Answers once the page has done everything it was asked for so far. */
  readonly settle: () => Promise<void>;
}
declare global {
  var pageSearch: PageSearchFixture;
  /** Answers once Main has dealt with whatever the window has told it of the keyboard. */
  var hearOfKeyboard: () => Promise<void>;
  /** Answers which document gets what is typed, once Main knows and a page is where it is taken. */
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
  const fork = yield* FiberSet.makeRuntime();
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
  const hear = async (heardPress: number, to?: EmbeddedPageHandover) => {
    if (to?.stage === "before") return settleKeyboard(window, heardPress, to);
    // oxlint-disable-next-line nodex/no-real-time-wait-in-tests -- What Chromium tells Main about the keyboard takes another way, and can be there first.
    await setTimeout(10);
    const settled = settleKeyboard(window, heardPress, to);
    if (to !== undefined) globalThis.meanwhile(webContents.fromId(to.pageId));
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
  ipcMain.handle("embedded-page:keyboard-moved", (_event, heardPress, to) => {
    const dealtWith = hear(heardPress, to);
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

  let query = "";
  let answer = (_found: string) => {};
  let work = fork(Effect.void);
  const answered = () => new Promise<string>((resolve) => (answer = resolve));
  const searches = new BrowserPageSearches(
    (next) => (work = fork(next)),
    (_contents, forward) => searches.begin(contents, query, { forward }),
  );
  contents.on("found-in-page", (_event, result) => {
    const found = searches.read(contents, result);
    if (found) answer(`${found.activeMatchOrdinal}/${found.matchCount}`);
  });
  globalThis.pageSearch = {
    search: (next, options) => {
      const found = answered();
      query = next;
      searches.begin(contents, query, options);
      return found;
    },
    step: (forward) => {
      const found = answered();
      searches.step(contents, query, forward);
      return found;
    },
    end: (atMatch) => searches.end(contents, atMatch),
    settle: () =>
      new Promise((resolve) => fork(Effect.andThen(Fiber.await(work), Effect.sync(resolve)))),
  };
  globalThis.findKeyboard = async () => {
    // The window tells Main of it once it has heard of it itself.
    await hearOut(window);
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
