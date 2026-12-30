import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { expect, test } from "vite-plus/test";
import { requiredNativeExecutable } from "../../../../scripts/testing/native-artifacts";
import { ScopedCallbackRuntime, layer as callbacksLayer } from "../../app/ScopedCallbackRuntime";
import {
  WindowsDesktopTools,
  windowsDesktopToolsLayer,
} from "../../platform/node/WindowsDesktopTools";
import { createTestExtensionHost, TEST_CHROME_AUTHORITY } from "./chrome-test-fixture";
import { ChromeExtensionPipeRegistry } from "./ChromeExtensionPipeRegistry";
import { windowsChromeFileSecurity, WindowsChromeHostRejected } from "./WindowsChromeNativeHost";
import { createWindowsChromePipeTransport } from "./WindowsChromePipeTransport";
import { createWindowsChromeRegistration } from "./WindowsChromeRegistration";

const testOnWindows = test.skipIf(process.platform !== "win32");
const platform = () =>
  Layer.merge(
    windowsDesktopToolsLayer("win32", requiredNativeExecutable("core-server")),
    callbacksLayer,
  );

testOnWindows(
  "repairs and gives back a dangling registration shared by both Windows views",
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), "nodex-browser-registration-"));
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const native = yield* WindowsDesktopTools;
          const callbacks = yield* ScopedCallbackRuntime;
          const host = "com.nodex.test_" + randomUUID().replaceAll("-", "");
          const key = { browser: "chrome", view: "x64", host } as const;
          const previous = yield* native.writeRegistration(
            key,
            null,
            path.join(root, "previous.json"),
          );
          const registration = createWindowsChromeRegistration({
            statePath: path.join(root, "chrome-control", "windows"),
            host,
            browsers: ["chrome", "edge"],
            security: windowsChromeFileSecurity((file) =>
              callbacks.runPromise(native.inspectPath(file)),
            ),
            registry: {
              readRegistration: (key) => callbacks.runPromise(native.readRegistration(key)),
              writeRegistration: (key, expected, manifest) =>
                callbacks.runPromise(native.writeRegistration(key, expected, manifest)),
              restoreRegistration: (key, receipt) =>
                callbacks.runPromise(native.restoreRegistration(key, receipt)),
            },
          });
          const install = {
            prepare: async () => async () => {},
            verifyForeignHost: async () => {
              throw new Error("No trusted test publisher");
            },
          };
          try {
            const repaired = yield* Effect.promise(() => registration.reconcile(install));
            expect(repaired).toEqual({ status: "usable", canGiveBack: true });
            expect(yield* native.readRegistration(key)).not.toEqual(previous.installed);
          } finally {
            yield* Effect.promise(() => registration.reconcile(install, { kind: "disable" }));
            expect(yield* native.readRegistration(key)).toEqual(previous.installed);
            expect(yield* native.restoreRegistration(key, previous)).toBe(true);
            expect(yield* native.readRegistration({ ...key, browser: "edge" })).toBeNull();
          }
        }).pipe(Effect.scoped, Effect.provide(platform())),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

testOnWindows("connects a browser that opens after Nodex, for as long as it runs", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const native = yield* WindowsDesktopTools;
      const callbacks = yield* ScopedCallbackRuntime;
      const registry = new ChromeExtensionPipeRegistry({
        authority: TEST_CHROME_AUTHORITY,
        healthCheckIntervalMs: 100,
        // This process plays the browser's host.
        transport: createWindowsChromePipeTransport({
          callbacks,
          native,
          nativeHostPath: process.execPath,
          verifyHost: async () => {},
          verifyForeignHost: async () => {
            throw new WindowsChromeHostRejected("Not this test's host");
          },
        }),
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.stop()));
      yield* Effect.promise(async () => {
        registry.start();
        expect((await registry.refresh()).instances).toEqual([]);
        const browser = createTestExtensionHost();
        browser.listen(`\\\\.\\pipe\\codex-browser-use-${randomUUID()}`);
        try {
          await expect.poll(() => registry.snapshot().instances).toHaveLength(1);
        } finally {
          browser.close();
        }
        await expect.poll(() => registry.snapshot().instances).toEqual([]);
      });
    }).pipe(Effect.scoped, Effect.provide(platform())),
  );
});

testOnWindows("binds the outgoing pipe transport to the OS-reported server image", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const native = yield* WindowsDesktopTools;
      const callbacks = yield* ScopedCallbackRuntime;
      const prefix = "codex-browser-use-" + randomUUID();
      const listener = yield* native.listenPipe(prefix);
      const transport = (nativeHostPath: string, trustedImage?: string) =>
        createWindowsChromePipeTransport({
          callbacks,
          native,
          nativeHostPath,
          verifyHost: async () => {},
          verifyForeignHost: async (image) => {
            if (image.toLowerCase() !== trustedImage?.toLowerCase()) {
              throw new WindowsChromeHostRejected("Untrusted native host publisher");
            }
          },
        });
      const wrong = transport(process.execPath);
      const { endpoints } = yield* Effect.promise(() =>
        wrong.discover(AbortSignal.timeout(5000), null),
      );
      expect(endpoints.map((host) => host.path)).toContain(listener.endpoint);
      const accepted = yield* listener.accept.pipe(Effect.forkScoped);
      try {
        yield* Effect.promise(() =>
          expect(
            wrong.withPeer(listener.endpoint, AbortSignal.timeout(5000), async () => {
              throw new Error("Wrong peer received a request");
            }),
          ).rejects.toThrow("Untrusted native host publisher"),
        );
      } finally {
        const connection = yield* Fiber.join(accepted);
        connection.stream.destroy();
      }
      const expected = transport(process.execPath, requiredNativeExecutable("core-server"));
      const second = yield* listener.accept.pipe(Effect.forkScoped);
      yield* Effect.promise(() =>
        expected.withPeer(listener.endpoint, AbortSignal.timeout(5000), async () => true),
      );
      const connection = yield* Fiber.join(second);
      connection.stream.destroy();
    }).pipe(Effect.scoped, Effect.provide(platform())),
  );
});
