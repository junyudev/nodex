import fs from "node:fs/promises";
import net, { type Server } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, test } from "vite-plus/test";
import {
  BrowserUseNativePipeFrameDecoder,
  encodeBrowserUseNativePipeFrame,
} from "../native-pipe-framing";
import { ChromeExtensionPipeRegistry } from "./ChromeExtensionPipeRegistry";
import {
  ChromeExtensionPipeError,
  type ChromeBrowserPeerIdentity,
  type ChromeExtensionPipeTransport,
  type ChromeNativeHostPeerIdentity,
} from "./ChromeExtensionPipeTransport";
import { withMacChromiumFamilies } from "./ChromeBrowserFamilyRegistry";
import { TEST_CHROME_AUTHORITY } from "./chrome-test-fixture";

const roots: string[] = [];
const servers: Server[] = [];
const peerIdentity = { signingIdentifier: "com.openai.chrome-host", teamId: "TESTTEAM" };

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { force: true, recursive: true })));
});

interface FakeBackendOptions {
  readonly closeOnConnect?: () => boolean;
  readonly extensionId?: string;
  readonly extensionInstanceId?: string;
  readonly family?: string;
  readonly responseDelayMs?: number;
  readonly type?: "extension" | "iab";
}

async function makeBackend(
  directory: string,
  name: string,
  options: FakeBackendOptions,
  requests: Array<{ readonly method: string; readonly params: unknown }>,
): Promise<string> {
  const socketPath = path.join(directory, name);
  const server = net.createServer((socket) => {
    if (options.closeOnConnect?.()) {
      socket.destroy();
      return;
    }
    const decoder = new BrowserUseNativePipeFrameDecoder();
    const replies = new Set<ReturnType<typeof setTimeout>>();
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      for (const reply of replies) clearTimeout(reply);
      replies.clear();
    });
    socket.on("data", (chunk) => {
      for (const message of decoder.push(chunk)) {
        const request = JSON.parse(message) as {
          id: number;
          method: string;
          params: unknown;
        };
        requests.push({ method: request.method, params: request.params });
        const result =
          request.method === "getInfo"
            ? {
                family: options.family ?? "chrome",
                metadata: {
                  extensionId: options.extensionId ?? "hehggadaopoacecdllhhajmbjkdcmajg",
                  extensionInstanceId: options.extensionInstanceId ?? "instance-1",
                },
                type: options.type ?? "extension",
              }
            : {};
        const respond = () =>
          socket.write(
            encodeBrowserUseNativePipeFrame(
              JSON.stringify({ jsonrpc: "2.0", id: request.id, result }),
            ),
          );
        if (!options.responseDelayMs) {
          respond();
          continue;
        }
        const reply = setTimeout(() => {
          replies.delete(reply);
          if (!socket.destroyed) respond();
        }, options.responseDelayMs);
        replies.add(reply);
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolve());
  });
  await fs.chmod(socketPath, 0o600);
  return socketPath;
}

interface TestTransportOptions {
  readonly browser?: () => ChromeBrowserPeerIdentity | null;
  readonly directory: string;
  readonly host?: () => ChromeNativeHostPeerIdentity | null;
  readonly onConnection?: () => void;
}

function makeTransport(options: TestTransportOptions): ChromeExtensionPipeTransport {
  return {
    enumerate: async (limit) =>
      (await fs.readdir(options.directory))
        .sort()
        .slice(0, limit)
        .map((name) => path.join(options.directory, name)),
    withPeer: async (endpoint, signal, use) => {
      const host = options.host ? options.host() : peerIdentity;
      if (
        host?.teamId !== peerIdentity.teamId ||
        host.signingIdentifier !== peerIdentity.signingIdentifier
      ) {
        throw new ChromeExtensionPipeError(
          "peer-rejected",
          "Chrome extension pipe peer signing team does not match the native host",
        );
      }
      options.onConnection?.();
      const socket = net.createConnection(endpoint);
      const onAbort = () => socket.destroy();
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        await new Promise<void>((resolve, reject) => {
          socket.once("connect", resolve);
          socket.once("error", reject);
        });
        return await use(socket, options.browser?.() ?? null);
      } finally {
        signal.removeEventListener("abort", onAbort);
        socket.destroy();
      }
    },
  };
}

async function makeDirectory(): Promise<string> {
  const directory = await fs.mkdtemp(path.join("/tmp", "nodex-chrome-pipes-"));
  roots.push(directory);
  await fs.chmod(directory, 0o700);
  return directory;
}

describe("Chrome extension pipe registry", () => {
  test("admits only allowlisted extension endpoints and focuses the exact instance", async () => {
    if (process.platform === "win32") return;
    const directory = await makeDirectory();
    const requests: Array<{ readonly method: string; readonly params: unknown }> = [];
    await makeBackend(directory, "extension.sock", { extensionInstanceId: "profile-a" }, requests);
    await makeBackend(directory, "iab.sock", { type: "iab" }, requests);
    await makeBackend(
      directory,
      "unknown-extension.sock",
      { extensionId: "unknown", extensionInstanceId: "profile-b" },
      requests,
    );
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      healthCheckIntervalMs: 60_000,
      requestTimeoutMs: 500,
      transport: makeTransport({ directory }),
    });

    const snapshot = await registry.start();
    expect(snapshot).toEqual({
      instances: [
        {
          extensionId: "hehggadaopoacecdllhhajmbjkdcmajg",
          extensionInstanceId: "profile-a",
          family: "chrome",
        },
      ],
      providerReady: true,
      revision: 1,
    });

    await registry.focusPresentation({
      extensionInstanceId: "profile-a",
      sessionId: "thread-1",
      tabId: "42",
    });
    expect(requests.at(-2)).toEqual({
      method: "getInfo",
      params: { session_id: "thread-1", turn_id: "pip-focus" },
    });
    expect(requests.at(-1)).toEqual({
      method: "focusTab",
      params: { session_id: "thread-1", tabId: 42 },
    });
    registry.stop();
  });

  test("keeps protocol identity while resolving Dia and Arc through the signed browser peer", async () => {
    const directory = await makeDirectory();
    const requests: Array<{ method: string; params: unknown }> = [];
    await makeBackend(directory, "extension.sock", { extensionInstanceId: "profile" }, requests);
    let bundleId = "company.thebrowser.dia";
    let teamId = "S6N382Y83G";
    let connections = 0;
    const registry = new ChromeExtensionPipeRegistry({
      authority: withMacChromiumFamilies(TEST_CHROME_AUTHORITY),
      transport: makeTransport({
        browser: () => ({ bundleId, teamId, iconPath: "/AppIcon.icns" }),
        directory,
        onConnection: () => {
          connections += 1;
        },
      }),
    });

    expect((await registry.refresh()).instances).toMatchObject([
      { family: "chrome", extensionInstanceId: "profile", application: { family: "dia" } },
    ]);
    bundleId = "company.thebrowser.Browser";
    expect((await registry.refresh()).instances).toMatchObject([
      { family: "chrome", extensionInstanceId: "profile", application: { family: "arc" } },
    ]);
    const beforeFocus = connections;
    const focus = { extensionInstanceId: "profile", sessionId: "owner", tabId: "1" };
    await registry.focusPresentation(focus);
    expect(connections - beforeFocus).toBe(1);
    expect(requests.at(-1)).toMatchObject({ method: "focusTab", params: { tabId: 1 } });

    bundleId = "company.thebrowser.dia";
    await expect(registry.focusPresentation(focus)).rejects.toThrow(
      "Browser application changed before focus",
    );
    expect(requests.at(-1)?.method).toBe("getInfo");

    teamId = "WRONGTEAM";
    expect((await registry.refresh()).instances[0]?.application).toBeUndefined();
  });

  test("fails closed for duplicate instance identities and unsafe tab ids", async () => {
    if (process.platform === "win32") return;
    const directory = await makeDirectory();
    const requests: Array<{ readonly method: string; readonly params: unknown }> = [];
    await makeBackend(directory, "first.sock", { extensionInstanceId: "duplicate" }, requests);
    await makeBackend(directory, "second.sock", { extensionInstanceId: "duplicate" }, requests);
    const diagnostics: string[] = [];
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      healthCheckIntervalMs: 60_000,
      onDiagnostic: ({ code }) => diagnostics.push(code),
      requestTimeoutMs: 500,
      transport: makeTransport({ directory }),
    });

    expect(await registry.refresh()).toEqual({ instances: [], providerReady: false, revision: 0 });
    expect(diagnostics).toContain("duplicate-extension-instance");
    await expect(
      registry.focusPresentation({
        extensionInstanceId: "duplicate",
        sessionId: "thread-1",
        tabId: "NaN",
      }),
    ).rejects.toThrow("tab id is invalid");
  });

  test("enforces one end-to-end focus deadline across re-attestation and focus", async () => {
    if (process.platform === "win32") return;
    const directory = await makeDirectory();
    const requests: Array<{ readonly method: string; readonly params: unknown }> = [];
    await makeBackend(
      directory,
      "slow-extension.sock",
      { extensionInstanceId: "profile-slow", responseDelayMs: 300 },
      requests,
    );
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      healthCheckIntervalMs: 60_000,
      requestTimeoutMs: 500,
      transport: makeTransport({ directory }),
    });
    await registry.start();

    try {
      const startedAt = Date.now();
      await expect(
        registry.focusPresentation({
          extensionInstanceId: "profile-slow",
          sessionId: "thread-1",
          tabId: "42",
        }),
      ).rejects.toThrow(/timed out|deadline expired/);
      expect(Date.now() - startedAt).toBeLessThan(650);
      expect(requests.slice(-2).map((request) => request.method)).toEqual(["getInfo", "focusTab"]);
    } finally {
      registry.stop();
    }
  });

  test("treats a missing controlled directory as a healthy disconnected provider", async () => {
    const directory = path.join("/tmp", `nodex-chrome-missing-${process.pid}-${Date.now()}`);
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      transport: makeTransport({ directory }),
    });
    expect(await registry.refresh()).toEqual({ instances: [], providerReady: false, revision: 0 });
  });

  test("reports early connection closure and clears the fault when the host answers again", async () => {
    if (process.platform === "win32") return;
    const directory = await makeDirectory();
    const requests: Array<{ readonly method: string; readonly params: unknown }> = [];
    const diagnostics: string[] = [];
    let closeOnConnect = true;
    await makeBackend(
      directory,
      "extension.sock",
      { closeOnConnect: () => closeOnConnect },
      requests,
    );
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      onDiagnostic: ({ code }) => diagnostics.push(code),
      transport: makeTransport({ directory }),
    });

    expect(await registry.refresh()).toMatchObject({
      probeFailure: "The ChatGPT extension’s host closed Nodex’s connection without responding.",
      providerReady: false,
      revision: 1,
    });
    expect(diagnostics).toEqual(["peer-closed"]);

    closeOnConnect = false;
    const recovered = await registry.refresh();
    expect(recovered).toMatchObject({ providerReady: true, revision: 2 });
    expect(recovered.probeFailure).toBeUndefined();
    expect(requests.map(({ method }) => method)).toEqual(["getInfo"]);
  });

  test("limits an explicit runtime probe to newly observed socket names", async () => {
    if (process.platform === "win32") return;
    const directory = await makeDirectory();
    const requests: Array<{ readonly method: string; readonly params: unknown }> = [];
    await makeBackend(directory, "existing.sock", { extensionInstanceId: "existing" }, requests);
    await makeBackend(directory, "probe.sock", { extensionInstanceId: "probe" }, requests);
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      candidateSocketNames: ["probe.sock"],
      requestTimeoutMs: 500,
      transport: makeTransport({ directory }),
    });

    expect(await registry.refresh()).toEqual({
      instances: [
        {
          extensionId: "hehggadaopoacecdllhhajmbjkdcmajg",
          extensionInstanceId: "probe",
          family: "chrome",
        },
      ],
      providerReady: true,
      revision: 1,
    });
    expect(requests).toEqual([
      {
        method: "getInfo",
        params: {
          session_id: "nodex-chrome-provider-probe",
          turn_id: "nodex-chrome-provider-probe",
        },
      },
    ]);
  });
});
