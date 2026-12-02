import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { build } from "esbuild";
import type { ElectronApplication } from "playwright";
import {
  buildMcpAppModPartition,
  MCP_APP_LOCAL_SANDBOX_SCHEME,
  MCP_APP_REQUIRED_GUEST_PORT_NAMES,
} from "../../shared/mcp-app/mcp-app-sandbox-contract";
import { APP_RENDERER_URL } from "../../shared/app-protocol";
import { launchTestElectron } from "../../../scripts/testing/launch-electron";

const temporaryDirectories: string[] = [];

interface SandboxFixtureState {
  didAttachAccepted: boolean | null;
  didAttachSessionMatched: boolean | null;
  didAttachUrl: string | null;
  error: string | null;
  guestId: number | null;
  handshake: boolean;
  portCount: number;
  webviewCount: number;
}

async function stopApplication(application: ElectronApplication): Promise<void> {
  await application.close();
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

async function buildSandboxFixture() {
  const outputDirectory = mkdtempSync(path.join(tmpdir(), "nodex-mcp-sandbox-integration-"));
  temporaryDirectories.push(outputDirectory);
  await build({
    bundle: true,
    entryPoints: {
      main: path.resolve("tests/fixtures/mcp-app-sandbox/electron-main.ts"),
      "mcp-app-sandbox-guest": path.resolve("src/preload/mcp-app-sandbox-guest.ts"),
      "owner-preload": path.resolve("tests/fixtures/mcp-app-sandbox/owner-preload.ts"),
    },
    external: ["electron"],
    format: "cjs",
    outdir: outputDirectory,
    platform: "node",
    target: "node24",
  });
  await build({
    bundle: true,
    entryPoints: [path.resolve("tests/fixtures/mcp-app-sandbox/owner-script.ts")],
    format: "iife",
    outfile: path.join(outputDirectory, "owner-script.js"),
    platform: "browser",
    target: "es2022",
  });
  const home = path.join(outputDirectory, "home");
  mkdirSync(home);

  const childEnvironment: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined) childEnvironment[name] = value;
  }
  delete childEnvironment.ELECTRON_RUN_AS_NODE;
  childEnvironment.CODEX_HOME = path.join(home, "agent");
  return { outputDirectory, home, childEnvironment };
}

describe("MCP App sandbox host Electron boundary", () => {
  test("binds a validated session/init pair and forwards the Skybridge port bridge", async () => {
    const { outputDirectory, home, childEnvironment } = await buildSandboxFixture();
    let application: ElectronApplication | null = null;
    try {
      application = await launchTestElectron({
        args: [path.join(outputDirectory, "main.js"), "--home", home],
        env: childEnvironment,
      });
      const page = await application.firstWindow();
      await page.waitForURL(APP_RENDERER_URL);
      expect(await application.evaluate(({ app }) => app.getPath("userData"))).toBe(
        path.join(home, "user-data"),
      );
      // Native webview creation is a lifecycle boundary, not a one-second render assertion.
      const state = await page.evaluate(async () => {
        const fixture = window as unknown as {
          fixtureAttached: Promise<void>;
          fixtureState: SandboxFixtureState;
        };
        await fixture.fixtureAttached;
        return fixture.fixtureState;
      });
      expect(state).toMatchObject({
        didAttachAccepted: true,
        didAttachSessionMatched: true,
        guestId: expect.any(Number),
        webviewCount: 1,
      });
      expect(state.guestId).not.toBe(null);

      const ready = await page.evaluate(async () => {
        const fixture = window as unknown as {
          whenFixturePortsReady(): Promise<void>;
          fixtureState: SandboxFixtureState;
        };
        await fixture.whenFixturePortsReady();
        return fixture.fixtureState;
      });
      expect(ready).toMatchObject({
        error: null,
        handshake: true,
        portCount: MCP_APP_REQUIRED_GUEST_PORT_NAMES.length + 1,
      });

      const guestFacts = await application.evaluate(
        async ({ BrowserWindow, webContents }, guestId) => {
          const guest = webContents.fromId(guestId ?? -1);
          if (!guest) throw new Error("Missing MCP sandbox guest");
          const preferences = (
            guest as unknown as { getLastWebPreferences(): Record<string, unknown> }
          ).getLastWebPreferences();
          const globals = await guest.executeJavaScript(
            `({
            process: typeof globalThis.process,
            require: typeof globalThis.require,
            electron: typeof globalThis.ipcRenderer,
          })`,
            false,
          );
          const permission = await guest.executeJavaScript(
            "Notification.requestPermission()",
            false,
          );
          const windowCount = BrowserWindow.getAllWindows().length;
          await guest.executeJavaScript("window.open('https://example.com')", false);
          const urlBeforeNavigation = guest.getURL();
          await guest.executeJavaScript("location.href = 'https://example.com'", false);
          await new Promise((resolve) => setTimeout(resolve, 100));
          return {
            globals,
            permission,
            sandbox: preferences.sandbox,
            contextIsolation: preferences.contextIsolation,
            nodeIntegration: preferences.nodeIntegration,
            nodeIntegrationInWorker: preferences.nodeIntegrationInWorker,
            storagePath: guest.session.getStoragePath(),
            url: guest.getURL(),
            urlBeforeNavigation,
            windowCount,
            windowCountAfterPopup: BrowserWindow.getAllWindows().length,
          };
        },
        state.guestId,
      );

      expect(guestFacts).toMatchObject({
        globals: {
          electron: "undefined",
          process: "undefined",
          require: "undefined",
        },
        permission: "denied",
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        storagePath: null,
      });
      expect(guestFacts.urlBeforeNavigation).toMatch(/^nodex-mcp-sandbox:/u);
      expect(guestFacts.windowCountAfterPopup).toBe(guestFacts.windowCount);
      expect(guestFacts.url).toBe(guestFacts.urlBeforeNavigation);

      const pingPorts = () =>
        page.evaluate(() =>
          (
            window as unknown as {
              pingFixturePorts(): Promise<{ nonce: string; counter: number }[]>;
            }
          ).pingFixturePorts(),
        );
      const baseline = await pingPorts();
      expect(baseline).toHaveLength(MCP_APP_REQUIRED_GUEST_PORT_NAMES.length + 1);
      const nonce = baseline[0]!.nonce;
      expect(new Set(baseline.map((reply) => reply.nonce))).toEqual(new Set([nonce]));
      for (const target of ["fixture-panel", "fixture-parking", "fixture-inline"]) {
        await page.evaluate(
          (target) =>
            (window as unknown as { moveFixtureFrame(target: string): void }).moveFixtureFrame(
              target,
            ),
          target,
        );
        const replies = await pingPorts();
        expect(replies).toHaveLength(baseline.length);
        expect(replies.every((reply) => reply.nonce === nonce && reply.counter === 0)).toBe(true);
        expect(
          await application.evaluate(
            ({ webContents }, id) => Boolean(webContents.fromId(id ?? -1)),
            state.guestId,
          ),
        ).toBe(true);
      }
      await application.evaluate(async ({ webContents }, id) => {
        const guest = webContents.fromId(id ?? -1);
        if (!guest) throw new Error("Native fixture guest disappeared during surface moves");
        const point = (await guest.executeJavaScript(
          "(()=>{const r=document.getElementById('increment').getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()",
        )) as { x: number; y: number };
        guest.sendInputEvent({ type: "mouseDown", ...point, button: "left", clickCount: 1 });
        guest.sendInputEvent({ type: "mouseUp", ...point, button: "left", clickCount: 1 });
      }, state.guestId);
      await expect
        .poll(async () =>
          (await pingPorts()).every((reply) => reply.nonce === nonce && reply.counter === 1),
        )
        .toBe(true);

      await application.evaluate(
        ({ webContents }, id) =>
          webContents.fromId(id!)!.executeJavaScript("localStorage.setItem('fixture', 'shared')"),
        state.guestId,
      );
      await page.evaluate(() => (window as unknown as { attachAgain(): void }).attachAgain());
      const readSiblingStorage = () =>
        application!.evaluate(async ({ webContents }, firstId) => {
          const sibling = webContents
            .getAllWebContents()
            .find(
              (contents) =>
                contents.id !== firstId &&
                contents.getType() === "webview" &&
                contents.getURL().startsWith("nodex-mcp-sandbox:"),
            );
          if (!sibling) return null;
          return sibling.executeJavaScript("localStorage.getItem('fixture')");
        }, state.guestId);
      await expect.poll(readSiblingStorage).toBe("shared");
      await page.evaluate(() =>
        (window as unknown as { removeFixtureFrame(): void }).removeFixtureFrame(),
      );
      await expect
        .poll(() =>
          application!.evaluate(
            ({ webContents }, id) => !webContents.fromId(id ?? -1),
            state.guestId,
          ),
        )
        .toBe(true);
      expect(await readSiblingStorage()).toBe("shared");
    } finally {
      if (application) await stopApplication(application);
    }
  }, 60_000);

  test("serves an offline local view with CSP, MCP RPC and persistent per-Mod storage", async () => {
    const { outputDirectory, home, childEnvironment } = await buildSandboxFixture();
    const launch = () =>
      launchTestElectron({
        args: [path.join(outputDirectory, "main.js"), "--home", home, "--local-shell"],
        env: childEnvironment,
      });
    const guestHtml = (write: string | null) => `<!doctype html>
      <meta charset="utf-8">
      <output id="facts"></output>
      <input id="editor">
      <button id="local-search">Local search</button>
      <script type="module">
        const facts = {};
        facts.runtime = [typeof process, typeof require, typeof ipcRenderer];
        document.getElementById("local-search").addEventListener("keydown", (event) => {
          if ((event.metaKey || event.ctrlKey) && ["k", "p"].includes(event.key)) event.preventDefault();
        });
        const render = () => document.getElementById("facts").textContent = JSON.stringify(facts);
        const send = (message) => parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
        const pending = new Map();
        const call = (id, method, params) => new Promise((resolve) => {
          pending.set(id, resolve);
          send({ id, method, params });
        });
        addEventListener("message", (event) => {
          if (event.source !== parent) return;
          const { id, method, params } = event.data;
          if (method === "ui/notifications/host-context-changed") {
            facts.locale = params.locale;
            render();
          }
          if (method === "ui/notifications/tool-input") {
            facts.input = params.arguments;
            render();
          }
          if (method === "ui/resource-teardown") {
            localStorage.setItem("teardown", "acknowledged");
            send({ id, result: {} });
          }
          if (pending.has(id)) {
            pending.get(id)(event.data);
            pending.delete(id);
          }
        });
        addEventListener("securitypolicyviolation", (event) => {
          facts.csp = [event.effectiveDirective, event.originalPolicy.includes("connect-src 'none'")];
          render();
        });
        void fetch("https://network.invalid/").catch(() => {});
        facts.stored = localStorage.getItem("fixture");
        facts.teardown = localStorage.getItem("teardown");
        const write = ${JSON.stringify(write)};
        if (write !== null) localStorage.setItem("fixture", write);
        const init = await call("init", "ui/initialize", { protocolVersion: "2026-01-26" });
        facts.locale = init.result.hostContext.locale;
        send({ method: "ui/notifications/initialized" });
        facts.tool = await call(13, "tools/call", { name: "fixture", arguments: { value: 42 } });
        facts.failure = await call("failed", "tools/call", { name: "fixture/error" });
        render();
      </script>`;
    type LocalFixtureWindow = {
      openLocalView(modId: string, html: string): Promise<number>;
      notifyLocalViewLocale(locale: string): Promise<void>;
      closeLocalView(): Promise<void>;
      fixtureWorkbenchCommands(): string[];
    };
    const open = async (app: ElectronApplication, modId: string, write: string | null) => {
      const page = await app.firstWindow();
      await page.waitForURL(APP_RENDERER_URL);
      await app.evaluate(
        ({ session }, partition) =>
          session.fromPartition(partition).enableNetworkEmulation({ offline: true }),
        buildMcpAppModPartition(modId),
      );
      const guestReady = app
        .context()
        .waitForEvent("page", (candidate) =>
          candidate.url().startsWith(`${MCP_APP_LOCAL_SANDBOX_SCHEME}://`),
        );
      const guestId = await page.evaluate(
        ({ modId, html }) => (window as unknown as LocalFixtureWindow).openLocalView(modId, html),
        { modId, html: guestHtml(write) },
      );
      const facts = () =>
        app.evaluate(async ({ webContents }, id) => {
          const frame = webContents.fromId(id)?.mainFrame.frames[0];
          const value = await frame?.executeJavaScript(
            'document.querySelector("#facts")?.textContent',
          );
          return typeof value === "string" && value ? JSON.parse(value) : null;
        }, guestId);
      return { page, facts, guest: await guestReady };
    };

    let application = await launch();
    try {
      const first = await open(application, "mod-a", "saved in A");
      await expect.poll(first.facts).toMatchObject({
        csp: ["connect-src", true],
        runtime: ["undefined", "undefined", "undefined"],
        stored: null,
        teardown: null,
        locale: "en-US",
        input: { ready: true },
        tool: {
          id: 13,
          result: { method: "tools/call", params: { name: "fixture", arguments: { value: 42 } } },
        },
        failure: { id: "failed", error: { code: -32001, message: "Fixture error" } },
      });
      const view = first.guest.frameLocator('iframe[title="MCP App"]');
      const editor = view.locator("#editor");
      await editor.click();
      await first.guest.keyboard.type("gp/");
      expect(await editor.inputValue()).toBe("gp/");
      const localSearch = view.getByRole("button", { name: "Local search" });
      await localSearch.click();
      await first.guest.keyboard.press("ControlOrMeta+k");
      await first.guest.keyboard.press("ControlOrMeta+p");
      await localSearch.dispatchEvent("keydown", { key: "/", code: "Slash" });
      await first.guest.keyboard.press("g");
      await first.guest.keyboard.press("p");
      await first.guest.keyboard.press("/");
      await expect
        .poll(() =>
          first.page.evaluate(() =>
            (window as unknown as LocalFixtureWindow).fixtureWorkbenchCommands(),
          ),
        )
        .toEqual(["openCommandMenu", "goToPages", "searchAll"]);

      await first.page.evaluate(() =>
        (window as unknown as LocalFixtureWindow).notifyLocalViewLocale("zh-CN"),
      );
      await expect.poll(first.facts).toMatchObject({ locale: "zh-CN" });
      await first.page.evaluate(() => (window as unknown as LocalFixtureWindow).closeLocalView());

      const other = await open(application, "mod-b", "saved in B");
      await expect.poll(other.facts).toMatchObject({ stored: null, teardown: null });
      await other.page.evaluate(() => (window as unknown as LocalFixtureWindow).closeLocalView());
      expect(
        await application.evaluate(() =>
          (
            globalThis as unknown as { fixtureSkybridgeFetches(): number }
          ).fixtureSkybridgeFetches(),
        ),
      ).toBe(0);
    } finally {
      await stopApplication(application);
    }

    application = await launch();
    try {
      const reopened = await open(application, "mod-a", null);
      await expect
        .poll(reopened.facts)
        .toMatchObject({ stored: "saved in A", teardown: "acknowledged" });
      await reopened.page.evaluate(() =>
        (window as unknown as LocalFixtureWindow).closeLocalView(),
      );
      await application.evaluate(() =>
        (
          globalThis as unknown as { clearModFixtureStorage(id: string): Promise<void> }
        ).clearModFixtureStorage("mod-a"),
      );
      const cleared = await open(application, "mod-a", null);
      await expect.poll(cleared.facts).toMatchObject({ stored: null, teardown: null });
      await cleared.page.evaluate(() => (window as unknown as LocalFixtureWindow).closeLocalView());
      const other = await open(application, "mod-b", null);
      await expect
        .poll(other.facts)
        .toMatchObject({ stored: "saved in B", teardown: "acknowledged" });
    } finally {
      await stopApplication(application);
    }

    application = await launch();
    try {
      await (await application.firstWindow()).waitForURL(APP_RENDERER_URL);
      await application.evaluate(() =>
        (globalThis as unknown as { clearFixtureAppData(): Promise<void> }).clearFixtureAppData(),
      );
      const other = await open(application, "mod-b", null);
      await expect.poll(other.facts).toMatchObject({ stored: null, teardown: null });
    } finally {
      await stopApplication(application);
    }
  }, 60_000);
});
