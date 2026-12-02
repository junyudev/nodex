import path from "node:path";
import { readFileSync } from "node:fs";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { app, BrowserWindow, session, type Session } from "electron";
import { createCommandKeymapState } from "../../../src/shared/command-keybindings";
import { APP_RENDERER_URL, APP_PROTOCOL_SCHEME } from "../../../src/shared/app-protocol";
import { registerNodexPrivilegedSchemes } from "../../../src/main/privileged-schemes";
import {
  McpAppSandboxRuntime,
  live as mcpAppSandboxRuntimeLive,
} from "../../../src/main/host-runtime/McpAppSandboxRuntime";
import {
  MCP_APP_REQUIRED_GUEST_PORT_NAMES,
  appendMcpAppSandboxInitId,
  buildMcpAppSandboxPartition,
  buildMcpAppSandboxSourceUrl,
} from "../../../src/shared/mcp-app/mcp-app-sandbox-contract";

const homeArgument = process.argv.indexOf("--home");
const home = homeArgument >= 0 ? process.argv[homeArgument + 1] : null;
if (!home || !path.isAbsolute(home)) throw new Error("Sandbox fixture requires an absolute home");
app.setPath("userData", path.join(home, "user-data"));

registerNodexPrivilegedSchemes();
const offlineFixture = process.argv.includes("--local-shell");
let skybridgeFetches = 0;

const SKYBRIDGE_HTML = `<!doctype html>
<html>
  <body>
    <button id="increment">Increment</button><output id="counter">0</output>
    <script>
      const nonce = crypto.randomUUID();
      let counter = 0;
      document.getElementById("increment").addEventListener("click", () => {
        document.getElementById("counter").textContent = String(++counter);
      });
      const names = ${JSON.stringify(MCP_APP_REQUIRED_GUEST_PORT_NAMES)};
      const retainedPorts = [];
      const ports = {};
      const transfer = names.map((name) => {
        const channel = new MessageChannel();
        retainedPorts.push(channel.port1);
        channel.port1.onmessage = event => {
          if (event.data?.type !== "fixture-ping") return;
          channel.port1.postMessage({ type: "fixture-pong", requestId: event.data.requestId, nonce, counter });
        };
        channel.port1.start();
        ports[name] = channel.port2;
        return channel.port2;
      });
      const reply = new MessageChannel();
      retainedPorts.push(reply.port1);
      reply.port1.onmessage = event => {
        if (event.data?.type !== "fixture-ping") return;
        reply.port1.postMessage({ type: "fixture-pong", requestId: event.data.requestId, nonce, counter });
      };
      reply.port1.start();
      transfer.push(reply.port2);
      window.__fixturePorts = retainedPorts;
      window.postMessage({
        type: "init",
        ports,
        replyPort: reply.port2,
      }, location.origin, transfer);
    </script>
  </body>
</html>`;

const FIXTURE_PARTITION = buildMcpAppSandboxPartition("source-0123456789abcdef");

const OWNER_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src nodex-mcp-sandbox: nodex-mcp-local:; child-src nodex-mcp-sandbox: nodex-mcp-local:">
    <style>webview{display:flex;width:600px;height:240px}#fixture-parking{display:none}</style>
    <title>MCP Sandbox Fixture</title>
  </head>
  <body>
    <main id="status">starting</main>
    <div id="fixture-inline"></div><div id="fixture-panel"></div><div id="fixture-parking"></div>
    <script>${readFileSync(path.join(__dirname, "owner-script.js"), "utf8")}</script>
    <script>
      window.fixtureState = {
        didAttachAccepted: null,
        didAttachSessionMatched: null,
        didAttachUrl: null,
        error: null,
        guestId: null,
        handshake: false,
        portCount: 0,
        webviewCount: 0,
      };
      let reportAttachment;
      window.fixtureAttached = new Promise(resolve => { reportAttachment = resolve; });
      window.reportFixtureAttachment = (facts) => {
        Object.assign(window.fixtureState, facts);
        reportAttachment();
      };
      const sandbox = ${JSON.stringify({
        partition: FIXTURE_PARTITION,
        sourceUrl: appendMcpAppSandboxInitId(buildMcpAppSandboxSourceUrl({
          locale: "en-US",
          subdomain: "mcp-calendar-fixture",
        }), "fixture-init"),
      })};
      function attach(sandbox, repeated) {
        const webview = document.createElement("webview");
        webview.setAttribute("partition", sandbox.partition);
        webview.setAttribute("src", sandbox.sourceUrl);
        webview.addEventListener("dom-ready", () => {
          if (!repeated) window.fixtureState.guestId = webview.getWebContentsId();
        });
        webview.addEventListener("did-fail-load", () => {
          if (!repeated) window.fixtureState.error = "did-fail-load";
        });
        webview.addEventListener("console-message", (event) => {
          window.fixtureState.error = "guest-console:" + event.message;
        });
        webview.addEventListener("preload-error", () => {
          window.fixtureState.error = "preload-error";
        });
        if (repeated) document.body.append(webview);
        else {
          const frame = document.createElement("div");
          frame.id = "fixture-frame";
          frame.append(webview);
          document.getElementById("fixture-inline").append(frame);
        }
        window.fixtureState.webviewCount = document.querySelectorAll("webview").length;
      }
      window.attachAgain = () => attach(sandbox, true);
      try {
        if (!${offlineFixture}) attach(sandbox, false);
      } catch (error) {
        window.fixtureState.error = String(error?.stack || error);
      }
    </script>
  </body>
</html>`;

const program = Effect.scoped(
  Effect.gen(function* () {
  yield* Effect.promise(() => app.whenReady());
  session.defaultSession.protocol.handle(APP_PROTOCOL_SCHEME, (request) =>
    request.url === APP_RENDERER_URL
      ? new Response(OWNER_HTML, { headers: { "Content-Type": "text/html; charset=utf-8" } })
      : new Response(null, { status: 404 }),
  );
  const ownerWindow = new BrowserWindow({
    width: 720,
    height: 520,
    show: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, "owner-preload.js"),
      sandbox: true,
      webviewTag: true,
    },
  });
  const sandboxContext = yield* Layer.build(
    mcpAppSandboxRuntimeLive({
      allowLocalDevelopment: false,
      fetch: async () => {
        skybridgeFetches += 1;
        if (offlineFixture) throw new Error("Fixture network unavailable");
        return new Response(SKYBRIDGE_HTML, {
          headers: {
            "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'",
            "Content-Type": "text/html; charset=utf-8",
          },
        });
      },
      guestPreloadPath: path.join(__dirname, "mcp-app-sandbox-guest.js"),
      logger: {
        error: (message: string) => {
          void ownerWindow.webContents.executeJavaScript(
            `window.fixtureState.error = ${JSON.stringify(message)}`,
            false,
          );
        },
        warn: (message: string) => {
          void ownerWindow.webContents.executeJavaScript(
            `window.fixtureState.error = ${JSON.stringify(message)}`,
            false,
          );
        },
      } as never,
      platform: process.platform,
    }),
  );
  const sandbox = Context.get(sandboxContext, McpAppSandboxRuntime);
  sandbox.configureGuestShortcuts(createCommandKeymapState({}));
  const host = sandbox.createHost(ownerWindow.webContents);
  Object.assign(globalThis, {
    fixtureSkybridgeFetches: () => skybridgeFetches,
    clearFixtureAppData: () => Effect.runPromise(sandbox.clearAppData),
    clearModFixtureStorage: (modId: string) => Effect.runPromise(sandbox.clearModViewStorage(modId)),
  });

  let expectedSession: Session | undefined;
  ownerWindow.webContents.on("will-attach-webview", (event, preferences, params) => {
    try {
      if (!host.handlesPartition(params.partition)) {
        event.preventDefault();
        return;
      }
      host.handleWillAttach(event, preferences, params);
      expectedSession = preferences.session;
    } catch (error) {
      event.preventDefault();
      void ownerWindow.webContents.executeJavaScript(
        `window.fixtureState.error = ${JSON.stringify("will-attach:")} + ${JSON.stringify(String(error))}`,
        false,
      );
    }
  });
  ownerWindow.webContents.on("did-attach-webview", (_event, guest) => {
    const didAttachUrl = guest.getURL();
    const didAttachSessionMatched = guest.session === expectedSession;
    const didAttachAccepted = host.handleDidAttach(guest);
    void ownerWindow.webContents.executeJavaScript(
      `window.reportFixtureAttachment(${JSON.stringify({
        didAttachAccepted,
        didAttachSessionMatched,
        didAttachUrl,
        guestId: didAttachAccepted ? guest.id : null,
      })})`,
      false,
    );
    if (!didAttachAccepted) {
      guest.close();
      return;
    }
  });
  yield* Effect.promise(() => ownerWindow.loadURL(APP_RENDERER_URL));
  yield* Effect.callback<void>((resume) => {
    const onBeforeQuit = () => resume(Effect.void);
    app.once("before-quit", onBeforeQuit);
    return Effect.sync(() => app.removeListener("before-quit", onBeforeQuit));
  });
  }),
);

NodeRuntime.runMain(program, { disableErrorReporting: true });
