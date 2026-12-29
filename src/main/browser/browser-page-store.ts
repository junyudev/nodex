import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";
import { z } from "zod";
import type { BrowserSidebarTabIdentity } from "../../shared/browser-sidebar";
import { BrowserSidebarTabIdentitySchema } from "../../shared/browser/browser-schemas";
import { DurableFileError, makeDeferredSave, readDurableFile } from "../durable-file";
import { replaceFile } from "../platform/node/filesystem-durability";

const MAX_PAGES = 500;
const MAX_STORE_LENGTH = 64 * 1_024 * 1_024;
const MAX_NAVIGATION_ENTRIES = 500;
const MAX_TITLE_LENGTH = 2_048;
/** What the entries of one page keep of their own state, taken together. */
const MAX_PAGE_STATE_LENGTH = 2 * 1_024 * 1_024;

const NAVIGATION_SAVE_DELAY = "2 seconds";
/** Some pages change their title or icon all day long; where the tab is stays the same. */
const LABEL_SAVE_DELAY = "1 minute";

const BrowserNavigationEntrySchema = z
  .object({
    title: z.string().max(MAX_TITLE_LENGTH),
    url: z.string(),
    pageState: z.string().max(MAX_PAGE_STATE_LENGTH).optional(),
  })
  .strict();

const BrowserSerializedPageSchema = z
  .object({
    schemaVersion: z.literal(1),
    runtime: z.literal("electron-webview"),
    browserStorageId: z.string().min(1).max(512),
    identity: BrowserSidebarTabIdentitySchema,
    faviconUrl: z.string().optional(),
    audioMuted: z.boolean().optional(),
    title: z.string().max(MAX_TITLE_LENGTH),
    url: z.string(),
    updatedAt: z.number().finite().nonnegative(),
    navigation: z
      .object({
        currentIndex: z.number().int().nonnegative(),
        entries: z.array(BrowserNavigationEntrySchema).min(1).max(MAX_NAVIGATION_ENTRIES),
      })
      .strict(),
  })
  .strict()
  .superRefine((page, context) => {
    if (page.navigation.currentIndex < page.navigation.entries.length) return;
    context.addIssue({
      code: "custom",
      message: "Navigation currentIndex must reference an existing entry",
      path: ["navigation", "currentIndex"],
    });
  });

export interface BrowserNavigationEntry {
  title: string;
  url: string;
  pageState?: string;
}

export interface BrowserSerializedPage {
  schemaVersion: 1;
  runtime: "electron-webview";
  browserStorageId: string;
  identity: BrowserSidebarTabIdentity;
  faviconUrl?: string;
  /** Its person silenced the tab, which outlives the page and the run it was silenced in. */
  audioMuted?: boolean;
  title: string;
  url: string;
  updatedAt: number;
  navigation: {
    currentIndex: number;
    entries: BrowserNavigationEntry[];
  };
}

export interface BrowserPageRuntime {
  readonly get: (browserStorageId: string) => Effect.Effect<BrowserSerializedPage | null>;
  /** Keeps a page as it is now. It reaches the disk soon after, without its tab waiting for it. */
  readonly set: (page: BrowserSerializedPage) => Effect.Effect<void>;
  /** Changes a page's mute alone; a tab whose page is not kept yet has nothing to change. */
  readonly setAudioMuted: (browserStorageId: string, audioMuted: boolean) => Effect.Effect<void>;
  readonly delete: (browserStorageId: string) => Effect.Effect<void>;
  readonly reassociate: (sourceStorageId: string, targetStorageId: string) => Effect.Effect<void>;
  /** Forgets every page, and fails while the disk may still hold one. */
  readonly clear: Effect.Effect<void, DurableFileError>;
}

/**
 * Keeps the page of every tab, so the tab returns where it was with its way back and forward. Each
 * page has a file of its own: saving one costs what that page weighs, however many tabs are open.
 */
export const makeBrowserPageRuntime = Effect.fnUntraced(function* (
  directory: string,
): Effect.fn.Return<BrowserPageRuntime, DurableFileError, FileSystem.FileSystem | Scope.Scope> {
  const fs = yield* FileSystem.FileSystem;
  const writing = yield* Semaphore.make(1);
  const loaded = yield* loadPages(fs, directory);
  /** What the files hold. */
  const saved = new Map(loaded.map(({ page }) => [page.browserStorageId, page]));
  /** What they are meant to hold. */
  const pages = newestPages(loaded);

  const saveOne = (browserStorageId: string) => {
    const filePath = join(directory, pageFileName(browserStorageId));
    const page = pages.get(browserStorageId);
    if (!page)
      return fs
        .remove(filePath, { force: true })
        .pipe(Effect.andThen(Effect.sync(() => void saved.delete(browserStorageId))));
    return replaceFile(fs, filePath, JSON.stringify(page)).pipe(
      Effect.andThen(Effect.sync(() => void saved.set(browserStorageId, page))),
    );
  };
  const save = writing.withPermits(1)(
    Effect.gen(function* () {
      const changed = [...new Set([...pages.keys(), ...saved.keys()])].filter(
        (browserStorageId) => pages.get(browserStorageId) !== saved.get(browserStorageId),
      );
      // One page that cannot be saved does not keep the others from it.
      const [, failures] = yield* Effect.partition(changed, saveOne, { concurrency: 8 });
      if (failures[0]) return yield* failures[0];
    }),
  );
  yield* adoptSharedFile(fs, directory, pages, save);
  const saveWithin = yield* makeDeferredSave("browser pages", save);
  // Files beyond the limits go with the first save.
  yield* saveWithin(LABEL_SAVE_DELAY);

  return {
    get: (browserStorageId) => Effect.sync(() => pages.get(browserStorageId) ?? null),
    set: (page) =>
      Effect.suspend(() => {
        const previous = pages.get(page.browserStorageId);
        const next = boundedPage(page);
        pages.set(page.browserStorageId, next);
        return saveWithin(
          previous && isSameNavigation(previous, next) ? LABEL_SAVE_DELAY : NAVIGATION_SAVE_DELAY,
        );
      }),
    setAudioMuted: (browserStorageId, audioMuted) =>
      Effect.suspend(() => {
        const page = pages.get(browserStorageId);
        if (!page) return Effect.void;
        pages.set(browserStorageId, { ...page, audioMuted });
        return saveWithin(NAVIGATION_SAVE_DELAY);
      }),
    delete: (browserStorageId) =>
      Effect.suspend(() => (pages.delete(browserStorageId) ? saveWithin(0) : Effect.void)),
    reassociate: (sourceStorageId, targetStorageId) =>
      Effect.gen(function* () {
        const page = pages.get(sourceStorageId);
        if (!page) return;
        const updatedAt = yield* Clock.currentTimeMillis;
        pages.delete(sourceStorageId);
        pages.set(targetStorageId, { ...page, browserStorageId: targetStorageId, updatedAt });
        yield* saveWithin(NAVIGATION_SAVE_DELAY);
      }),
    clear: Effect.suspend(() => {
      pages.clear();
      return writing.withPermits(1)(
        fs
          .remove(directory, { recursive: true, force: true })
          .pipe(Effect.andThen(Effect.sync(() => saved.clear()))),
      );
    }).pipe(
      Effect.tapError(() => saveWithin(0)),
      Effect.mapError((cause) => new DurableFileError({ operation: "remove", cause })),
      Effect.uninterruptible,
    ),
  };
});

const pageFileName = (browserStorageId: string): string =>
  `${createHash("sha256").update(browserStorageId).digest("hex")}.json`;

interface LoadedPage {
  readonly page: BrowserSerializedPage;
  readonly length: number;
}

/** Reads the pages earlier runs kept. What an interrupted save or a page nobody could read left goes. */
const loadPages = Effect.fnUntraced(function* (fs: FileSystem.FileSystem, directory: string) {
  const names = yield* fs.readDirectory(directory).pipe(
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed([] as string[])),
    Effect.mapError((cause) => new DurableFileError({ operation: "read", cause })),
  );
  const pages = yield* Effect.forEach(
    names,
    (name) => {
      const filePath = join(directory, name);
      if (!name.endsWith(".json"))
        return fs.remove(filePath, { force: true }).pipe(Effect.ignore, Effect.as(null));
      return readDurableFile<LoadedPage | null>(fs, filePath, {
        empty: () => null,
        decode: (contents) => {
          const page = BrowserSerializedPageSchema.parse(JSON.parse(contents));
          if (pageFileName(page.browserStorageId) === name)
            return { page, length: contents.length };
          throw new TypeError("The file belongs to another page");
        },
      });
    },
    { concurrency: 16 },
  );
  return pages.filter((page) => page !== null);
});

/** Pages once shared one file. They move into files of their own, and the shared one goes. */
const adoptSharedFile = <E>(
  fs: FileSystem.FileSystem,
  directory: string,
  pages: Map<string, BrowserSerializedPage>,
  save: Effect.Effect<void, E>,
): Effect.Effect<void> => {
  const filePath = join(dirname(directory), "browser-sidebar-page-states.json");
  return Effect.gen(function* () {
    const contents = yield* fs.readFileString(filePath);
    const shared = yield* Effect.try(
      () =>
        z.object({ pages: z.record(z.string(), z.unknown()) }).parse(JSON.parse(contents)).pages,
    ).pipe(Effect.orElseSucceed(() => ({})));
    for (const candidate of Object.values(shared)) {
      const page = BrowserSerializedPageSchema.safeParse(candidate).data;
      if (page && !pages.has(page.browserStorageId)) pages.set(page.browserStorageId, page);
    }
    yield* save;
    yield* fs.remove(filePath);
  }).pipe(Effect.ignore);
};

/** What fits the limits, starting with the pages somebody used last. */
const newestPages = (loaded: readonly LoadedPage[]): Map<string, BrowserSerializedPage> => {
  const pages = new Map<string, BrowserSerializedPage>();
  let remaining = MAX_STORE_LENGTH;
  for (const { page, length } of loaded.toSorted(
    (left, right) => right.page.updatedAt - left.page.updatedAt,
  )) {
    if (pages.size === MAX_PAGES || length > remaining) continue;
    remaining -= length;
    pages.set(page.browserStorageId, page);
  }
  return pages;
};

const isSameNavigation = (left: BrowserSerializedPage, right: BrowserSerializedPage): boolean =>
  left.navigation.currentIndex === right.navigation.currentIndex &&
  left.navigation.entries.length === right.navigation.entries.length &&
  left.navigation.entries.every(({ url }, index) => url === right.navigation.entries[index]?.url);

/**
 * A page chooses how long its titles and its own state are; neither keeps it from being saved. The
 * entries nearest to the current one keep their state first.
 */
const boundedPage = (page: BrowserSerializedPage): BrowserSerializedPage => {
  const dropped = Math.max(0, page.navigation.entries.length - MAX_NAVIGATION_ENTRIES);
  const currentIndex = Math.max(0, page.navigation.currentIndex - dropped);
  const entries = page.navigation.entries
    .slice(dropped)
    .map(({ title, url }): BrowserNavigationEntry => ({
      title: title.slice(0, MAX_TITLE_LENGTH),
      url,
    }));
  let remaining = MAX_PAGE_STATE_LENGTH;
  const nearestFirst = [...entries.keys()].sort(
    (left, right) => Math.abs(left - currentIndex) - Math.abs(right - currentIndex),
  );
  for (const index of nearestFirst) {
    const pageState = page.navigation.entries[index + dropped]?.pageState;
    if (pageState === undefined || pageState.length > remaining) continue;
    remaining -= pageState.length;
    entries[index]!.pageState = pageState;
  }
  return {
    ...page,
    title: page.title.slice(0, MAX_TITLE_LENGTH),
    navigation: { currentIndex, entries },
  };
};
