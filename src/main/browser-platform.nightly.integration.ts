import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, test } from "vite-plus/test";
import { build } from "esbuild";
import type { ElectronApplication } from "playwright";
import { launchTestElectron } from "../../scripts/testing/launch-electron";

interface BrowserPlatformFixture {
  createGuest(id: string, url: string): Promise<number>;
  execute(id: string, expression: string): Promise<unknown>;
  load(id: string, url: string): Promise<void>;
  remove(id: string): void;
}

const fixtureMain = path.resolve("tests/fixtures/browser-platform/electron-main.cjs");
const temporaryDirectories: string[] = [];

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Browser integration server did not bind a TCP port");
  }
  return address.port;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function stopApplication(application: ElectronApplication): Promise<void> {
  await application.close();
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("Browser Platform Electron substrate", () => {
  test("shares one Profile while isolating, governing, restoring, emulating, and destroying guests", async () => {
    expect(process.versions.electron).toBeTruthy();
    const server = createServer((request, response) => {
      const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(
        `<!doctype html><html><body><h1>${pathname}</h1>` +
          `<script>window.fixturePath=${JSON.stringify(pathname)}</script>` +
          "</body></html>",
      );
    });
    const port = await listen(server);
    const origin = `http://127.0.0.1:${port}`;
    const userData = mkdtempSync(path.join(tmpdir(), "nodex-browser-platform-integration-"));
    temporaryDirectories.push(userData);
    const bundledMain = path.join(userData, "main.cjs");
    let application: ElectronApplication | null = null;
    try {
      await build({
        bundle: true,
        define: { __dirname: JSON.stringify(path.dirname(fixtureMain)) },
        entryPoints: [fixtureMain],
        external: ["electron"],
        format: "cjs",
        outfile: bundledMain,
        platform: "node",
        target: "node24",
      });
      const childEnvironment = { ...process.env };
      delete childEnvironment.ELECTRON_RUN_AS_NODE;
      application = await launchTestElectron({
        args: [bundledMain],
        env: {
          ...childEnvironment,
          NODEX_BROWSER_INTEGRATION_USER_DATA: userData,
        },
      });
      const page = await application.firstWindow();
      // Window creation precedes navigation; fixture calls require the loaded host document.
      await page.waitForURL(
        pathToFileURL(path.join(path.dirname(fixtureMain), "index.html")).href,
        {
          waitUntil: "load",
        },
      );
      const firstGuestId = await page.evaluate(
        async ({ url }) =>
          await (
            window as unknown as {
              browserPlatformFixture: BrowserPlatformFixture;
            }
          ).browserPlatformFixture.createGuest("first", url),
        { url: `${origin}/first` },
      );
      const secondGuestId = await page.evaluate(
        async ({ url }) =>
          await (
            window as unknown as {
              browserPlatformFixture: BrowserPlatformFixture;
            }
          ).browserPlatformFixture.createGuest("second", url),
        { url: `${origin}/second` },
      );

      await expect(
        page.evaluate(
          async (url) =>
            await (
              window as unknown as {
                browserPlatformFixture: BrowserPlatformFixture;
              }
            ).browserPlatformFixture.createGuest("missing", url),
          pathToFileURL(path.join(userData, "missing-guest.html")).href,
        ),
      ).rejects.toThrow("Main-frame load failed: -6 ERR_FILE_NOT_FOUND");
      await page.evaluate(() => {
        (
          window as unknown as {
            browserPlatformFixture: BrowserPlatformFixture;
          }
        ).browserPlatformFixture.remove("missing");
      });

      await page.evaluate(async () => {
        const fixture = (
          window as unknown as {
            browserPlatformFixture: BrowserPlatformFixture;
          }
        ).browserPlatformFixture;
        await fixture.execute(
          "first",
          "document.cookie = 'shared_profile_cookie=ready; SameSite=Lax'; document.cookie",
        );
      });
      await expect(
        page.evaluate(async () => {
          const fixture = (
            window as unknown as {
              browserPlatformFixture: BrowserPlatformFixture;
            }
          ).browserPlatformFixture;
          return await fixture.execute("second", "document.cookie");
        }),
      ).resolves.toContain("shared_profile_cookie=ready");

      await expect(
        page.evaluate(async () => {
          const fixture = (
            window as unknown as {
              browserPlatformFixture: BrowserPlatformFixture;
            }
          ).browserPlatformFixture;
          return await fixture.execute(
            "first",
            `({
          process: typeof globalThis.process,
          require: typeof globalThis.require,
          electron: typeof globalThis.ipcRenderer,
        })`,
          );
        }),
      ).resolves.toEqual({
        process: "undefined",
        require: "undefined",
        electron: "undefined",
      });

      await expect(
        page.evaluate(async () => {
          const fixture = (
            window as unknown as {
              browserPlatformFixture: BrowserPlatformFixture;
            }
          ).browserPlatformFixture;
          return await fixture.execute("first", "Notification.requestPermission()");
        }),
      ).resolves.toBe("denied");

      const windowCountBeforePopup = await application.evaluate(
        ({ BrowserWindow }) => BrowserWindow.getAllWindows().length,
      );
      await page.evaluate(async () => {
        const fixture = (
          window as unknown as {
            browserPlatformFixture: BrowserPlatformFixture;
          }
        ).browserPlatformFixture;
        await fixture.execute("first", "window.open('/popup', '_blank') === null");
      });
      await expect(
        application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
      ).resolves.toBe(windowCountBeforePopup);
      // The page's request must reach the window-open handler; it is the only popup policy.
      await expect(
        application.evaluate(
          () =>
            (
              globalThis as unknown as {
                browserPlatformWindowOpenRequests: Array<{ url: string; disposition: string }>;
              }
            ).browserPlatformWindowOpenRequests,
        ),
      ).resolves.toEqual([{ url: `${origin}/popup`, disposition: "foreground-tab" }]);

      for (const accept of [false, true]) {
        const answered = await application.evaluate(
          async ({ webContents }, input) => {
            const guest = webContents.fromId(input.guestId);
            if (!guest) throw new Error("Missing Browser guest");
            const state = (
              globalThis as unknown as {
                browserPlatformPageDialogs: {
                  accept: boolean | null;
                  requests: Array<{
                    dialogType: string;
                    messageText: string;
                    frameUrl: string;
                    mainFrame: boolean;
                  }>;
                  nativeBoxCalls: number;
                };
              }
            ).browserPlatformPageDialogs;
            state.accept = input.accept;
            const result = await guest.executeJavaScript('confirm("Page confirmation")');
            return { result, request: state.requests.at(-1), nativeBoxCalls: state.nativeBoxCalls };
          },
          { guestId: firstGuestId, accept },
        );
        expect(answered).toEqual({
          result: accept,
          request: {
            dialogType: "confirm",
            messageText: "Page confirmation",
            frameUrl: `${origin}/first`,
            mainFrame: true,
          },
          nativeBoxCalls: 0,
        });
      }

      const agentDialog = await application.evaluate(async ({ webContents }, guestId) => {
        const guest = webContents.fromId(guestId);
        if (!guest) throw new Error("Missing Browser guest");
        const state = (
          globalThis as unknown as {
            browserPlatformPageDialogs: {
              accept: boolean | null;
              pending: unknown;
              nativeBoxCalls: number;
            };
          }
        ).browserPlatformPageDialogs;
        state.accept = null;
        guest.debugger.attach("1.3");
        await guest.debugger.sendCommand("Page.enable");
        const nextMessage = (method: string) =>
          new Promise<void>((resolve) => {
            const listener = (_event: unknown, observed: string) => {
              if (observed !== method) return;
              guest.debugger.removeListener("message", listener);
              resolve();
            };
            guest.debugger.on("message", listener);
          });
        const opening = nextMessage("Page.javascriptDialogOpening");
        const closed = nextMessage("Page.javascriptDialogClosed");
        const opened = new Promise<void>((resolve) =>
          guest.once("-run-dialog" as never, () => resolve()),
        );
        try {
          const result = guest.executeJavaScript('confirm("Agent confirmation")');
          await Promise.all([opening, opened]);
          const pendingBeforeAnswer = typeof state.pending === "function";
          await guest.debugger.sendCommand("Page.handleJavaScriptDialog", { accept: true });
          await closed;
          return {
            result: await result,
            pendingBeforeAnswer,
            pendingAfterAnswer: state.pending !== null,
            nativeBoxCalls: state.nativeBoxCalls,
          };
        } finally {
          guest.debugger.detach();
        }
      }, firstGuestId);
      expect(agentDialog).toEqual({
        result: true,
        pendingBeforeAnswer: true,
        pendingAfterAnswer: false,
        nativeBoxCalls: 0,
      });

      const emulatedViewport = await application.evaluate(
        async ({ webContents }, input) => {
          const guest = webContents.fromId(input.guestId);
          if (!guest) throw new Error("Missing Browser guest");
          if (!guest.debugger.isAttached()) guest.debugger.attach("1.3");
          await guest.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
            width: 412,
            height: 915,
            deviceScaleFactor: 1,
            mobile: false,
          });
          const viewport = await guest.executeJavaScript(
            "({ width: window.innerWidth, height: window.innerHeight })",
            false,
          );
          await guest.debugger.sendCommand("Emulation.clearDeviceMetricsOverride");
          guest.debugger.detach();
          return viewport;
        },
        { guestId: firstGuestId },
      );
      expect(emulatedViewport).toEqual({ width: 412, height: 915 });

      const inSecondGuest = (expression: string) =>
        page.evaluate(
          (code) =>
            (
              window as unknown as { browserPlatformFixture: BrowserPlatformFixture }
            ).browserPlatformFixture.execute("second", code),
          expression,
        );
      const devicesInUse = () =>
        application?.evaluate(
          () =>
            (globalThis as unknown as { browserPlatformPageDevices: { inUse: string[] } })
              .browserPlatformPageDevices.inUse,
        );
      // Nothing in Electron tells when a page lets go of a device, so the page itself is asked.
      await expect(
        inSecondGuest(`navigator.mediaDevices.getUserMedia({ audio: true, video: true })
          .then((stream) => {
            window.kept = stream.clone();
            stream.getTracks().forEach((track) => track.stop());
            return window.kept.getTracks().length;
          })`),
      ).resolves.toBe(2);
      await expect.poll(devicesInUse).toEqual(["camera", "microphone"]);
      await inSecondGuest("window.kept.getVideoTracks()[0].stop()");
      await expect.poll(devicesInUse).toEqual(["microphone"]);
      await inSecondGuest("window.kept.getAudioTracks()[0].stop()");
      await expect.poll(devicesInUse).toEqual([]);

      await page.evaluate(
        async ({ url }) => {
          const fixture = (
            window as unknown as {
              browserPlatformFixture: BrowserPlatformFixture;
            }
          ).browserPlatformFixture;
          await fixture.load("first", url);
        },
        { url: `${origin}/third` },
      );
      const historyRoundTrip = await application.evaluate(
        async ({ WebContentsView, webContents }, input) => {
          const guest = webContents.fromId(input.guestId);
          if (!guest) throw new Error("Missing Browser guest");
          const entries = guest.navigationHistory.getAllEntries();
          const index = guest.navigationHistory.getActiveIndex();
          const restoredView = new WebContentsView({
            webPreferences: {
              partition: "persist:nodex-browser-integration",
            },
          });
          try {
            await restoredView.webContents.navigationHistory.restore({
              entries,
              index,
            });
            return {
              activeIndex: restoredView.webContents.navigationHistory.getActiveIndex(),
              entryCount: restoredView.webContents.navigationHistory.getAllEntries().length,
              url: restoredView.webContents.getURL(),
            };
          } finally {
            restoredView.webContents.close();
          }
        },
        { guestId: firstGuestId },
      );
      expect(historyRoundTrip.entryCount).toBeGreaterThanOrEqual(2);
      expect(historyRoundTrip.activeIndex).toBe(historyRoundTrip.entryCount - 1);
      expect(historyRoundTrip.url).toBe(`${origin}/third`);

      await page.evaluate(() => {
        (
          window as unknown as {
            browserPlatformFixture: BrowserPlatformFixture;
          }
        ).browserPlatformFixture.remove("first");
      });
      await expect
        .poll(
          async () =>
            await application?.evaluate((_, guestId) => {
              const state = (
                globalThis as unknown as {
                  browserPlatformPageDialogs: {
                    disposalByGuestId: Map<number, { released: boolean; error?: string }>;
                  };
                }
              ).browserPlatformPageDialogs;
              return state.disposalByGuestId.get(guestId);
            }, firstGuestId),
        )
        .toEqual({ released: true });
      await expect(
        application.evaluate(({ webContents }, guestId) => {
          const guest = webContents.fromId(guestId);
          return guest?.session.getStoragePath() ?? null;
        }, secondGuestId),
      ).resolves.toContain(path.join("Partitions", "nodex-browser-integration"));
    } finally {
      if (application) await stopApplication(application);
      await closeServer(server);
    }
  }, 60_000);
});
