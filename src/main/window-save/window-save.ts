import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { InboxApplication } from "../../host/inbox-application/InboxApplication";
import type { MiniWindowSave, MiniWindowSaveAction, WindowSavePermission } from "../../shared/mini";
import { OPERATION_IDENTITY_WINDOW_MS } from "../../shared/operation-identity";
import { createUuidV7 } from "../../shared/uuid-v7";
import {
  createComposerAppshotImageName,
  type AppshotWindowCapture,
} from "../composer-appshot-platform";
import { CoreAuthority } from "../core-runtime/CoreAuthority";
import { createStableOperationId } from "../core-runtime/operation-identity";
import { ComposerAppshotRuntime } from "../host-runtime/ComposerAppshotRuntime";
import { getMainIntl } from "../i18n/main-intl";
import { makeLibraryUploads } from "../library-application/LibraryUploads";
import { ApplicationSettings } from "../settings/ApplicationSettings";
import { windowSaveMessage, windowSaveTitle } from "./window-save-message";
import { WindowSaveOutbox, type WindowSaveRecord } from "./window-save-outbox";

const UPLOAD_PURPOSE = "inbox.window-save";
/** How long a window that could not reach the Inbox waits before each new try. */
const RETRY_DELAYS = ["15 seconds", "1 minute", "5 minutes", "30 minutes"] as const;
/** How long the person watches a save go on before hearing that it is safe and can take its time. */
const PATIENCE = "6 seconds";
const PICTURE_ONLY: AppshotWindowCapture = {
  picture: "saved",
  text: "",
  textOutcome: "unreadable",
  textTruncated: false,
};

export class WindowSaveError extends Schema.TaggedError<WindowSaveError>()("WindowSaveError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {}

/** What saving a window needs from Electron and macOS, apart from the capture itself. */
export interface WindowSavePlatform {
  /** A Nodex window, rather than Mini over another app, has the person's attention. */
  readonly nodexInFront: () => boolean;
  /** A small data URL of a PNG, or null when it cannot be read. */
  readonly thumbnail: (picture: Uint8Array) => string | null;
  /** Lets macOS list Nodex for the permission, then shows where the person grants it. */
  readonly requestPermission: (permission: WindowSavePermission) => Promise<void>;
}

interface WaitingWindow {
  record: WindowSaveRecord;
  readonly kept: boolean;
  tries: number;
}

/** How a window save stands, wherever the person can see it. */
export interface WindowSaveNotices {
  readonly current: () => MiniWindowSave | null;
  readonly present: (save: MiniWindowSave | null) => void;
}

/**
 * Saves the window in front of the person to the Library Inbox. Only `save` finds, pictures and
 * reads a window; between requests nothing looks at other apps.
 */
export const makeWindowSave = Effect.fn("WindowSave.make")(function* (options: {
  readonly outboxRoot: string;
  readonly platform: WindowSavePlatform;
  readonly notices: WindowSaveNotices;
}) {
  const appshots = yield* ComposerAppshotRuntime;
  const inbox = yield* InboxApplication;
  const authority = yield* CoreAuthority;
  const settings = yield* ApplicationSettings;
  const uploads = yield* makeLibraryUploads;
  const { notices, platform } = options;
  const outbox = new WindowSaveOutbox(options.outboxRoot);
  const attempt = <A>(operation: string, run: () => Promise<A>) =>
    Effect.tryPromise({ try: run, catch: (cause) => new WindowSaveError({ operation, cause }) });

  const capturing = new Set<string>();
  /** Captured windows whose message is not confirmed yet, and how often each was tried. */
  const waiting = new Map<string, WaitingWindow>();
  let undoable: { id: string; pageId: string; fileId: string | null } | null = null;
  const deliveries = yield* FiberMap.make<string>();
  // One at a time, so a retry by hand never races the one already on its way.
  const lane = yield* Semaphore.make(1);

  const present = (save: MiniWindowSave) => Effect.sync(() => notices.present(save));
  const isShown = (id: string) => notices.current()?.id === id;

  const isInInbox = (pageId: string) =>
    inbox.message(pageId).pipe(
      Effect.as(true),
      Effect.catch(() => Effect.succeed(false)),
    );

  const keep = (record: WindowSaveRecord) =>
    attempt("keep", () => outbox.keep(record)).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logWarning("Could not keep a captured window", error).pipe(Effect.as(false)),
      ),
    );

  const compose = (record: WindowSaveRecord, fileId: string | null) => {
    const intl = getMainIntl();
    return {
      fileId,
      ...windowSaveMessage(record, fileId, {
        text: intl.formatMessage({
          id: "main.windowSave.windowText",
          defaultMessage: "Window text",
          description: "Title of the folded text read from another app's window",
        }),
        shortenedText: intl.formatMessage({
          id: "main.windowSave.windowTextShortened",
          defaultMessage: "Window text, shortened",
          description: "Title of the folded text when the window held more than a message keeps",
        }),
      }),
    };
  };

  /** Puts a captured window into the Inbox. Every step names the same records when it runs again. */
  const send = Effect.fn("WindowSave.send")(function* (
    entry: WaitingWindow,
    picture: Uint8Array | null,
  ) {
    // Asked on every try: a Library restored since the last one may not hold the picture.
    const fileId = picture
      ? yield* uploads.save(UPLOAD_PURPOSE, {
          name: createComposerAppshotImageName(entry.record.appName, entry.record.capturedAt),
          mimeType: "image/png",
          bytes: picture,
        })
      : null;
    let { message } = entry.record;
    if (!message) {
      message = compose(entry.record, fileId);
      entry.record = { ...entry.record, message };
      if (entry.kept) yield* keep(entry.record);
    }
    const { record } = entry;
    const now = yield* Clock.currentTimeMillis;
    // Core tells a repeated send from a new one for a week. Past it, look before sending again.
    const expired = now - record.capturedAt > OPERATION_IDENTITY_WINDOW_MS / 2;
    if (expired && (yield* isInInbox(record.pageId))) return message.fileId;
    const issuedAt = expired ? now : record.capturedAt;
    yield* inbox.send({
      operationId: createStableOperationId(UPLOAD_PURPOSE, issuedAt, record.id),
      pageId: record.pageId,
      documentId: record.documentId,
      issuedAt,
      storeEpoch: authority.identity.storeEpoch,
      scope: { kind: "library" },
      title: message.title,
      body: message.body,
      // Saving something to remember never asks for work to start.
      requireConfirmation: true,
      ...(record.suggestOnRequest ? { suggestOnRequest: true } : {}),
    });
    return message.fileId;
  });

  type Missing = Extract<MiniWindowSave, { kind: "saved" }>["missing"];
  const deliver = (id: string, missing: Missing = null): Effect.Effect<void> =>
    Effect.gen(function* () {
      const entry = waiting.get(id);
      if (!entry) return;
      const { record } = entry;
      const title = windowSaveTitle(record);
      let thumbnail: string | null = null;
      const presentKept = () => notices.present({ kind: "kept", id, title, picture: thumbnail });
      const attempted = Effect.gen(function* () {
        // The try that held the lane before this one may have saved it.
        if (!waiting.has(id)) return;
        const picture = record.hasPicture
          ? yield* attempt("read-picture", () => outbox.readPicture(id))
          : null;
        thumbnail = picture ? platform.thumbnail(picture) : null;
        const fileId = yield* send(entry, picture);
        waiting.delete(id);
        // A window that arrives later, after its news left the screen, is simply in the Inbox.
        if (isShown(id)) {
          undoable = { id, pageId: record.pageId, fileId };
          notices.present({ kind: "saved", id, title, picture: thumbnail, missing });
        }
        yield* attempt("forget", () => outbox.remove(id)).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Could not clear a saved window from its outbox", error),
          ),
        );
      }).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            yield* Effect.logWarning("Could not save a captured window to the Inbox", error);
            // The first failure is news. Later ones change nothing the person was told.
            if (isShown(id) || (entry.tries === 0 && notices.current() === null)) {
              if (entry.kept) presentKept();
              else notices.present({ kind: "failed", id, reason: "not-kept" });
            }
            yield* retryLater(id, missing);
          }),
        ),
        lane.withPermit,
      );
      // A Core that is away holds a send until it returns, rather than failing it.
      const reassured = Effect.sleep(PATIENCE).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (entry.kept && isShown(id) && notices.current()?.kind === "saving") presentKept();
          }),
        ),
        Effect.andThen(Effect.never),
      );
      yield* Effect.raceFirst(attempted, reassured);
    });

  const retryLater = (id: string, missing: Missing): Effect.Effect<void> =>
    Effect.gen(function* () {
      const entry = waiting.get(id);
      if (!entry) return;
      const delay = RETRY_DELAYS[Math.min(entry.tries, RETRY_DELAYS.length - 1)]!;
      entry.tries += 1;
      yield* FiberMap.run(
        deliveries,
        `retry:${id}:${entry.tries}`,
        Effect.sleep(delay).pipe(Effect.andThen(deliver(id, missing))),
      );
    });

  const capture = Effect.fn("WindowSave.capture")(function* (
    id: string,
    target: NonNullable<Effect.Success<typeof appshots.findWindow>>,
  ) {
    yield* present({ kind: "saving", id, appName: target.name });
    const picturePath = yield* attempt("begin", () => outbox.begin(id)).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not make room for a captured window", error).pipe(Effect.as(null)),
      ),
    );
    if (picturePath === null) return yield* present({ kind: "failed", id, reason: "not-kept" });
    const capturedAt = yield* Clock.currentTimeMillis;
    const window = yield* appshots.captureWindow(target, picturePath).pipe(
      // The picture is on disk before the text is read through, and outlives a reading that fails.
      Effect.catch((error) =>
        attempt("find-picture", () => outbox.hasPicture(id)).pipe(
          Effect.flatMap((found) => (found ? Effect.succeed(PICTURE_ONLY) : Effect.fail(error))),
        ),
      ),
    );
    const hasPicture = window.picture === "saved";
    const hasText = window.text.trim().length > 0;
    const missing: Missing = !hasPicture
      ? {
          part: "picture",
          permission: window.picture === "permission" ? "screen-recording" : null,
        }
      : !hasText
        ? {
            part: "text",
            permission: window.textOutcome === "permission" ? "accessibility" : null,
          }
        : null;
    if (!hasPicture && !hasText) {
      yield* attempt("forget", () => outbox.remove(id)).pipe(Effect.ignore);
      const permission =
        missing?.permission ?? (window.textOutcome === "permission" ? "accessibility" : null);
      return yield* present(
        permission
          ? { kind: "needs-permission", id, permission }
          : { kind: "failed", id, reason: "unreadable" },
      );
    }
    const record: WindowSaveRecord = {
      version: 1,
      id,
      pageId: createUuidV7(),
      documentId: createUuidV7(),
      capturedAt,
      appName: target.name,
      windowTitle: target.windowTitle,
      hasPicture,
      text: window.text,
      textTruncated: window.textTruncated,
      suggestOnRequest: yield* settings.snapshot().pipe(
        Effect.map((snapshot) => !snapshot.inbox.suggestSavedWindows),
        Effect.catch(() => Effect.succeed(true)),
      ),
      message: null,
    };
    // A disk that refuses the copy must not stop the save: it can still reach the Inbox now.
    const kept = yield* keep(record);
    waiting.set(id, { record, kept, tries: 0 });
    yield* deliver(id, missing);
  });

  const save = Effect.gen(function* () {
    const id = createUuidV7();
    if (platform.nodexInFront())
      return yield* present({ kind: "failed", id, reason: "nodex-in-front" });
    const target = yield* appshots.findWindow;
    if (!target) return yield* present({ kind: "failed", id, reason: "no-window" });
    const key = `${target.processIdentifier}:${target.windowId}`;
    // The same press again while this window is being captured adds nothing.
    if (capturing.has(key)) return;
    capturing.add(key);
    yield* capture(id, target).pipe(
      Effect.ensuring(Effect.sync(() => capturing.delete(key))),
      Effect.catch((error) =>
        Effect.logWarning("Could not capture a window", error).pipe(
          Effect.andThen(present({ kind: "failed", id, reason: "unreadable" })),
        ),
      ),
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not find a window to save", error).pipe(
        Effect.andThen(present({ kind: "failed", id: createUuidV7(), reason: "no-window" })),
      ),
    ),
  );

  const undo = Effect.fn("WindowSave.undo")(function* (saved: NonNullable<typeof undoable>) {
    yield* inbox.delete({ pageIds: [saved.pageId] });
    if (saved.fileId) yield* uploads.trash(saved.fileId);
  });

  const act = (id: string, action: MiniWindowSaveAction) =>
    Effect.gen(function* () {
      const shown = notices.current();
      if (shown?.id !== id) return;
      switch (action) {
        case "dismiss":
          return notices.present(null);
        case "allow": {
          const permission =
            shown.kind === "needs-permission"
              ? shown.permission
              : shown.kind === "saved"
                ? (shown.missing?.permission ?? null)
                : null;
          if (!permission) return;
          notices.present(null);
          return yield* attempt("request-permission", () => platform.requestPermission(permission));
        }
        case "undo": {
          if (shown.kind !== "saved" || undoable?.id !== id) return;
          yield* undo(undoable);
          undoable = null;
          if (isShown(id)) notices.present(null);
          return;
        }
        case "retry": {
          const entry = waiting.get(id);
          if (!entry || (shown.kind !== "kept" && shown.kind !== "failed")) return;
          notices.present({ kind: "saving", id, appName: entry.record.appName });
          return yield* deliver(id);
        }
      }
    }).pipe(
      Effect.catch((error) => Effect.logWarning(`Could not ${action} a window save`, error)),
      Effect.asVoid,
    );

  // What an earlier run could not save goes first, before anyone asks for another window.
  yield* attempt("recover", () => outbox.recover()).pipe(
    Effect.flatMap((records) =>
      Effect.forEach(
        records,
        (record) => {
          waiting.set(record.id, { record, kept: true, tries: 0 });
          return FiberMap.run(deliveries, record.id, deliver(record.id));
        },
        { discard: true },
      ),
    ),
    Effect.catch((error) => Effect.logWarning("Could not read kept windows", error)),
  );

  return {
    /** Saves the window in front of the person to the Library Inbox. Only a request runs it. */
    save,
    /** Acts on the save the person is looking at; one that has moved on is left alone. */
    act,
  };
});

export type WindowSave = Effect.Success<ReturnType<typeof makeWindowSave>>;
