import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { unsupportedWindowsDesktopTools } from "../../platform/node/WindowsDesktopTools";
import {
  BrowserUseNativePipeFrameDecoder,
  encodeBrowserUseNativePipeFrame,
} from "../native-pipe-framing";
import { ChromeExtensionPipeRegistry } from "./ChromeExtensionPipeRegistry";
import { WindowsChromeHostRejected } from "./WindowsChromeNativeHost";
import { createWindowsChromePipeTransport } from "./WindowsChromePipeTransport";
import { TEST_CHROME_EXTENSION_IDS, TEST_CHROME_AUTHORITY } from "./chrome-test-fixture";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-browser-pipes-"));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

test("discovers a trusted foreign host and focuses the exact instance on the same authenticated pipe", async () => {
  const good = "\\\\.\\pipe\\codex-browser-use-good";
  const wrongPeer = "\\\\.\\pipe\\codex-browser-use-wrong";
  const wrongExtension = "\\\\.\\pipe\\codex-browser-use-unlisted";
  const ownPath = path.join(root, "own-extension-host.exe");
  const trustedPath = path.join(root, "trusted-extension-host.exe");
  const untrustedPath = path.join(root, "untrusted-extension-host.exe");
  await Promise.all([trustedPath, untrustedPath].map((file) => fs.writeFile(file, "image")));
  const writes: Array<{ endpoint: string; connection: number; method: string }> = [];
  let listed = [good, wrongPeer, wrongExtension, "\\\\.\\pipe\\other"];
  let connections = 0;
  let currentInstance = "exact";
  const windows = createWindowsChromePipeTransport({
    callbacks: { runPromise: Effect.runPromise, fork: () => null },
    nativeHostPath: ownPath,
    verifyHost: async () => {},
    verifyForeignHost: async (image) => {
      if (image !== trustedPath) throw new WindowsChromeHostRejected("Untrusted publisher");
    },
    native: {
      ...unsupportedWindowsDesktopTools,
      enumeratePipes: (prefix) =>
        Effect.sync(() => {
          expect(prefix).toBe("codex-browser-use");
          return {
            names: listed,
            truncated: false,
          };
        }),
      connectPipe: (endpoint) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const connection = ++connections;
            const decoder = new BrowserUseNativePipeFrameDecoder();
            const stream = new Duplex({
              read() {},
              write(chunk: Buffer, _encoding, done) {
                for (const frame of decoder.push(chunk)) {
                  const { id, method } = JSON.parse(frame) as { id: number; method: string };
                  writes.push({ endpoint, connection, method });
                  this.push(
                    encodeBrowserUseNativePipeFrame(
                      JSON.stringify({
                        jsonrpc: "2.0",
                        id,
                        result: {
                          type: "extension",
                          family: "chrome",
                          metadata: {
                            extensionId:
                              endpoint === wrongExtension
                                ? "a".repeat(32)
                                : TEST_CHROME_EXTENSION_IDS[0],
                            extensionInstanceId: currentInstance,
                          },
                        },
                      }),
                    ),
                  );
                }
                done();
              },
            });
            return {
              stream,
              peer: {
                pid: connection,
                creationTime: String(connection),
                imagePath: endpoint === wrongPeer ? untrustedPath : trustedPath,
              },
            };
          }),
          ({ stream }) =>
            Effect.sync(() => {
              stream.destroy();
            }),
        ),
    },
  });
  const registry = new ChromeExtensionPipeRegistry({
    authority: {
      ...TEST_CHROME_AUTHORITY,
      families: TEST_CHROME_AUTHORITY.families.map((family) => ({
        ...family,
        windows: {
          processNames: ["chrome.exe"],
          registrationBrowser: "chrome",
          userDataDirectorySegments: ["Chrome"],
        },
      })),
    },
    transport: windows,
  });
  try {
    expect(
      (await registry.start()).instances.map(({ extensionInstanceId }) => extensionInstanceId),
    ).toEqual(["exact"]);
    expect(writes.some(({ endpoint }) => endpoint === wrongPeer)).toBe(false);
    const focus = { extensionInstanceId: "exact", sessionId: "session", tabId: "42" };
    await registry.focusPresentation(focus);
    expect(writes.slice(-2)).toEqual([
      { endpoint: good, connection: connections, method: "getInfo" },
      { endpoint: good, connection: connections, method: "focusTab" },
    ]);
    currentInstance = "changed";
    await expect(registry.focusPresentation(focus)).rejects.toThrow("instance changed");
    expect(writes.at(-1)?.method).toBe("getInfo");

    listed = [wrongPeer];
    const before = connections;
    const disconnected = await registry.refresh();
    expect(disconnected.providerReady).toBe(false);
    expect(disconnected.probeFailure).toBeUndefined();
    expect(connections).toBe(before);
    listed = [];
    await registry.refresh();
    listed = [wrongPeer];
    expect((await registry.refresh()).probeFailure).toBeUndefined();
    expect(connections).toBe(before + 1);
  } finally {
    registry.stop();
  }
});

test("reuses positive image verification until the path, size, or modification time changes", async () => {
  const original = path.join(root, "original.exe");
  const second = path.join(root, "second.exe");
  const ownImage = path.join(root, "local.exe");
  const verifyHost = vi.fn(async () => {});
  const verifyForeignHost = vi.fn(async (_image: string) => {});
  let imagePath = original;
  const transport = createWindowsChromePipeTransport({
    callbacks: { runPromise: Effect.runPromise, fork: () => null },
    nativeHostPath: ownImage,
    verifyHost,
    verifyForeignHost,
    native: {
      ...unsupportedWindowsDesktopTools,
      connectPipe: () =>
        Effect.acquireRelease(
          Effect.sync(() => ({
            stream: new Duplex(),
            peer: { pid: 1, creationTime: "1", imagePath },
          })),
          ({ stream }) => Effect.sync(() => void stream.destroy()),
        ),
    },
  });
  const access = () =>
    transport.withPeer("endpoint", new AbortController().signal, async () => true);
  const timestamp = new Date("2026-01-01T00:00:00Z");
  for (const file of [original, second]) {
    await fs.writeFile(file, "image");
    await fs.utimes(file, timestamp, timestamp);
  }
  await access();
  await access();
  expect(verifyForeignHost.mock.calls).toEqual([[original, expect.any(AbortSignal)]]);

  imagePath = second;
  await access();
  imagePath = original;
  await access();
  expect(verifyForeignHost).toHaveBeenCalledTimes(2);

  await fs.writeFile(original, "bigger image");
  await fs.utimes(original, timestamp, timestamp);
  await access();
  await access();
  expect(verifyForeignHost).toHaveBeenCalledTimes(3);

  await fs.utimes(original, timestamp, new Date("2026-01-02T00:00:00Z"));
  verifyForeignHost.mockRejectedValueOnce(new Error("Verification service unavailable"));
  await expect(access()).rejects.toThrow("Verification service unavailable");
  await expect(access()).resolves.toBe(true);
  expect(verifyForeignHost).toHaveBeenCalledTimes(5);

  await fs.writeFile(ownImage, "local image");
  imagePath = ownImage;
  await access();
  await access();
  expect(verifyHost).toHaveBeenCalledOnce();
  expect(verifyForeignHost).toHaveBeenCalledTimes(5);
});
