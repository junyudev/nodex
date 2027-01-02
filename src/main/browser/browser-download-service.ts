import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, extname, join } from "node:path";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import type * as FileSystem from "effect/FileSystem";
import * as MutableRef from "effect/MutableRef";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type {
  BrowserDownloadActionRequest,
  BrowserDownloadActionResult,
  BrowserDownloadRecord,
  BrowserDownloadsSnapshot,
} from "../../shared/browser-download";
import type { BrowserSidebarTabIdentity } from "../../shared/browser-sidebar";
import { makeDurableFile } from "../durable-file";
import {
  decodeBrowserDownloads,
  encodeBrowserDownloads,
  isDownloadUnderWay,
  withDownload,
  type BrowserDownloads,
} from "./browser-download-store";

const STATUS_SAVE_DELAY = "1 second";
/** How far a download came changes twice a second, and is worth little without the download. */
const PROGRESS_SAVE_DELAY = "1 minute";

export type BrowserDownloadDoneStatus = "completed" | "cancelled" | "interrupted";

interface BrowserDownloadItem {
  canResume(): boolean;
  cancel(): void;
  getFilename(): string;
  getReceivedBytes(): number;
  getTotalBytes(): number;
  getURL(): string;
  getURLChain(): string[];
  isPaused(): boolean;
  on(
    event: "updated",
    listener: (event: unknown, state: "progressing" | "interrupted") => void,
  ): void;
  on(event: "done", listener: (event: unknown, state: BrowserDownloadDoneStatus) => void): void;
  pause(): void;
  resume(): void;
  setSavePath(path: string): void;
}

interface BrowserDownloadSession {
  on(
    event: "will-download",
    listener: (
      event: { preventDefault(): void },
      item: BrowserDownloadItem,
      webContents: { id: number } | undefined,
    ) => void,
  ): void;
  removeListener(
    event: "will-download",
    listener: (
      event: { preventDefault(): void },
      item: BrowserDownloadItem,
      webContents: { id: number } | undefined,
    ) => void,
  ): void;
}

interface BrowserDownloadShell {
  openPath(path: string): Promise<string>;
  showItemInFolder(path: string): void;
}

export interface BrowserDownloadRuntimeOptions {
  readonly downloadsDirectory: string;
  readonly historyFilePath: string;
  readonly idFactory?: () => string;
  readonly isAgentControlled?: (identity: BrowserSidebarTabIdentity) => boolean;
  readonly now?: () => number;
  readonly onSnapshot?: (snapshot: BrowserDownloadsSnapshot) => void;
  /** Told once the download is listed, so its page can point there. */
  readonly onDownloadStarted?: (webContentsId: number, downloadId: string) => void;
  readonly onDownloadDone?: (downloadId: string, status: BrowserDownloadDoneStatus) => void;
  /** Whether someone asked to save this from their page, which an Agent's control does not stop. */
  readonly claimSave?: (webContentsId: number, requestedUrl: string) => boolean;
  readonly onSaveDone?: (
    webContentsId: number,
    download: BrowserDownloadRecord,
    status: BrowserDownloadDoneStatus,
  ) => void;
  readonly platform?: NodeJS.Platform;
  readonly resolveIdentity: (webContentsId: number) => BrowserSidebarTabIdentity | null;
  readonly session: BrowserDownloadSession;
  readonly shell: BrowserDownloadShell;
}

interface BrowserDownloadGrant {
  readonly webContentsId: number;
  readonly expiresAt: number;
  readonly sourceUrl: string;
}

export class BrowserDownloadRuntimeError extends Schema.TaggedError<BrowserDownloadRuntimeError>()(
  "BrowserDownloadRuntimeError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

export interface BrowserDownloadRuntime {
  readonly grantAgentDownload: (
    identity: BrowserSidebarTabIdentity & { readonly webContentsId: number },
    sourceUrl: string,
    ttlMs?: number,
  ) => void;
  readonly snapshot: () => BrowserDownloadsSnapshot;
  readonly handleAction: (
    request: BrowserDownloadActionRequest,
  ) => Effect.Effect<BrowserDownloadActionResult, BrowserDownloadRuntimeError>;
  readonly clearHistory: Effect.Effect<void, BrowserDownloadRuntimeError>;
}

const runtimeError = (operation: string, cause: unknown): BrowserDownloadRuntimeError =>
  new BrowserDownloadRuntimeError({ operation, cause });

const identityKey = (identity: BrowserSidebarTabIdentity): string =>
  `${identity.browserConversationId}\0${identity.browserViewScopeId}\0${identity.browserTabId}`;

const readSourceOrigin = (item: BrowserDownloadItem): string => {
  const sourceUrl = item.getURLChain().at(-1);
  if (!sourceUrl) return "unknown:";
  try {
    return new URL(sourceUrl).origin;
  } catch {
    return "unknown:";
  }
};

const safeDownloadFilename = (value: string): string => {
  const fileName = basename(value)
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  return fileName || "download";
};

/** The longest name, in bytes, that every file system takes in a folder. */
const longestFileName = (folder: string, platform: NodeJS.Platform): number =>
  // Windows takes no more than 259 characters for the folder and the name together.
  platform === "win32" ? Math.min(255, 259 - join(folder, "x").length + 1) : 255;
/** What follows the last dot of a name is its extension only when it is short. */
const MAX_EXTENSION_BYTES = 32;

/** The name with `mark` before its extension, and as much of the rest as `longest` bytes hold. */
const markedFileName = (fileName: string, mark: string, longest: number): string => {
  const found = extname(fileName);
  const extension = Buffer.byteLength(found) <= MAX_EXTENSION_BYTES ? found : "";
  let stem = "";
  let room = longest - Buffer.byteLength(mark + extension);
  for (const character of fileName.slice(0, fileName.length - extension.length)) {
    room -= Buffer.byteLength(character);
    if (room < 0) break;
    stem += character;
  }
  return `${stem}${mark}${extension}`;
};

const freeSavePath = (
  folder: string,
  fileName: string,
  platform: NodeJS.Platform,
  isTaken: (path: string) => boolean,
): string => {
  const longest = longestFileName(folder, platform);
  const pathWith = (mark: string) => join(folder, markedFileName(fileName, mark, longest));
  for (let sequence = 0; sequence <= 10_000; sequence += 1) {
    const candidate = pathWith(sequence === 0 ? "" : ` (${sequence})`);
    if (!isTaken(candidate)) return candidate;
  }
  return pathWith(`-${randomUUID()}`);
};

export const makeBrowserDownloadRuntime = (
  options: BrowserDownloadRuntimeOptions,
): Effect.Effect<
  BrowserDownloadRuntime,
  BrowserDownloadRuntimeError,
  FileSystem.FileSystem | Scope.Scope
> =>
  Effect.gen(function* () {
    const now = options.now ?? Date.now;
    const idFactory = options.idFactory ?? randomUUID;
    const isAgentControlled = options.isAgentControlled ?? (() => false);
    const grants = MutableRef.make<ReadonlyMap<string, BrowserDownloadGrant>>(new Map());
    const runCallback = yield* FiberSet.makeRuntime<never, void, never>();
    const file = yield* makeDurableFile<BrowserDownloads>({
      filePath: options.historyFilePath,
      empty: () => new Map(),
      decode: decodeBrowserDownloads,
      encode: encodeBrowserDownloads,
    }).pipe(Effect.mapError((cause) => runtimeError("read-history", cause)));
    /** The downloads of this run that can still be paused, resumed or cancelled. */
    const liveItems = new Map<string, BrowserDownloadItem>();
    /** Where they go. A file is there only once its first bytes are. */
    const livePaths = new Map<string, string>();
    const isTaken = (path: string): boolean =>
      existsSync(path) ||
      [...livePaths.values()].some((taken) => taken.toLowerCase() === path.toLowerCase());

    const snapshot = (): BrowserDownloadsSnapshot => ({
      downloads: [...file.current().values()].reverse(),
    });
    const publish = Effect.sync(() => options.onSnapshot?.(snapshot()));

    const updateRecord = (id: string, patch: Partial<BrowserDownloadRecord>): Effect.Effect<void> =>
      Effect.suspend(() => {
        const record = file.current().get(id);
        if (!record) return Effect.void;
        const updated = { ...record, ...patch, updatedAt: now() };
        return file
          .change(
            (downloads) => new Map(downloads).set(id, updated),
            updated.status === record.status ? PROGRESS_SAVE_DELAY : STATUS_SAVE_DELAY,
          )
          .pipe(Effect.andThen(publish));
      });

    /** Forgets downloads for good; one that is still under way is stopped with it. */
    const forget = (
      operation: string,
      remains: (record: BrowserDownloadRecord) => boolean,
    ): Effect.Effect<void, BrowserDownloadRuntimeError> =>
      file
        .erase((downloads) => new Map([...downloads].filter(([, record]) => remains(record))))
        .pipe(
          Effect.mapError((cause) => runtimeError(operation, cause)),
          Effect.andThen(
            Effect.sync(() => {
              for (const [id, item] of liveItems) if (!file.current().has(id)) item.cancel();
            }),
          ),
          Effect.andThen(publish),
        );

    const pruneGrants = (): Map<string, BrowserDownloadGrant> => {
      const current = new Map(
        [...MutableRef.get(grants)].filter(([, grant]) => grant.expiresAt >= now()),
      );
      MutableRef.set(grants, current);
      return current;
    };

    const consumeAgentGrantIfRequired = (
      identity: BrowserSidebarTabIdentity,
      finalUrl: string,
      webContentsId: number,
    ): boolean => {
      const key = identityKey(identity);
      const current = pruneGrants();
      const grant = current.get(key);
      const matches = grant?.sourceUrl === finalUrl && grant.webContentsId === webContentsId;
      if (matches) {
        current.delete(key);
        MutableRef.set(grants, current);
      }
      return matches || !isAgentControlled(identity);
    };

    const listener = (
      event: { preventDefault(): void },
      item: BrowserDownloadItem,
      webContents: { id: number } | undefined,
    ): void => {
      const identity = webContents ? options.resolveIdentity(webContents.id) : null;
      const isSave =
        webContents !== undefined &&
        (options.claimSave?.(webContents.id, item.getURLChain()[0] ?? item.getURL()) ?? false);
      if (
        !webContents ||
        identity === null ||
        !(isSave || consumeAgentGrantIfRequired(identity, item.getURL(), webContents.id))
      ) {
        event.preventDefault();
        item.cancel();
        return;
      }

      const timestamp = now();
      const id = idFactory();
      const savePath = freeSavePath(
        options.downloadsDirectory,
        safeDownloadFilename(item.getFilename()),
        options.platform ?? process.platform,
        isTaken,
      );
      item.setSavePath(savePath);
      const record: BrowserDownloadRecord = {
        id,
        browserConversationId: identity.browserConversationId,
        browserViewScopeId: identity.browserViewScopeId,
        browserTabId: identity.browserTabId,
        fileName: basename(savePath),
        savePath,
        sourceOrigin: readSourceOrigin(item),
        status: "starting",
        receivedBytes: item.getReceivedBytes(),
        totalBytes: Math.max(0, item.getTotalBytes()),
        startedAt: timestamp,
        updatedAt: timestamp,
      };
      item.on("updated", (_updatedEvent, status) => {
        runCallback(
          updateRecord(id, {
            status: item.isPaused()
              ? "paused"
              : status === "interrupted"
                ? "interrupted"
                : "progressing",
            receivedBytes: item.getReceivedBytes(),
            totalBytes: Math.max(0, item.getTotalBytes()),
          }),
        );
      });
      item.on("done", (_doneEvent, status) => {
        liveItems.delete(id);
        livePaths.delete(id);
        runCallback(
          Effect.sync(() => {
            options.onDownloadDone?.(id, status);
            if (isSave) options.onSaveDone?.(webContents.id, record, status);
          }).pipe(
            Effect.andThen(
              updateRecord(id, {
                status,
                receivedBytes: item.getReceivedBytes(),
                totalBytes: Math.max(0, item.getTotalBytes()),
                ...(status === "completed" ? { completedAt: now() } : {}),
              }),
            ),
          ),
        );
      });
      liveItems.set(id, item);
      livePaths.set(id, savePath);
      runCallback(
        file
          .change((downloads) => withDownload(downloads, record), STATUS_SAVE_DELAY)
          .pipe(
            Effect.andThen(publish),
            Effect.andThen(Effect.sync(() => options.onDownloadStarted?.(webContents.id, id))),
          ),
      );
    };
    yield* Effect.acquireRelease(
      Effect.try({
        try: () => options.session.on("will-download", listener),
        catch: (cause) => runtimeError("install-listener", cause),
      }),
      () =>
        Effect.sync(() => {
          options.session.removeListener("will-download", listener);
          MutableRef.set(grants, new Map());
          liveItems.clear();
        }),
    );
    yield* publish;

    return {
      grantAgentDownload: (identity, sourceUrl, ttlMs = 10_000) => {
        if (sourceUrl.length === 0) return;
        const current = pruneGrants();
        MutableRef.set(
          grants,
          new Map(current).set(identityKey(identity), {
            expiresAt: now() + Math.max(1, Math.min(ttlMs, 10_000)),
            sourceUrl,
            webContentsId: identity.webContentsId,
          }),
        );
      },
      snapshot,
      handleAction: (request) =>
        Effect.gen(function* () {
          const record = file.current().get(request.downloadId);
          if (record === undefined) return { ok: false, message: "Download was not found" };
          const item = liveItems.get(request.downloadId);
          if (request.action === "pause") {
            if (item === undefined) return { ok: false, message: "Download is not active" };
            item.pause();
            yield* updateRecord(record.id, { status: "paused" });
            return { ok: true };
          }
          if (request.action === "resume") {
            if (item === undefined || !item.canResume()) {
              return { ok: false, message: "Download cannot be resumed" };
            }
            item.resume();
            yield* updateRecord(record.id, { status: "progressing" });
            return { ok: true };
          }
          if (request.action === "cancel") {
            if (item === undefined) return { ok: false, message: "Download is not active" };
            item.cancel();
            return { ok: true };
          }
          if (request.action === "open") {
            const error = yield* Effect.tryPromise({
              try: () => options.shell.openPath(record.savePath),
              catch: (cause) => runtimeError("open-download", cause),
            });
            return error ? { ok: false, message: error.slice(0, 512) } : { ok: true };
          }
          if (request.action === "show-in-folder") {
            yield* Effect.try({
              try: () => options.shell.showItemInFolder(record.savePath),
              catch: (cause) => runtimeError("show-download", cause),
            });
            return { ok: true };
          }
          yield* forget("remove-download", ({ id }) => id !== record.id);
          return { ok: true };
        }),
      clearHistory: forget("clear-history", isDownloadUnderWay),
    } satisfies BrowserDownloadRuntime;
  });
