import type { ElectronApplication } from "playwright";
import { expect, test } from "vite-plus/test";
import { withEmbeddedPages } from "../../../scripts/testing/embedded-pages";
import type { ApplicationMenuFixture } from "../../../tests/fixtures/application-menu/electron-main";

const onMac = process.platform === "darwin";

/** Each document keeps the keys it heard, and uses those that `used` names. */
const documentHtml = (embedded = "") => `<style>
    body { margin: 0 }
    input, iframe, webview { display: flex; width: 300px; height: 40px; border: 0; padding: 0 }
    iframe { height: 80px }
    webview { height: 160px }
  </style>
  <input>${embedded}
  <script>
    var heard = [], used = [];
    addEventListener("keydown", (event) => {
      heard.push(event.key);
      if (used.includes(event.key)) event.preventDefault();
    });
  </script>`;

/** The window, a page embedded in it, and a frame of another site in that page: one below the other. */
const FIELDS = { window: 20, page: 60, frame: 100 } as const;
type Place = keyof typeof FIELDS;

/** The keys pressed here, as Windows names them and as a Mac keyboard numbers them. */
const KEYS = {
  j: { code: "KeyJ", windows: 74, mac: 38 },
  k: { code: "KeyK", windows: 75, mac: 40 },
  r: { code: "KeyR", windows: 82, mac: 15 },
  w: { code: "KeyW", windows: 87, mac: 13 },
  "=": { code: "Equal", windows: 187, mac: 24 },
} as const;

function withWindow(
  run: (fixture: {
    readonly application: ElectronApplication;
    readonly pageId: number;
    readonly evaluate: <T>(place: Place, script: string) => Promise<T>;
    /**
     * Clicks somewhere and presses ⌘ or Ctrl with a key there. The document uses that key or not,
     * and the key is held for long enough to repeat or not.
     */
    readonly press: (place: Place, key: keyof typeof KEYS, how?: "used" | "held") => Promise<void>;
    /** The documents that were loaded, in order. */
    readonly loaded: readonly string[];
    readonly told: () => Promise<ApplicationMenuFixture>;
  }) => Promise<void>,
): Promise<void> {
  return withEmbeddedPages(
    {
      fixture: "application-menu",
      documents: ({ own, other }) => ({
        window: documentHtml(`<webview src="${own}/page"></webview>`),
        page: documentHtml(`<iframe src="${other}/frame"></iframe>`),
        frame: documentHtml(),
      }),
      // Everywhere but on a Mac, a menu hears the keys of the active window only.
      windows: onMac ? "background" : "foreground",
    },
    async ({ application, evaluate, loaded, pointAt, window }) => {
      const pageId = await application.evaluate(
        ({ webContents }) =>
          webContents.getAllWebContents().find((contents) => contents.getType() === "webview")!.id,
      );
      const keyboardIn = () =>
        application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]!.webContents.focusedFrame?.url.split("/").at(-1),
        );
      const keyboard = await window.context().newCDPSession(window);
      await run({
        application,
        evaluate,
        loaded,
        pageId,
        press: async (place, key, how) => {
          const used = how === "used" ? [key] : [];
          await evaluate(place, `heard = []; used = ${JSON.stringify(used)}`);
          await pointAt(place, 20, FIELDS[place]);
          await window.mouse.down();
          await window.mouse.up();
          await expect.poll(keyboardIn).toBe(place);
          const event = {
            key,
            code: KEYS[key].code,
            modifiers: onMac ? 4 : 2,
            windowsVirtualKeyCode: KEYS[key].windows,
            // Chromium hands only the keys that have one on to the application.
            nativeVirtualKeyCode: onMac ? KEYS[key].mac : KEYS[key].windows,
            text: key,
            unmodifiedText: key,
          };
          const dispatch = (type: "rawKeyDown" | "keyUp", autoRepeat = false) =>
            keyboard.send("Input.dispatchKeyEvent", { ...event, type, autoRepeat });
          for (const autoRepeat of how === "held" ? [false, true, true] : [false])
            await dispatch("rawKeyDown", autoRepeat);
          // Nobody answers for the key's release once its page has made way for the reloaded one.
          void dispatch("keyUp").catch(() => undefined);
        },
        told: () => application.evaluate(() => globalThis.toldToWindow),
      });
    },
  );
}

test("carries out the shortcuts that a page has no use for, wherever the page is", () =>
  withWindow(async ({ application, evaluate, loaded, pageId, press, told }) => {
    const heard = (place: Place) => evaluate(place, "heard");
    for (const place of ["page", "frame"] as const) {
      const before = await told();
      await press(place, "k", "used");
      await expect.poll(() => heard(place)).toEqual(["k"]);
      await press(place, "k", "held");
      await expect.poll(() => heard(place)).toEqual(["k", "k", "k"]);
      await expect.poll(told).toEqual([
        ...before,
        {
          channel: "guest-shortcut-unused",
          payload: { webContentsId: pageId, shortcut: "CmdOrCtrl+K" },
        },
      ]);
    }

    // Ctrl+W closes a tab, never the window. A Mac compares a key made here by its letter alone, so
    // there it could stand for ⇧⌘W just as well.
    if (!onMac) {
      const before = await told();
      await press("page", "w");
      await expect.poll(told).toEqual([...before, { channel: "close-panel-tab" }]);
    }

    // The window's document hears its keys itself, and leaves some unused on purpose.
    const before = await told();
    await press("window", "k");
    await press("window", "j", "used");
    await press("window", "j", "held");
    await expect.poll(() => heard("window")).toEqual(["j", "j", "j"]);
    await expect.poll(told).toEqual([
      ...before,
      {
        channel: "execute-workbench-command",
        payload: expect.objectContaining({ commandId: "toggleBottomPanel", source: "menu" }),
      },
    ]);

    await press("window", "=");
    const zoomLevel = () =>
      application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.webContents.getZoomLevel(),
      );
    await expect.poll(zoomLevel).toBe(0.5);

    // On Windows the window draws the menu bar itself, so there must not be another one above it.
    const hasNativeMenuBar = await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.isMenuBarVisible(),
    );
    expect(hasNativeMenuBar).toBe(process.platform !== "win32");

    // Reload loads what has the keyboard, and a Terminal searches its history with the same key.
    const first = ["window", "page", "frame"];
    await press("window", "r", "used");
    await press("page", "r", "used");
    await press("page", "r");
    await expect.poll(() => loaded).toEqual([...first, "page", "frame"]);
    await press("window", "r");
    await expect.poll(() => loaded).toEqual([...first, "page", "frame", ...first]);
  }));
