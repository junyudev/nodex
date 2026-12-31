import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { launchTestElectron } from "../../scripts/testing/launch-electron";

interface WindowSnapshot {
  visible: boolean;
  focused: boolean;
  focusable: boolean;
  opacity: number;
}
interface WindowFixture {
  automaticId: number;
  deferredId: number;
  facts(): {
    windows: WindowSnapshot[];
    shows: WindowSnapshot[];
    focusEvents: number;
    dockVisible?: boolean;
    appActive?: boolean;
  };
}

test("keeps test apps and all their windows out of the desktop while CDP renders and edits", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "nodex-background-windows-"));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && entry[0] !== "ELECTRON_RUN_AS_NODE",
    ),
  );
  vi.stubEnv("NODEX_E2E_WINDOWS", undefined);
  const cleanup = () => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  };
  const application = await launchTestElectron({
    args: [path.resolve("tests/fixtures/background-windows/electron-main.cjs"), "--home", home],
    env,
    timeout: 10_000,
  }).catch((error: unknown) => {
    cleanup();
    throw error;
  });
  try {
    const page = await application.firstWindow();
    await page.getByRole("textbox", { name: "Message" }).fill("Background editing");
    await page.getByRole("button", { name: "Apply" }).click();
    expect(await page.locator("output").textContent()).toBe("Background editing");
    // A page that Chromium does not draw paints once a second, and would not get there in time.
    await page.evaluate(
      () =>
        new Promise<void>((painted) => {
          let left = 60;
          const paint = () => (left-- > 0 ? requestAnimationFrame(paint) : painted());
          paint();
        }),
    );

    const facts = () =>
      application.evaluate(() => (Reflect.get(globalThis, "testWindows") as WindowFixture).facts());
    const background = { focused: false, focusable: false, opacity: expect.closeTo(0, 2) };
    expect((await facts()).windows).toEqual([
      { ...background, visible: true },
      { ...background, visible: true },
      { ...background, visible: false },
    ]);

    const assertInactive = async () => {
      const current = await facts();
      expect(current.focusEvents).toBe(0);
      // Some desktops omit show events for transparent windows. Their visible state is checked above.
      for (const show of current.shows) expect(show).toMatchObject(background);
      for (const window of current.windows) expect(window).toMatchObject(background);
      if (process.platform !== "darwin") return;
      expect(current.dockVisible).toBe(false);
      expect(current.appActive).toBe(false);
    };
    await assertInactive();
    for (const method of ["show", "showInactive", "focus"] as const) {
      await application.evaluate(({ app, BrowserWindow }, method) => {
        const id = (Reflect.get(globalThis, "testWindows") as WindowFixture).deferredId;
        const window = BrowserWindow.fromId(id)!;
        window.hide();
        window[method]();
        app.focus({ steal: true });
      }, method);
      expect((await facts()).windows.every((window) => window.visible)).toBe(true);
      await assertInactive();
    }
    const pixel = await application.evaluate(async ({ BrowserWindow }) => {
      const id = (Reflect.get(globalThis, "testWindows") as WindowFixture).automaticId;
      const window = BrowserWindow.fromId(id)!;
      const image = await window.webContents.capturePage({ x: 0, y: 0, width: 1, height: 1 });
      return Array.from(image.toBitmap().subarray(0, 4));
    });
    // The display's color profile may round a channel differently.
    expect(pixel).toEqual([56, 34, 12, 255].map((channel) => expect.closeTo(channel, -1)));

    // Nor does a dialog come up in front of someone who is doing something else.
    const save = application.evaluate(({ dialog }) => dialog.showSaveDialog({}));
    await expect(save).rejects.toThrow("Replace dialog.showSaveDialog to answer it");
    // Neither does another app, a notification or a question from macOS, and no key is taken.
    const reach = await application.evaluate(
      ({ globalShortcut, Notification, shell, systemPreferences }) => {
        const { openExternal, openPath, showItemInFolder, trashItem } = shell;
        const functions = { openExternal, openPath, showItemInFolder, trashItem };
        if (process.platform === "darwin")
          Object.assign(functions, { askForMediaAccess: systemPreferences.askForMediaAccess });
        return {
          native: Object.entries(functions)
            .filter(([, run]) => String(run).includes("[native code]"))
            .map(([name]) => name),
          notifies: Notification.isSupported(),
          takesKeys: globalShortcut.register("Control+Alt+Shift+F12", () => {}),
        };
      },
    );
    expect(reach).toEqual({ native: [], notifies: false, takesKeys: false });
    const open = application.evaluate(({ shell }) => shell.openPath("/nothing/nodex-test"));
    await expect(open).rejects.toThrow("Replace shell.openPath to answer it");
    // An error that nothing catches ends the app, rather than wait for someone to close an alert.
    const exit = once(application.process(), "exit");
    await application.evaluate(() => {
      setTimeout(() => {
        throw new Error("Nothing catches this");
      });
    });
    expect(await exit).toEqual([1, null]);
  } finally {
    await application.close().finally(cleanup);
  }
}, 30_000);
