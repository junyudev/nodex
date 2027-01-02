import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import type { DesktopCapturerSource } from "electron";
import type { ComposerAppshotPlatform } from "../composer-appshot-platform";
import { ComposerAppshotRuntime, liveWithPlatform } from "./ComposerAppshotRuntime";

vi.mock("electron", () => ({
  desktopCapturer: { getSources: async () => [] },
  screen: { getDisplayMatching: () => ({ scaleFactor: 1 }) },
}));

const externalTarget = {
  name: "Safari",
  bundleIdentifier: "com.apple.Safari",
  processIdentifier: 99,
  windowId: 42,
  windowTitle: "Nodex",
  bounds: { x: 10, y: 20, width: 800, height: 600 },
} as const;

const fakeImage = (dataUrl: string, empty = false) => ({
  isEmpty: () => empty,
  resize: () => fakeImage(dataUrl, empty),
  toDataURL: () => dataUrl,
});

const fakeSource = (): DesktopCapturerSource =>
  ({
    id: "window:42:0",
    name: "Nodex",
    thumbnail: fakeImage("data:image/png;base64,d2luZG93"),
    appIcon: fakeImage("data:image/png;base64,aWNvbg=="),
    display_id: "",
  }) as unknown as DesktopCapturerSource;

const makePlatform = (
  overrides: Partial<ComposerAppshotPlatform> = {},
): ComposerAppshotPlatform => {
  let id = 0;
  return {
    platform: "darwin",
    processIdentifier: 7,
    helperAvailable: () => true,
    findWindowBehind: async () => externalTarget,
    readWindowContent: async () => 'Window: "Nodex", App: Safari\nAXWindow',
    captureWindow: async () => ({
      picture: "saved",
      text: "",
      textOutcome: "read",
      textTruncated: false,
    }),
    listWindowSources: async () => [fakeSource()],
    displayScaleFactor: () => 2,
    createId: () => `id-${++id}`,
    ...overrides,
  };
};

it.effect("reads a window's content only when it is captured", () =>
  Effect.gen(function* () {
    let title = "Draft";
    const contentReads: number[] = [];
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(
      liveWithPlatform(
        makePlatform({
          findWindowBehind: async () => ({ ...externalTarget, windowTitle: title }),
          readWindowContent: async (target) => {
            contentReads.push(target.windowId);
            return `Window: "${title}", App: Safari\nAXWindow`;
          },
        }),
      ),
      scope,
    );
    const appshots = Context.get(context, ComposerAppshotRuntime);

    const first = yield* appshots.readTarget;
    const second = yield* appshots.readTarget;
    assert.strictEqual(first.target?.windowTitle, "Draft");
    assert.strictEqual(second.target?.id, first.target?.id);
    assert.deepEqual(contentReads, []);

    title = "Final";
    const capture = yield* appshots.capture(first.target?.id ?? "");
    assert.deepEqual(contentReads, [42]);
    assert.strictEqual(capture.windowTitle, "Final");
    assert.include(capture.axTree, "AXWindow");
    yield* Scope.close(scope, Exit.void);
  }),
);

it.effect("fails closed when the native capability is unavailable", () =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(
      liveWithPlatform(makePlatform({ platform: "linux" })),
      scope,
    );
    const appshots = Context.get(context, ComposerAppshotRuntime);
    assert.deepEqual(yield* appshots.readTarget, { available: false, target: null });
    const capture = yield* Effect.result(appshots.capture("id-1"));
    assert.isTrue(Result.isFailure(capture));
    if (Result.isFailure(capture)) assert.strictEqual(capture.failure.operation, "capture");
    yield* Scope.close(scope, Exit.void);
  }),
);
