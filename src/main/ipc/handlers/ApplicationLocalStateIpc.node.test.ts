import { assert, it } from "@effect/vitest";
import type { IpcMainInvokeEvent } from "electron";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vitest";
import type { RendererRenderFailure } from "../../../shared/diagnostics/render-failure";
import { testLayer } from "../../app/MainConfig";
import { CoreAuthority } from "../../core-runtime/CoreAuthority";
import { ProfilePersistedAtoms } from "../../local-store/ProfilePersistedAtoms";
import { subscribeToBackendLogs, type BackendLogEntry } from "../../logging/logger";
import { ElectronIpc } from "../../platform/electron/ElectronIpc";
import { makeTestElectronIpc } from "../../platform/electron/ElectronIpc.test-support";
import { WindowRuntime } from "../../window-runtime/WindowRuntime";
import { live } from "./ApplicationLocalStateIpc";

vi.mock("electron", () => ({ BrowserWindow: { fromWebContents: () => ({}) } }));

type Handler = (event: IpcMainInvokeEvent, input: unknown) => Effect.Effect<unknown, Error>;

const MINI_WINDOW = 7;

function from(id: number, url = "http://localhost:5173"): IpcMainInvokeEvent {
  const frame = { url };
  return {
    sender: { id, getType: () => "window", mainFrame: frame },
    senderFrame: frame,
  } as unknown as IpcMainInvokeEvent;
}

it.effect("logs a render failure from any app window, and only one it can bound", () => {
  const handlers = new Map<string, Handler>();
  const entries: BackendLogEntry[] = [];
  const dependencies = Layer.mergeAll(
    Layer.succeed(CoreAuthority, {
      identity: { libraryId: "personal" },
    } as CoreAuthority["Service"]),
    Layer.succeed(ProfilePersistedAtoms, {
      subscribe: () => () => undefined,
    } as unknown as ProfilePersistedAtoms["Service"]),
    testLayer({ rendererUrl: "http://localhost:5173" }),
    Layer.succeed(
      ElectronIpc,
      makeTestElectronIpc({
        handle: (channel, handler) => Effect.sync(() => handlers.set(channel, handler as Handler)),
        on: () => Effect.void,
      }),
    ),
    Layer.succeed(WindowRuntime, {
      has: () => false,
      hasAppRenderer: (id: number) => id === MINI_WINDOW,
    } as unknown as WindowRuntime["Service"]),
  );
  return Effect.gen(function* () {
    yield* Effect.acquireRelease(
      Effect.sync(() => subscribeToBackendLogs((entry) => entries.push(entry))),
      (unsubscribe) => Effect.sync(unsubscribe),
    );
    const report = handlers.get("diagnostics:render-failure")!;
    const failure: RendererRenderFailure = {
      contained: true,
      name: "TypeError",
      message: "Private words",
      stack: ["at Message (app://nodex/assets/index.js:1:2)"],
      components: ["at Message (app://nodex/assets/index.js:1:2)"],
    };

    assert.strictEqual((yield* Effect.result(report(from(8), failure)))._tag, "Failure");
    assert.strictEqual(
      (yield* Effect.result(report(from(MINI_WINDOW, "https://untrusted.example"), failure)))._tag,
      "Failure",
    );
    yield* report(from(MINI_WINDOW), { ...failure, message: "x".repeat(10_000) });
    yield* report(from(MINI_WINDOW), { ...failure, prompt: "Private words" });
    assert.deepEqual(entries, []);

    yield* report(from(MINI_WINDOW), failure);
    assert.strictEqual(entries.length, 1);
    // Crash reports take breadcrumbs from log entries without their `details`.
    const { details, ...shared } = entries[0]!;
    assert.include(shared, { level: "error", window: MINI_WINDOW });
    assert.notInclude(JSON.stringify(shared), "Private words");
    const { contained: _contained, ...expected } = failure;
    assert.deepEqual(details, expected);
  }).pipe(Effect.provide(live.pipe(Layer.provide(dependencies))), Effect.scoped);
});
