import { it } from "@effect/vitest";
import { expect, test } from "vite-plus/test";
import * as Effect from "effect/Effect";
import { MainConfig, testLayer } from "../app/MainConfig";
import { hostCapabilities } from "../../shared/host-capabilities";

test.each(["x64", "arm64"])("Windows %s exposes only supported native integrations", (arch) => {
  const capabilities = hostCapabilities("win32", arch);
  expect(capabilities).toEqual({
    backgroundService: false,
    backgroundAgents: false,
    autoUpdate: arch === "x64",
    browserControl: false,
    browserProfileImport: false,
    computerControl: false,
    nativePip: false,
    appshot: false,
    deviceCheck: false,
    nativeClipboard: false,
    nativeNotificationAuthorization: false,
    dictationBackend: "windows",
    openCode: true,
  });
  expect(Object.isFrozen(capabilities)).toBe(true);
});
it.effect("capabilities follow the supplied bootstrap snapshot", () =>
  Effect.gen(function* () {
    const config = yield* MainConfig;
    expect(config.capabilities.dictationBackend).toBe("windows");
    expect(hostCapabilities("darwin", "arm64").deviceCheck).toBe(true);
    expect(hostCapabilities("darwin", "x64").deviceCheck).toBe(false);
  }).pipe(Effect.provide(testLayer({ platform: "win32", arch: "arm64" }))),
);

test("unsupported Windows architectures cannot acquire app updates", () => {
  expect(hostCapabilities("win32", "ia32").autoUpdate).toBe(false);
});

test("Windows can expose Browser control independently of Computer Use and PiP", () => {
  expect(hostCapabilities("win32", "arm64", { browserReady: true })).toMatchObject({
    browserControl: true,
    computerControl: false,
    nativePip: false,
  });
});

test("gates Windows Computer Use independently of Browser and native PiP", () => {
  expect(hostCapabilities("win32", "x64", { computerUseReady: true })).toMatchObject({
    browserControl: false,
    computerControl: true,
    nativePip: false,
  });
});
