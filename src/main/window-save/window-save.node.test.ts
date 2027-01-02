import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { InboxApplication } from "../../host/inbox-application/InboxApplication";
import type { InboxSendInput } from "../../shared/inbox";
import type { LibraryFile } from "../../shared/library-files";
import type { MiniWindowSave } from "../../shared/mini";
import { readMarkdown } from "../../shared/nodex-markdown";
import { InboxSendInputSchema, MAX_INBOX_MESSAGE_BYTES } from "../../shared/schemas/inbox";
import type { AppshotWindowCapture } from "../composer-appshot-platform";
import { CoreAuthority } from "../core-runtime/CoreAuthority";
import {
  ComposerAppshotRuntime,
  ComposerAppshotRuntimeError,
} from "../host-runtime/ComposerAppshotRuntime";
import { activateMainLocale } from "../i18n/main-intl";
import { LibraryModule } from "../library-application/LibraryModule";
import { ApplicationSettings } from "../settings/ApplicationSettings";
import { makeWindowSave } from "./window-save";
import { windowSaveMessage } from "./window-save-message";
import type { WindowSaveRecord } from "./window-save-outbox";

vi.mock("electron", () => ({ desktopCapturer: {}, screen: {} }));

const PNG = new Uint8Array([137, 80, 78, 71]);
const target = {
  name: "Safari",
  bundleIdentifier: "com.apple.Safari",
  processIdentifier: 99,
  windowId: 42,
  windowTitle: "Release *notes*",
  bounds: { x: 0, y: 0, width: 800, height: 600 },
} as const;
const captured: AppshotWindowCapture = {
  picture: "saved",
  text: "Ship it\n- [ ] not a task",
  textOutcome: "read",
  textTruncated: false,
};

/** One computer: what its disk, Library and Inbox hold survives each run of Nodex on it. */
const makeComputer = async () => {
  const root = join(await mkdtemp(join(tmpdir(), "nodex-window-saves-")), "window-saves");
  const files = new Map<string, LibraryFile>();
  const blobs = new Map<string, { etag: string; bytes: number }>();
  const state = {
    capture: captured,
    /** The capture gives its picture, then breaks off before it answers. */
    captureBreaksOff: false,
    inFront: false,
    inboxDown: false,
    /** A send arrives, and its answer does not. */
    answerLost: false,
    /** While set, a send neither arrives nor fails. */
    inboxHeld: null as Deferred.Deferred<void> | null,
    suggestSavedWindows: false,
    lookups: 0,
    attempts: [] as InboxSendInput[],
    messages: new Map<string, InboxSendInput>(),
    shown: [] as Array<MiniWindowSave | null>,
  };
  const services = Layer.mergeAll(
    Layer.mock(ComposerAppshotRuntime, {
      findWindow: Effect.sync(() => {
        state.lookups += 1;
        return target;
      }),
      captureWindow: (_, path) =>
        Effect.promise(async () => {
          if (state.capture.picture === "saved") await writeFile(path, PNG);
          return state.capture;
        }).pipe(
          Effect.filterOrFail(
            () => !state.captureBreaksOff,
            () => new ComposerAppshotRuntimeError({ operation: "capture-window", cause: null }),
          ),
        ),
    }),
    Layer.mock(InboxApplication, {
      message: (pageId) =>
        state.messages.has(pageId)
          ? Effect.succeed({} as never)
          : Effect.fail(new Error("not found") as never),
      send: (input) =>
        Effect.gen(function* () {
          state.attempts.push(input);
          if (state.inboxDown) return yield* Effect.fail(new Error("Core is away") as never);
          if (state.inboxHeld) yield* Deferred.await(state.inboxHeld);
          // Core answers a repeat of what it holds, and refuses anything else under its identity.
          const held = state.messages.get(input.pageId);
          if (held && !isDeepStrictEqual(held, input))
            return yield* Effect.fail(new Error("Identity already used") as never);
          state.messages.set(input.pageId, input);
          if (state.answerLost) return yield* Effect.fail(new Error("No answer") as never);
          return {} as never;
        }),
      delete: ({ pageIds }) =>
        Effect.sync(() => pageIds.forEach((id) => state.messages.delete(id))) as never,
    }),
    Layer.succeed(CoreAuthority, {
      identity: { storeEpoch: "epoch" },
    } as CoreAuthority["Service"]),
    Layer.mock(ApplicationSettings, {
      snapshot: () =>
        Effect.sync(() => ({ inbox: { suggestSavedWindows: state.suggestSavedWindows } }) as never),
    }),
    Layer.mock(LibraryModule, {
      read: (_, { read }) => {
        const file = files.get((read as { file_id: string }).file_id);
        return Effect.succeed(
          (file
            ? { ok: true, value: { value: { kind: "file", value: file } } }
            : { ok: false, error: { code: "resource_not_found", message: "" } }) as never,
        );
      },
      prepareFileBlob: (_, id, __, bytes) =>
        Effect.promise(async () => {
          const { contentFingerprint } = await import("../platform/node/content-identity");
          blobs.set(id, { etag: contentFingerprint(bytes), bytes: bytes.byteLength });
          return { receipt_id: id } as never;
        }),
      apply: (_, { operation }) =>
        Effect.sync(() => {
          const { change } = operation as { change: Record<string, string> };
          const fileId = change.file_id!;
          if (change.kind === "trash") {
            files.set(fileId, { ...files.get(fileId)!, lifecycle: "trashed" } as LibraryFile);
            return {} as never;
          }
          const blob = blobs.get(change.prepared_blob_receipt_id!)!;
          files.set(fileId, {
            file_id: fileId,
            lifecycle: "live",
            mime_type: change.mime_type,
            blob_etag: blob.etag,
            byte_length: blob.bytes,
            revision: 1,
          } as unknown as LibraryFile);
          return {} as never;
        }),
    }),
  );
  /** Starts Nodex, and quits it once `use` is done. */
  const run = <A, E>(
    use: (saves: Effect.Success<ReturnType<typeof makeWindowSave>>) => Effect.Effect<A, E>,
  ) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      let current: MiniWindowSave | null = null;
      const saves = yield* makeWindowSave({
        outboxRoot: root,
        platform: {
          nodexInFront: () => state.inFront,
          thumbnail: () => "data:image/png;base64,",
          requestPermission: async () => undefined,
        },
        notices: {
          current: () => current,
          present: (save) => {
            current = save;
            state.shown.push(save);
          },
        },
      }).pipe(Effect.provide(services), Scope.provide(scope));
      const result = yield* use(saves);
      yield* Scope.close(scope, Exit.void);
      return result;
    });
  return {
    state,
    files,
    run,
    kinds: () => state.shown.map((save) => save?.kind ?? null),
    kept: () => readdir(root).catch(() => [] as string[]),
  };
};

const settled = (check: () => void | Promise<void>) => Effect.promise(() => vi.waitFor(check));

afterEach(() => vi.restoreAllMocks());

it.effect("saves the window in front as one message only its owner decides about", () =>
  Effect.gen(function* () {
    const computer = yield* Effect.promise(makeComputer);
    const { state, files } = computer;
    yield* computer.run((saves) =>
      Effect.gen(function* () {
        yield* saves.save;
        const [message] = state.messages.values();
        if (!message) throw new Error("Expected a message");
        assert.deepEqual(computer.kinds(), ["saving", "saved"]);
        assert.isTrue(InboxSendInputSchema.safeParse(message).success);
        assert.deepInclude(message, {
          scope: { kind: "library" },
          title: "Release *notes*",
          requireConfirmation: true,
          suggestOnRequest: true,
        });
        const [fileId] = files.keys();
        assert.strictEqual(message.body.split("\n")[0], `![](nodex://files/${fileId})`);
        assert.deepEqual(yield* Effect.promise(computer.kept), []);

        // The way back leaves neither the message nor its picture in use.
        yield* saves.act("another save", "undo");
        assert.strictEqual(state.messages.size, 1);
        yield* saves.act(state.shown.at(-1)!.id, "undo");
        assert.strictEqual(state.messages.size, 0);
        assert.deepEqual(
          [...files.values()].map((file) => file.lifecycle),
          ["trashed"],
        );
        assert.isNull(state.shown.at(-1));

        state.suggestSavedWindows = true;
        yield* saves.save;
        assert.notProperty([...state.messages.values()][0], "suggestOnRequest");
      }),
    );
  }),
);

it.effect("keeps a window the Inbox could not take, and sends the same message later", () =>
  Effect.gen(function* () {
    const computer = yield* Effect.promise(makeComputer);
    const { state } = computer;
    state.inboxDown = true;
    yield* computer.run((saves) =>
      Effect.gen(function* () {
        yield* saves.save;
        assert.deepEqual(computer.kinds(), ["saving", "kept"]);
        yield* TestClock.adjust("15 seconds");
        yield* settled(() => expect(state.attempts).toHaveLength(2));
        // Nothing the person was told has changed.
        assert.deepEqual(computer.kinds().slice(-1), ["kept"]);
      }),
    );
    assert.lengthOf(yield* Effect.promise(computer.kept), 1);

    state.inboxDown = false;
    const looked = state.lookups;
    yield* computer.run(() =>
      settled(async () => {
        expect(state.messages.size).toBe(1);
        expect(await computer.kept()).toEqual([]);
      }),
    );
    assert.strictEqual(new Set(state.attempts.map((input) => input.operationId)).size, 1);
    assert.strictEqual(new Set(state.attempts.map((input) => input.pageId)).size, 1);
    assert.strictEqual(computer.files.size, 1);
    // Recovery reads what was kept and never looks at another app.
    assert.strictEqual(state.lookups, looked);
  }),
);

it.effect("finishes a save whose answer was lost, in whatever language Nodex speaks by then", () =>
  Effect.gen(function* () {
    const computer = yield* Effect.promise(makeComputer);
    const { state } = computer;
    state.answerLost = true;
    yield* computer.run((saves) => saves.save);
    assert.deepEqual(computer.kinds(), ["saving", "kept"]);

    state.answerLost = false;
    yield* Effect.acquireRelease(
      Effect.promise(() => activateMainLocale("zh-CN")),
      () => Effect.promise(() => activateMainLocale("en-US")),
    );
    yield* computer.run(() => settled(async () => expect(await computer.kept()).toEqual([])));
    assert.lengthOf(state.attempts, 2);
    assert.strictEqual(state.messages.size, 1);
  }).pipe(Effect.scoped),
);

it.effect("stops holding the person's attention while an Inbox takes its time", () =>
  Effect.gen(function* () {
    const computer = yield* Effect.promise(makeComputer);
    const { state } = computer;
    const held = yield* Deferred.make<void>();
    state.inboxHeld = held;
    yield* computer.run((saves) =>
      Effect.gen(function* () {
        const first = yield* Effect.forkChild(saves.save, { startImmediately: true });
        yield* settled(() => expect(state.attempts).toHaveLength(1));
        assert.deepEqual(computer.kinds(), ["saving"]);
        yield* TestClock.adjust("6 seconds");
        assert.deepEqual(computer.kinds(), ["saving", "kept"]);

        // Asking again joins the send already on its way.
        const again = yield* Effect.forkChild(saves.act(state.shown.at(-1)!.id, "retry"), {
          startImmediately: true,
        });
        yield* Deferred.succeed(held, undefined);
        yield* Fiber.join(first);
        yield* Fiber.join(again);
        assert.deepEqual(computer.kinds(), ["saving", "kept", "saving", "saved"]);
        assert.lengthOf(state.attempts, 1);
        assert.deepEqual(yield* Effect.promise(computer.kept), []);
      }),
    );
  }),
);

it.effect("says what is missing, and saves whatever the window did give", () =>
  Effect.gen(function* () {
    const computer = yield* Effect.promise(makeComputer);
    const { state } = computer;
    yield* computer.run((saves) =>
      Effect.gen(function* () {
        state.inFront = true;
        yield* saves.save;
        assert.deepInclude(state.shown.at(-1), { kind: "failed", reason: "nodex-in-front" });
        assert.strictEqual(state.lookups, 0);
        state.inFront = false;

        const nothing = { text: "", textTruncated: false } as const;
        state.capture = { ...nothing, picture: "permission", textOutcome: "permission" };
        yield* saves.save;
        assert.deepInclude(state.shown.at(-1), {
          kind: "needs-permission",
          permission: "screen-recording",
        });
        state.capture = { ...nothing, picture: "failed", textOutcome: "unreadable" };
        yield* saves.save;
        assert.deepInclude(state.shown.at(-1), { kind: "failed", reason: "unreadable" });
        assert.strictEqual(state.messages.size, 0);
        assert.deepEqual(yield* Effect.promise(computer.kept), []);

        state.capture = { ...nothing, picture: "saved", textOutcome: "permission" };
        yield* saves.save;
        assert.deepInclude(state.shown.at(-1), {
          kind: "saved",
          missing: { part: "text", permission: "accessibility" },
        });
        state.capture = { ...captured, picture: "permission" };
        yield* saves.save;
        assert.deepInclude(state.shown.at(-1), {
          kind: "saved",
          missing: { part: "picture", permission: "screen-recording" },
        });
        assert.strictEqual(state.messages.size, 2);

        // A window whose text broke the capture still has its picture.
        state.capture = captured;
        state.captureBreaksOff = true;
        yield* saves.save;
        assert.deepInclude(state.shown.at(-1), {
          kind: "saved",
          missing: { part: "text", permission: null },
        });
        assert.strictEqual(state.messages.size, 3);
      }),
    );
  }),
);

describe("a saved window's message", () => {
  const record: WindowSaveRecord = {
    version: 1,
    id: "0190a7a0-0000-7000-8000-000000000000",
    pageId: "0190a7a0-0000-7000-8000-000000000001",
    documentId: "0190a7a0-0000-7000-8000-000000000002",
    capturedAt: new Date(2027, 0, 2, 9, 5).getTime(),
    appName: "Safari",
    windowTitle: "Release *notes*",
    hasPicture: true,
    text: "",
    textTruncated: false,
    suggestOnRequest: true,
    message: null,
  };
  const labels = { text: "Window text", shortenedText: "Window text, shortened" };

  test("names its source and keeps every character of the window literal", () => {
    const text =
      "# Not a heading\n```\n:::toggle[x]\n</details> @someone <b>\n  indented 中文\n```";
    const { body } = windowSaveMessage({ ...record, text: `\r\n${text}\u0000\n` }, "shot", labels);
    const [picture, source, fold, ...rest] = readMarkdown(body);
    expect(rest).toEqual([]);
    expect(picture).toMatchObject({ type: "image" });
    expect(source).toMatchObject({
      type: "paragraph",
      content: [
        { text: "Release *notes*", styles: { bold: true } },
        { text: " · Safari · " },
        {
          type: "dateMention",
          props: { start: expect.stringMatching(/^2027-01-02T09:05:00/u) },
        },
      ],
    });
    expect(fold).toMatchObject({
      type: "toggleListItem",
      content: [{ text: "Window text" }],
      children: [{ type: "codeBlock", content: [{ text }] }],
    });
  });

  test("fits an Inbox message however many lines the window had", () => {
    const text = "中\n".repeat(40_000);
    const { body } = windowSaveMessage({ ...record, text }, "shot", labels);
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(MAX_INBOX_MESSAGE_BYTES);
    expect(Buffer.byteLength(body)).toBeGreaterThan(MAX_INBOX_MESSAGE_BYTES * 0.9);
    expect(body).toContain("Window text, shortened");
    expect(body).not.toContain("\uFFFD");
  });
});
