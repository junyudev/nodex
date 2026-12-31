import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import type { ElectronApplication, Page } from "playwright";
import { expect } from "vite-plus/test";
import { launchTestElectron, type ElectronTestWindowPresentation } from "./launch-electron";

interface Options<Name extends string> {
  /** The app's directory in `tests/fixtures`. Its window loads the document called `window`. */
  readonly fixture: string;
  /** What each document holds, given the two sites that serve all of them by name. */
  readonly documents: (sites: {
    readonly own: string;
    readonly other: string;
  }) => Readonly<Record<Name, string>>;
  readonly windows?: ElectronTestWindowPresentation;
}

export interface EmbeddedPages<Name extends string> {
  readonly application: ElectronApplication;
  readonly window: Page;
  /** The documents that were loaded, oldest first. */
  readonly loaded: readonly string[];
  /** Runs a script in a document, whether the window, a page in it or a frame shows it. */
  readonly evaluate: <T>(name: Name, script: string) => Promise<T>;
  /** Moves the pointer to where a document shows, for the next press to reach it. */
  readonly pointAt: (name: Name, x: number, y: number) => Promise<void>;
}

/**
 * Playwright has every document believe that it has the keyboard. A window would still hear who asks
 * for it while a page has it, and a page never tells Chromium where in it someone has pressed. There
 * is no public way to have neither, only for browsers that Playwright did not start itself.
 */
function pretendNoFocus(application: ElectronApplication): void {
  const context = Reflect.get(application, "_connection").toImpl(application.context());
  context._browser.options.noDefaults = true;
}

/** Runs a small Electron app that embeds pages in its window, and has it quit in the end. */
export async function withEmbeddedPages<Name extends string>(
  { fixture, documents, windows }: Options<Name>,
  run: (app: EmbeddedPages<Name>) => Promise<void>,
): Promise<void> {
  const directory = mkdtempSync(path.join(tmpdir(), `nodex-${fixture}-`));
  const loaded: string[] = [];
  const served = new Map<string, string>();
  const server = createServer((request, response) => {
    const name = request.url?.slice(1) ?? "";
    if (served.has(name)) loaded.push(name);
    response.setHeader("content-type", "text/html");
    response.end(`<!doctype html>
      <script>
        var pointed = false;
        addEventListener("mousemove", () => (pointed = true), true);
      </script>
      ${served.get(name) ?? ""}`);
  });
  let application: ElectronApplication | undefined;
  const printed: string[] = [];
  try {
    // On all addresses, macOS may pick a port that another server already has here, and gets asked.
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const own = `http://127.0.0.1:${port}`;
    const written = documents({ own, other: `http://localhost:${port}` });
    for (const name of Object.keys(written) as Name[]) served.set(name, written[name]);
    await build({
      bundle: true,
      entryPoints: [path.resolve("tests/fixtures", fixture, "*.ts")],
      external: ["electron"],
      format: "cjs",
      outdir: directory,
      platform: "node",
      target: "node24",
    });
    const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
    application = await launchTestElectron({
      args: [
        path.join(directory, "electron-main.js"),
        "--home",
        directory,
        "--url",
        `${own}/window`,
      ],
      env: env as Record<string, string>,
      windows,
    });
    const running = application;
    pretendNoFocus(running);
    for (const output of [running.process().stdout, running.process().stderr])
      output?.on("data", (data) => printed.push(String(data)));
    // Electron cannot be asked for the frames of a window that it is still creating.
    const window = await running.firstWindow();
    const session = await running.context().newCDPSession(window);
    await session.send("Emulation.setFocusEmulationEnabled", { enabled: false });
    const evaluate = <T>(name: string, script: string): Promise<T> =>
      running.evaluate(
        ({ webContents }, asked) =>
          webContents
            .getAllWebContents()
            .flatMap((contents) => contents.mainFrame.framesInSubtree)
            // A page may add to its address later on.
            .find((frame) => frame.url.split("/")[3] === asked.name)
            ?.executeJavaScript(asked.script) as Promise<T>,
        { name, script },
      );
    for (const name of served.keys())
      await expect
        .poll(() => evaluate(name, "document.readyState"), { message: `${name} has loaded` })
        .toBe("complete");
    await run({
      application,
      window,
      loaded,
      evaluate,
      // Until Chromium has drawn a page that has just loaded, what is pressed there is the window's.
      pointAt: async (name, x, y) => {
        let nudge = 0;
        const arrive = async () => {
          await window.mouse.move(x, y + (nudge = 1 - nudge));
          return evaluate(name, "pointed");
        };
        await expect.poll(arrive).toBe(true);
      },
    });
  } catch (error) {
    // An app that ends by itself says why there.
    if (error instanceof Error && printed.length > 0)
      error.message += `\n\nThe app printed:\n${printed.join("")}`;
    throw error;
  } finally {
    await application?.close();
    server.close();
    rmSync(directory, { recursive: true, force: true });
  }
}
