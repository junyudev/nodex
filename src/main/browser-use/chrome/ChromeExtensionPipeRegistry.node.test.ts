import fs from "node:fs/promises";
import net, { type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { ChromeExtensionPipeRegistry } from "./ChromeExtensionPipeRegistry";
import {
  ChromeExtensionPipeError,
  type ChromeBrowserPeerIdentity,
  type ChromeExtensionPipeTransport,
} from "./ChromeExtensionPipeTransport";
import { withMacChromiumFamilies } from "./ChromeBrowserFamilyRegistry";
import {
  createTestExtensionHost,
  TEST_CHROME_AUTHORITY,
  type TestExtensionHostOptions,
} from "./chrome-test-fixture";

const roots: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { force: true, recursive: true })));
});

async function makeBackend(
  directory: string,
  name: string,
  options: TestExtensionHostOptions,
  requests: Array<{ readonly method: string; readonly params: unknown }>,
): Promise<string> {
  const socketPath = path.join(directory, name);
  const server = createTestExtensionHost(options, requests);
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
  /** Changes when another host takes the paths of the previous ones. */
  readonly generation?: () => number;
  readonly onConnection?: () => void;
  readonly subscribe?: ChromeExtensionPipeTransport["subscribe"];
}

function makeTransport(options: TestTransportOptions): ChromeExtensionPipeTransport {
  return {
    discover: async (_signal, names) => ({
      endpoints: (await fs.readdir(options.directory))
        .filter((name) => !names || names.has(name))
        .map((name) => ({
          path: path.join(options.directory, name),
          identity: String(options.generation?.() ?? 0),
        })),
    }),
    subscribe: options.subscribe,
    withPeer: async (endpoint, signal, use) => {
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

describe.skipIf(process.platform === "win32")("Chrome extension Unix socket registry", () => {
  test("admits only allowlisted extension endpoints and focuses the exact instance", async () => {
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

    const snapshot = await registry.refresh();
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
    let generation = 0;
    const registry = new ChromeExtensionPipeRegistry({
      authority: withMacChromiumFamilies(TEST_CHROME_AUTHORITY),
      transport: makeTransport({
        browser: () => ({ bundleId, teamId, iconPath: "/AppIcon.icns" }),
        directory,
        generation: () => generation,
        onConnection: () => {
          connections += 1;
        },
      }),
    });

    expect((await registry.refresh()).instances).toMatchObject([
      { family: "chrome", extensionInstanceId: "profile", application: { family: "dia" } },
    ]);
    bundleId = "company.thebrowser.Browser";
    generation += 1;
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
    generation += 1;
    expect((await registry.refresh()).instances[0]?.application).toBeUndefined();
  });

  test("asks a host once and keeps it connected while it runs, however late it answers", async () => {
    const directory = await makeDirectory();
    const requests: Array<{ readonly method: string; readonly params: unknown }> = [];
    let reachable = true;
    const socketPath = await makeBackend(
      directory,
      "extension.sock",
      { closeOnConnect: () => !reachable },
      requests,
    );
    let application = false;
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      transport: makeTransport({
        browser: () =>
          application
            ? { bundleId: "com.google.Chrome", teamId: "EQHXZ8M8AV", iconPath: "/AppIcon.icns" }
            : null,
        directory,
      }),
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const connected = await registry.refresh();
      expect(connected).toMatchObject({ providerReady: true, revision: 1 });
      reachable = false;
      expect(await registry.refresh()).toEqual(connected);
      expect(requests).toHaveLength(1);

      // The system could not name its browser at first. It is asked again, but not at each check.
      vi.advanceTimersByTime(60_000);
      expect(await registry.refresh()).toEqual(connected);
      reachable = true;
      application = true;
      expect(await registry.refresh()).toEqual(connected);
      vi.advanceTimersByTime(60_000);
      const identified = await registry.refresh();
      expect(identified.instances).toMatchObject([{ application: { family: "chrome" } }]);
      vi.advanceTimersByTime(600_000);
      expect(await registry.refresh()).toEqual(identified);
      expect(requests).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }

    await fs.rm(socketPath);
    expect(await registry.refresh()).toMatchObject({ instances: [], providerReady: false });
  });

  test("follows an extension that connects again while its previous host is still ending", async () => {
    const directory = await makeDirectory();
    const requests: Array<{ readonly method: string; readonly params: unknown }> = [];
    let ending = false;
    await makeBackend(directory, "first.sock", { closeOnConnect: () => ending }, requests);
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      transport: makeTransport({ directory }),
    });
    const connected = await registry.refresh();
    expect(connected.providerReady).toBe(true);

    ending = true;
    await makeBackend(directory, "second.sock", {}, requests);
    expect((await registry.refresh()).instances).toEqual(connected.instances);
  });

  test("finds a browser opened later where the platform does not tell of new hosts", async () => {
    const directory = await makeDirectory();
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      healthCheckIntervalMs: 10,
      transport: makeTransport({ directory }),
    });
    try {
      registry.start();
      expect((await registry.refresh()).providerReady).toBe(false);
      await makeBackend(directory, "extension.sock", {}, []);
      await expect.poll(() => registry.snapshot().providerReady).toBe(true);
    } finally {
      registry.stop();
    }
  });

  test("finds a host that starts while a check is under way", async () => {
    const directory = await makeDirectory();
    const requests: Array<{ readonly method: string; readonly params: unknown }> = [];
    let started = () => {};
    let asked = () => {};
    let reachable = Promise.resolve();
    const transport = makeTransport({
      directory,
      subscribe: (listener) => ((started = listener), () => {}),
    });
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      healthCheckIntervalMs: 3_600_000,
      transport: {
        ...transport,
        withPeer: async (...input) => {
          asked();
          await reachable;
          return await transport.withPeer(...input);
        },
      },
    });
    registry.start();
    await registry.refresh();
    try {
      let release = () => {};
      reachable = new Promise((resolve) => (release = resolve));
      await makeBackend(directory, "first.sock", { extensionInstanceId: "first" }, requests);
      const asking = new Promise<void>((resolve) => (asked = resolve));
      const check = registry.refresh();
      await asking;
      await makeBackend(directory, "second.sock", { extensionInstanceId: "second" }, requests);
      started();
      release();
      await check;
      await expect
        .poll(() => registry.snapshot().instances.map((one) => one.extensionInstanceId))
        .toEqual(["first", "second"]);
    } finally {
      registry.stop();
    }
  });

  test("fails closed for duplicate instance identities and unsafe tab ids", async () => {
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
    const directory = await makeDirectory();
    const requests: Array<{ readonly method: string; readonly params: unknown }> = [];
    const deadline = new AbortController();
    await makeBackend(
      directory,
      "slow-extension.sock",
      { extensionInstanceId: "profile-slow", onFocus: () => deadline.abort() },
      requests,
    );
    const registry = new ChromeExtensionPipeRegistry({
      authority: TEST_CHROME_AUTHORITY,
      healthCheckIntervalMs: 60_000,
      requestTimeoutMs: 500,
      transport: makeTransport({ directory }),
    });
    await registry.refresh();

    // Expire the original connection deadline while focusTab is awaiting its reply.
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
    try {
      await expect(
        registry.focusPresentation({
          extensionInstanceId: "profile-slow",
          sessionId: "thread-1",
          tabId: "42",
        }),
      ).rejects.toMatchObject({ code: "probe-timeout" });
      expect(requests.slice(-2).map((request) => request.method)).toEqual(["getInfo", "focusTab"]);
    } finally {
      timeout.mockRestore();
      registry.stop();
    }
  });

  test("reports early connection closure and clears the fault when the host answers again", async () => {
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

test("treats a missing controlled directory as a healthy disconnected provider", async () => {
  const directory = path.join(tmpdir(), `nodex-chrome-missing-${process.pid}-${Date.now()}`);
  const registry = new ChromeExtensionPipeRegistry({
    authority: TEST_CHROME_AUTHORITY,
    transport: makeTransport({ directory }),
  });
  expect(await registry.refresh()).toEqual({ instances: [], providerReady: false, revision: 0 });
});

test("only host failures reach diagnostics and clear when the host disappears", async () => {
  let present = true;
  const diagnostics: string[] = [];
  const registry = new ChromeExtensionPipeRegistry({
    authority: TEST_CHROME_AUTHORITY,
    onDiagnostic: ({ code }) => diagnostics.push(code),
    transport: {
      discover: async () => ({
        endpoints: ["other", "host"].map((name) => ({ path: name, identity: name })),
      }),
      withPeer: async (endpoint) => {
        if (endpoint === "host" && present)
          throw new ChromeExtensionPipeError("peer-rejected", "Signature changed");
        throw new ChromeExtensionPipeError("not-extension-host", "Host unavailable");
      },
    },
  });
  expect((await registry.refresh()).probeFailure).toBe(
    "The ChatGPT extension’s host doesn’t have the expected signature.",
  );
  present = false;
  expect((await registry.refresh()).probeFailure).toBeUndefined();
  expect(diagnostics).toEqual(["peer-rejected"]);
});
