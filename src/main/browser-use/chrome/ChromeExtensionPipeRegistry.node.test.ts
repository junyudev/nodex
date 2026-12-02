import fs from "node:fs/promises";
import net, { type Server } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, test } from "vite-plus/test";
import {
  BrowserUseNativePipeFrameDecoder,
  encodeBrowserUseNativePipeFrame,
} from "../native-pipe-framing";
import {
  ChromeExtensionPipeRegistry,
  isSafeChromeExtensionSocketDirectoryMetadata,
} from "./ChromeExtensionPipeRegistry";
import { withMacChromiumFamilies } from "./ChromeBrowserFamilyRegistry";
import { TEST_CHROME_AUTHORITY } from "./chrome-test-fixture";

const roots: string[] = [];
const servers: Server[] = [];
const peerIdentity = { signingIdentifier: "com.openai.chrome-host", teamId: "TESTTEAM" };
const authorizePeer = () => ({ authorized: true, ...peerIdentity });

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

async function makeDirectory(): Promise<string> {
  const directory = await fs.mkdtemp(path.join("/tmp", "nodex-chrome-pipes-"));
  roots.push(directory);
  await fs.chmod(directory, 0o700);
  return directory;
}

describe("Chrome extension pipe registry", () => {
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

  test("discovers an attested backend in the official current-user sticky directory shape", async () => {
    if (process.platform === "win32") return;
    const directory = await makeDirectory();
    await fs.chmod(directory, 0o1777);
    const requests: Array<{ readonly method: string; readonly params: unknown }> = [];
    await makeBackend(directory, "extension.sock", {}, requests);
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      directory,
      expectedPeerIdentity: peerIdentity,
      requestTimeoutMs: 500,
      socketPeerAuthorizer: authorizePeer,
    });

    expect((await registry.refresh()).providerReady).toBe(true);
    expect(requests.map(({ method }) => method)).toEqual(["getInfo"]);
  });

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
      directory,
      expectedPeerIdentity: peerIdentity,
      healthCheckIntervalMs: 60_000,
      requestTimeoutMs: 500,
      socketPeerAuthorizer: authorizePeer,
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
    let authorized = 0;
    let attributed = 0;
    const registry = new ChromeExtensionPipeRegistry({
      directory,
      authority: withMacChromiumFamilies(TEST_CHROME_AUTHORITY),
      expectedPeerIdentity: peerIdentity,
      socketPeerAuthorizer: () => {
        authorized += 1;
        return authorizePeer();
      },
      readBrowserPeer: () => {
        expect(authorized).toBe(++attributed);
        return { bundleId, teamId, iconPath: "/AppIcon.icns" };
      },
    });

    expect((await registry.refresh()).instances).toMatchObject([
      { family: "chrome", extensionInstanceId: "profile", application: { family: "dia" } },
    ]);
    bundleId = "company.thebrowser.Browser";
    expect((await registry.refresh()).instances).toMatchObject([
      { family: "chrome", extensionInstanceId: "profile", application: { family: "arc" } },
    ]);
    const beforeFocus = authorized;
    const focus = { extensionInstanceId: "profile", sessionId: "owner", tabId: "1" };
    await registry.focusPresentation(focus);
    expect(authorized - beforeFocus).toBe(1);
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
      directory,
      expectedPeerIdentity: peerIdentity,
      healthCheckIntervalMs: 60_000,
      onDiagnostic: ({ code }) => diagnostics.push(code),
      requestTimeoutMs: 500,
      socketPeerAuthorizer: authorizePeer,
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
      directory,
      expectedPeerIdentity: peerIdentity,
      healthCheckIntervalMs: 60_000,
      requestTimeoutMs: 500,
      socketPeerAuthorizer: authorizePeer,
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
      directory,
      expectedPeerIdentity: peerIdentity,
      socketPeerAuthorizer: authorizePeer,
    });
    expect(await registry.refresh()).toEqual({ instances: [], providerReady: false, revision: 0 });
  });

  test("rejects same-UID fake sockets before getInfo and logs the failure class once", async () => {
    if (process.platform === "win32") return;
    const directory = await makeDirectory();
    const requests: Array<{ readonly method: string; readonly params: unknown }> = [];
    await makeBackend(directory, "fake.sock", { extensionInstanceId: "forged" }, requests);
    await makeBackend(directory, "another-fake.sock", {}, requests);
    const diagnostics: string[] = [];
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      directory,
      expectedPeerIdentity: peerIdentity,
      onDiagnostic: ({ code }) => diagnostics.push(code),
      requestTimeoutMs: 500,
      socketPeerAuthorizer: () => ({ authorized: false, reason: "unsigned-peer" }),
    });

    const fault = await registry.refresh();
    expect(fault).toMatchObject({
      instances: [],
      providerReady: false,
      probeFailure: expect.any(String),
    });
    expect(await registry.refresh()).toEqual(fault);
    expect(diagnostics).toEqual(["peer-rejected"]);
    expect(requests).toEqual([]);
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
      directory,
      expectedPeerIdentity: peerIdentity,
      onDiagnostic: ({ code }) => diagnostics.push(code),
      socketPeerAuthorizer: authorizePeer,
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
      directory,
      expectedPeerIdentity: peerIdentity,
      requestTimeoutMs: 500,
      socketPeerAuthorizer: authorizePeer,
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

  test("rejects an authorized peer whose signed native-host identity does not match", async () => {
    if (process.platform === "win32") return;
    const directory = await makeDirectory();
    const requests: Array<{ readonly method: string; readonly params: unknown }> = [];
    await makeBackend(directory, "wrong-team.sock", {}, requests);
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      directory,
      expectedPeerIdentity: peerIdentity,
      requestTimeoutMs: 500,
      socketPeerAuthorizer: () => ({
        authorized: true,
        signingIdentifier: peerIdentity.signingIdentifier,
        teamId: "OTHERTEAM",
      }),
    });

    expect(await registry.refresh()).toMatchObject({ instances: [], providerReady: false });
    expect(requests).toEqual([]);
  });

  test("binds the native verifier identity to the exact attested host", async () => {
    if (process.platform === "win32") return;
    const directory = await makeDirectory();
    const requests: Array<{ readonly method: string; readonly params: unknown }> = [];
    await makeBackend(directory, "native-host.sock", {}, requests);
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      directory,
      expectedPeerIdentity: peerIdentity,
      requestTimeoutMs: 500,
      socketPeerAuthorizer: () => ({
        authorized: false,
        reason: "generic-app-allowlist-miss",
        ...peerIdentity,
      }),
    });

    expect((await registry.refresh()).providerReady).toBe(true);
    expect(requests.map(({ method }) => method)).toEqual(["getInfo"]);
  });
});
