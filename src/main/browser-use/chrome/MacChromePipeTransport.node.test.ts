import fs from "node:fs/promises";
import net, { type Server } from "node:net";
import type { Duplex } from "node:stream";
import path from "node:path";
import { afterEach, describe, expect, test } from "vite-plus/test";
import {
  BrowserUseNativePipeFrameDecoder,
  encodeBrowserUseNativePipeFrame,
} from "../native-pipe-framing";
import {
  createMacChromePipeTransport,
  isSafeChromeExtensionSocketDirectoryMetadata,
} from "./MacChromePipeTransport";

const roots: string[] = [];
const servers: Server[] = [];
const expectedPeerIdentity = { signingIdentifier: "extension-host", teamId: "TEAM" };
const bridgeScriptPath = path.resolve(process.cwd(), "resources/browser-peer-bridge.cjs");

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

  test("enumerates the shared sticky directory and treats a missing one as unavailable", async () => {
    const root = await makeRoot();
    await fs.chmod(root, 0o1777);
    const { socketPath } = await makeBackend(root);
    const addonPath = await makeAddon(expectedPeerIdentity);
    const transport = createMacChromePipeTransport({
      addonPath,
      bridgeScriptPath,
      directory: root,
      expectedPeerIdentity,
      nodePath: process.execPath,
    });

    expect(await transport.enumerate(64)).toEqual([socketPath]);

    const missing = createMacChromePipeTransport({
      addonPath,
      bridgeScriptPath,
      directory: path.join(root, "missing"),
      expectedPeerIdentity,
      nodePath: process.execPath,
    });
    await expect(missing.enumerate(64)).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("runs the signed-node bridge and reports the host and browser identities", async () => {
    const root = await makeRoot();
    const { requests, socketPath } = await makeBackend(root);
    const addonPath = await makeAddon(expectedPeerIdentity);
    const transport = createMacChromePipeTransport({
      addonPath,
      bridgeScriptPath,
      directory: root,
      expectedPeerIdentity,
      nodePath: process.execPath,
      readHostPeer: () => expectedPeerIdentity,
    });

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
      readHostPeer: () => expectedPeerIdentity,
    });

    await transport.withPeer(socketPath, AbortSignal.timeout(5_000), requestInfo);

    const parentPid = Number(await fs.readFile(recordParentPath, "utf8"));
    expect(Number.isInteger(parentPid)).toBe(true);
    expect(parentPid).not.toBe(process.pid);
  });

  test("attests a socket once and keeps later health checks to the bridge connection", async () => {
    const root = await makeRoot();
    const { connections, socketPath } = await makeBackend(root);
    let attestations = 0;
    const transport = createMacChromePipeTransport({
      addonPath: await makeAddon(expectedPeerIdentity),
      bridgeScriptPath,
      directory: root,
      expectedPeerIdentity,
      nodePath: process.execPath,
      readHostPeer: () => {
        attestations += 1;
        return expectedPeerIdentity;
      },
    });

    await transport.withPeer(socketPath, AbortSignal.timeout(5_000), requestInfo);
    await transport.withPeer(socketPath, AbortSignal.timeout(5_000), requestInfo);

    expect(attestations).toBe(1);
    expect(connections.count).toBe(3);
  });

  test("re-attests a socket recreated at the same path", async () => {
    const root = await makeRoot();
    const first = await makeBackend(root);
    let attestations = 0;
    const transport = createMacChromePipeTransport({
      addonPath: await makeAddon(expectedPeerIdentity),
      bridgeScriptPath,
      directory: root,
      expectedPeerIdentity,
      nodePath: process.execPath,
      readHostPeer: () => {
        attestations += 1;
        return expectedPeerIdentity;
      },
    });

    await transport.withPeer(first.socketPath, AbortSignal.timeout(5_000), requestInfo);
    expect(attestations).toBe(1);

    await first.close();
    const second = await makeBackend(root);
    await transport.withPeer(second.socketPath, AbortSignal.timeout(5_000), requestInfo);

    expect(attestations).toBe(2);
  });

  test("rejects a bridge whose host identity does not match the attested native host", async () => {
    const root = await makeRoot();
    const { requests, socketPath } = await makeBackend(root);
    const addonPath = await makeAddon({
      signingIdentifier: "extension-host",
      teamId: "OTHERTEAM",
    });
    const transport = createMacChromePipeTransport({
      addonPath,
      bridgeScriptPath,
      directory: root,
      expectedPeerIdentity,
      nodePath: process.execPath,
    });

    await expect(
      transport.withPeer(socketPath, AbortSignal.timeout(5_000), async () => undefined),
    ).rejects.toMatchObject({ code: "peer-rejected" });
    expect(requests).toEqual([]);
  });

  test("skips a socket owned by another host before starting the signed bridge", async () => {
    const root = await makeRoot();
    const { requests, socketPath } = await makeBackend(root);
    const transport = createMacChromePipeTransport({
      addonPath: await makeAddon(expectedPeerIdentity),
      bridgeScriptPath: path.join(root, "missing-bridge.cjs"),
      directory: root,
      expectedPeerIdentity,
      nodePath: path.join(root, "missing-node"),
      readHostPeer: () => ({ signingIdentifier: "com.openai.codex", teamId: "OTHERTEAM" }),
    });

    await expect(
      transport.withPeer(socketPath, AbortSignal.timeout(5_000), async () => undefined),
    ).rejects.toMatchObject({ code: "not-native-host" });
    expect(requests).toEqual([]);
  });

  test("rejects a socket that is not a private Unix socket", async () => {
    const root = await makeRoot();
    const socketPath = path.join(root, "not-a-socket");
    await fs.writeFile(socketPath, "file", { mode: 0o600 });
    const addonPath = await makeAddon(expectedPeerIdentity);
    const transport = createMacChromePipeTransport({
      addonPath,
      bridgeScriptPath,
      directory: root,
      expectedPeerIdentity,
      nodePath: process.execPath,
    });

    await expect(
      transport.withPeer(socketPath, AbortSignal.timeout(5_000), async () => undefined),
    ).rejects.toMatchObject({ code: "unsafe-socket" });
  });
});
