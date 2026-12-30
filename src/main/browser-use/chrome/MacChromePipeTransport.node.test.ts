import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import net, { type Server } from "node:net";
import type { Duplex } from "node:stream";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  BrowserUseNativePipeFrameDecoder,
  encodeBrowserUseNativePipeFrame,
} from "../native-pipe-framing";
import { ChromeExtensionPipeRegistry } from "./ChromeExtensionPipeRegistry";
import { TEST_CHROME_AUTHORITY } from "./chrome-test-fixture";
import {
  createMacChromePipeTransport,
  isSafeChromeExtensionSocketDirectoryMetadata,
} from "./MacChromePipeTransport";

const roots: string[] = [];
const servers: Server[] = [];
const expectedPeerIdentity = { signingIdentifier: "extension-host", teamId: "TEAM" };
const bridgeScriptPath = path.resolve(process.cwd(), "resources/browser-peer-bridge.cjs");
const running = { isRunning: () => true };

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { force: true, recursive: true })));
});

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join("/tmp", "nodex-mac-pipe-transport-"));
  roots.push(root);
  await fs.chmod(root, 0o700);
  return root;
}

async function makeAddon(
  host: { readonly teamId: string; readonly signingIdentifier: string } | null,
  recordParentPath?: string,
): Promise<string> {
  const root = await fs.mkdtemp(path.join("/tmp", "nodex-mac-addon-"));
  roots.push(root);
  const addonPath = path.join(root, "addon.cjs");
  const record = recordParentPath
    ? `try {
      fs.writeFileSync(${JSON.stringify(recordParentPath)}, String(process.ppid));
    } catch {}`
    : "";
  await fs.writeFile(
    addonPath,
    `const fs = require("node:fs");
module.exports = {
  readPeerIdentity: () => {
    ${record}
    return ${JSON.stringify(host)};
  },
  readBrowserIdentity: () => ({ bundleId: "company.thebrowser.dia", teamId: "BROWSERTEAM", iconPath: "/Icon.icns" }),
};
`,
  );
  return addonPath;
}

async function makeBackend(root: string): Promise<{
  close: () => Promise<void>;
  connections: { count: number };
  requests: string[];
  socketPath: string;
}> {
  const socketPath = path.join(root, "extension.sock");
  const connections = { count: 0 };
  const requests: string[] = [];
  const server = net.createServer((socket) => {
    connections.count += 1;
    const decoder = new BrowserUseNativePipeFrameDecoder();
    socket.on("error", () => undefined);
    socket.on("data", (chunk) => {
      for (const message of decoder.push(chunk)) {
        const request = JSON.parse(message) as { id: number };
        requests.push(message);
        socket.write(
          encodeBrowserUseNativePipeFrame(
            JSON.stringify({
              id: request.id,
              jsonrpc: "2.0",
              result: {
                family: "chrome",
                metadata: {
                  extensionId: "hehggadaopoacecdllhhajmbjkdcmajg",
                  extensionInstanceId: "profile",
                },
                type: "extension",
              },
            }),
          ),
        );
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolve());
  });
  await fs.chmod(socketPath, 0o600);
  return {
    close: async () => {
      const index = servers.indexOf(server);
      if (index >= 0) servers.splice(index, 1);
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fs.rm(socketPath, { force: true });
    },
    connections,
    requests,
    socketPath,
  };
}

function requestInfo(stream: Duplex): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const decoder = new BrowserUseNativePipeFrameDecoder();
    stream.on("error", reject);
    stream.on("data", (chunk) => {
      const [message] = decoder.push(chunk);
      if (message) resolve(message);
    });
    stream.write(
      encodeBrowserUseNativePipeFrame(
        JSON.stringify({
          id: 1,
          jsonrpc: "2.0",
          method: "getInfo",
          params: { session_id: "probe", turn_id: "probe" },
        }),
      ),
    );
  });
}

describe.runIf(process.platform === "darwin")("macOS Chrome extension pipe transport", () => {
  test("accepts only private or current-user sticky socket directories", () => {
    const currentUserId = 501;
    expect(
      isSafeChromeExtensionSocketDirectoryMetadata(
        { mode: 0o40700, uid: currentUserId },
        currentUserId,
      ),
    ).toBe(true);
    expect(
      isSafeChromeExtensionSocketDirectoryMetadata(
        { mode: 0o41777, uid: currentUserId },
        currentUserId,
      ),
    ).toBe(true);
    expect(
      isSafeChromeExtensionSocketDirectoryMetadata(
        { mode: 0o40777, uid: currentUserId },
        currentUserId,
      ),
    ).toBe(false);
    expect(
      isSafeChromeExtensionSocketDirectoryMetadata(
        { mode: 0o41777, uid: currentUserId + 1 },
        currentUserId,
      ),
    ).toBe(false);
  });

  test("finds a live extension beyond 64 stale sockets in a shared sticky directory", async () => {
    const root = await makeRoot();
    await fs.chmod(root, 0o1777);
    for (let index = 0; index < 70; index++) {
      const stale = await makeBackend(root);
      await fs.rename(stale.socketPath, path.join(root, `dead-${index}.sock`));
      await stale.close();
    }
    const { connections } = await makeBackend(root);
    const transport = createMacChromePipeTransport({
      addonPath: await makeAddon(expectedPeerIdentity),
      bridgeScriptPath,
      directory: root,
      expectedPeerIdentity,
      nodePath: process.execPath,
      verifyHostPeer: () => running,
    });
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      transport,
    });

    expect((await registry.refresh()).providerReady).toBe(true);
    expect((await registry.refresh()).providerReady).toBe(true);
    expect(connections.count).toBe(2);
  });

  test("runs the signed-node bridge and reports the host and browser identities", async () => {
    const root = await makeRoot();
    const { requests, socketPath, connections } = await makeBackend(root);
    const addonPath = await makeAddon(expectedPeerIdentity);
    const transport = createMacChromePipeTransport({
      addonPath,
      bridgeScriptPath,
      directory: root,
      expectedPeerIdentity,
      nodePath: process.execPath,
      verifyHostPeer: () => running,
    });

    await Promise.all([
      transport.discover(AbortSignal.timeout(5_000), null),
      transport.discover(AbortSignal.timeout(5_000), null),
    ]);
    const result = await transport.withPeer(
      socketPath,
      AbortSignal.timeout(5_000),
      async (stream, browser) => {
        expect(browser).toEqual({
          bundleId: "company.thebrowser.dia",
          iconPath: "/Icon.icns",
          teamId: "BROWSERTEAM",
        });
        return await requestInfo(stream);
      },
    );

    expect(JSON.parse(result)).toMatchObject({
      id: 1,
      result: { metadata: { extensionInstanceId: "profile" } },
    });
    expect(requests).toHaveLength(1);
    expect(connections.count).toBe(2);
  });

  test("connects from a child of the signed runtime so the host sees a trusted parent", async () => {
    const root = await makeRoot();
    const { socketPath } = await makeBackend(root);
    const recordParentPath = path.join(root, "parent.pid");
    const transport = createMacChromePipeTransport({
      addonPath: await makeAddon(expectedPeerIdentity, recordParentPath),
      bridgeScriptPath,
      directory: root,
      expectedPeerIdentity,
      nodePath: process.execPath,
      verifyHostPeer: () => running,
    });

    await transport.discover(AbortSignal.timeout(5_000), null);
    await transport.withPeer(socketPath, AbortSignal.timeout(5_000), requestInfo);

    const parentPid = Number(await fs.readFile(recordParentPath, "utf8"));
    expect(Number.isInteger(parentPid)).toBe(true);
    expect(parentPid).not.toBe(process.pid);
  });

  test("ignores a foreign peer for its lifetime and reclassifies a replacement at the same path", async () => {
    const root = await makeRoot();
    const first = await makeBackend(root);
    let trusted = false;
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      transport: createMacChromePipeTransport({
        addonPath: await makeAddon(expectedPeerIdentity),
        bridgeScriptPath,
        directory: root,
        expectedPeerIdentity,
        nodePath: process.execPath,
        verifyHostPeer: () => trusted && running,
      }),
    });
    expect((await registry.refresh()).probeFailure).toBeUndefined();
    trusted = true;
    expect((await registry.refresh()).providerReady).toBe(false);
    expect(first.connections.count).toBe(1);
    await first.close();
    const second = await makeBackend(root);
    expect((await registry.refresh()).providerReady).toBe(true);
    expect(second.connections.count).toBe(2);
  });

  test("backs off unreadable peers without a fault or a bridge connection and recovers", async () => {
    const root = await makeRoot();
    const { connections } = await makeBackend(root);
    let readable = false;
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      transport: createMacChromePipeTransport({
        addonPath: await makeAddon(expectedPeerIdentity),
        bridgeScriptPath,
        directory: root,
        expectedPeerIdentity,
        nodePath: process.execPath,
        verifyHostPeer: () => (readable ? running : null),
      }),
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const disconnected = { instances: [], providerReady: false, revision: 0 };
      expect(await registry.refresh()).toEqual(disconnected);
      vi.advanceTimersByTime(5_000);
      expect(await registry.refresh()).toEqual(disconnected);
      expect(connections.count).toBe(1);
      vi.advanceTimersByTime(5_000);
      expect(await registry.refresh()).toEqual(disconnected);
      readable = true;
      vi.advanceTimersByTime(10_000);
      expect(await registry.refresh()).toEqual(disconnected);
      expect(connections.count).toBe(2);
      vi.advanceTimersByTime(10_000);
      expect((await registry.refresh()).providerReady).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  test("disconnects a browser once its host has ended, though the socket is still there", async () => {
    const root = await makeRoot();
    await makeBackend(root);
    let alive = true;
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      transport: createMacChromePipeTransport({
        addonPath: await makeAddon(expectedPeerIdentity),
        bridgeScriptPath,
        directory: root,
        expectedPeerIdentity,
        nodePath: process.execPath,
        verifyHostPeer: () => ({ isRunning: () => alive }),
      }),
    });
    expect((await registry.refresh()).providerReady).toBe(true);
    alive = false;
    const ended = await registry.refresh();
    expect(ended.providerReady).toBe(false);
    expect(ended.probeFailure).toBeUndefined();
  });

  test("a host that exits without unlinking its socket disappears without a fault", async () => {
    const root = await makeRoot();
    const socketPath = path.join(root, "exiting.sock");
    const child = spawn(process.execPath, [
      "-e",
      `
      require("node:net").createServer(socket => socket.resume().on("end", () => process.exit(0)))
        .listen(process.argv[1], () => process.stdout.write("ready"));
    `,
      socketPath,
    ]);
    try {
      const exited = once(child, "exit");
      await once(child.stdout, "data");
      await fs.chmod(socketPath, 0o600);
      const transport = createMacChromePipeTransport({
        addonPath: await makeAddon(expectedPeerIdentity),
        bridgeScriptPath,
        directory: root,
        expectedPeerIdentity,
        nodePath: process.execPath,
        verifyHostPeer: () => running,
      });
      expect((await transport.discover(AbortSignal.timeout(5_000), null)).endpoints).toMatchObject([
        { path: socketPath },
      ]);
      await exited;
      expect((await fs.lstat(socketPath)).isSocket()).toBe(true);
      const diagnostics: string[] = [];
      const registry = new ChromeExtensionPipeRegistry({
        authority: TEST_CHROME_AUTHORITY,
        onDiagnostic: ({ code }) => diagnostics.push(code),
        transport,
      });
      const result = await registry.refresh();
      expect(result.providerReady).toBe(false);
      expect(result.probeFailure).toBeUndefined();
      expect(diagnostics).toEqual([]);
      expect((await transport.discover(AbortSignal.timeout(5_000), null)).endpoints).toEqual([]);
    } finally {
      child.kill();
    }
  });

  test.each([
    [null, "probe-failed"],
    [{ signingIdentifier: "extension-host", teamId: "OTHERTEAM" }, "peer-rejected"],
  ] as const)("rejects bridge identity %j as %s and retains discovery", async (host, code) => {
    const root = await makeRoot();
    const { requests, socketPath, connections } = await makeBackend(root);
    const transport = createMacChromePipeTransport({
      addonPath: await makeAddon(host),
      bridgeScriptPath,
      directory: root,
      expectedPeerIdentity,
      nodePath: process.execPath,
      verifyHostPeer: () => running,
    });
    await transport.discover(AbortSignal.timeout(5_000), null);
    await expect(
      transport.withPeer(socketPath, AbortSignal.timeout(5_000), requestInfo),
    ).rejects.toMatchObject({ code });
    await transport.discover(AbortSignal.timeout(5_000), null);
    expect(connections.count).toBe(2);
    expect(requests).toEqual([]);
  });

  test("never connects to unselected sockets or a non-socket replacement", async () => {
    const root = await makeRoot();
    const { socketPath, connections, close } = await makeBackend(root);
    const transport = createMacChromePipeTransport({
      addonPath: await makeAddon(expectedPeerIdentity),
      bridgeScriptPath,
      directory: root,
      expectedPeerIdentity,
      nodePath: process.execPath,
      verifyHostPeer: () => running,
    });
    await transport.discover(AbortSignal.timeout(5_000), new Set(["other.sock"]));
    expect(connections.count).toBe(0);
    await transport.discover(AbortSignal.timeout(5_000), null);
    await close();
    await fs.writeFile(socketPath, "file", { mode: 0o600 });
    await expect(
      transport.withPeer(socketPath, AbortSignal.timeout(5_000), requestInfo),
    ).rejects.toMatchObject({ code: "not-extension-host" });
  });
});
