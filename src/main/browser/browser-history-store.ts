import { createHash } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Scope from "effect/Scope";
import { z } from "zod";
import type { BrowserHistoryRecord, BrowserHistorySnapshot } from "../../shared/browser-profile";
import { makeDurableFile, type DurableFileError } from "../durable-file";

const MAX_ENTRIES = 10_000;
const MAX_FILE_LENGTH = 8 * 1_024 * 1_024;
/** A longer address is a document in itself, and one of them must not push out everything else. */
const MAX_URL_LENGTH = 64 * 1_024;
const MAX_TITLE_LENGTH = 2_048;

/** The whole file is written each time, so visits wait for company. */
const VISIT_SAVE_DELAY = "30 seconds";

const BrowserHistoryRecordSchema = z
  .object({
    id: z.string().regex(/^[a-f0-9]{64}$/u),
    url: z.string().min(1),
    title: z.string().max(MAX_TITLE_LENGTH),
    lastVisitedAt: z.number().finite().nonnegative(),
    visitCount: z.number().int().positive(),
  })
  .strict();

const BrowserHistoryFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    entries: z.array(BrowserHistoryRecordSchema).max(MAX_ENTRIES),
  })
  .strict();

/** Every address visited, by its ID, in the order of the last visit. */
type History = ReadonlyMap<string, BrowserHistoryRecord>;

export interface BrowserHistoryRuntime {
  readonly record: (visit: { readonly url: string; readonly title: string }) => Effect.Effect<void>;
  readonly list: (input?: {
    readonly query?: string;
    readonly limit?: number;
  }) => Effect.Effect<BrowserHistorySnapshot>;
  readonly delete: (id: string) => Effect.Effect<void, DurableFileError>;
  readonly clear: Effect.Effect<void, DurableFileError>;
}

export const makeBrowserHistoryRuntime = Effect.fnUntraced(function* (
  filePath: string,
): Effect.fn.Return<BrowserHistoryRuntime, DurableFileError, FileSystem.FileSystem | Scope.Scope> {
  const file = yield* makeDurableFile<History>({
    filePath,
    empty: () => new Map(),
    decode: decodeHistory,
    encode: encodeHistory,
  });
  return {
    record: ({ url, title }) =>
      Effect.flatMap(Clock.currentTimeMillis, (now) =>
        file.change((history) => withVisit(history, url, title, now), VISIT_SAVE_DELAY),
      ),
    list: (input = {}) =>
      Effect.map(Clock.currentTimeMillis, (updatedAt) => {
        const query = input.query?.trim().toLocaleLowerCase() ?? "";
        const limit = Math.max(1, Math.min(1_000, input.limit ?? 200));
        const newestFirst = [...file.current().values()].reverse();
        return {
          entries: newestFirst
            .filter(
              ({ title, url }) =>
                query.length === 0 ||
                title.toLocaleLowerCase().includes(query) ||
                url.toLocaleLowerCase().includes(query),
            )
            .slice(0, limit),
          updatedAt,
        };
      }),
    delete: (id) =>
      Effect.asVoid(
        file.erase((history) => new Map([...history].filter(([candidate]) => candidate !== id))),
      ),
    clear: Effect.asVoid(file.erase(() => new Map())),
  };
});

const withVisit = (history: History, address: string, title: string, visitedAt: number) => {
  const url = URL.parse(address)?.href;
  if (!url || url === "about:blank" || url.length > MAX_URL_LENGTH) return history;
  const id = historyRecordId(url);
  const visitCount = (history.get(id)?.visitCount ?? 0) + 1;
  const next = new Map(history);
  // Adding the entry anew moves it to the end, behind every earlier visit.
  next.delete(id);
  next.set(id, {
    id,
    url,
    title: title.slice(0, MAX_TITLE_LENGTH),
    lastVisitedAt: visitedAt,
    visitCount,
  });
  for (const oldest of next.keys()) {
    if (next.size <= MAX_ENTRIES) break;
    next.delete(oldest);
  }
  return next;
};

const decodeHistory = (contents: string): History => {
  const { entries } = BrowserHistoryFileSchema.parse(JSON.parse(contents));
  return new Map(
    entries
      .filter(({ id, url }) => historyRecordId(url) === id)
      .sort((left, right) => left.lastVisitedAt - right.lastVisitedAt)
      .map((entry) => [entry.id, entry] as const),
  );
};

/** Writes the newest entries that fit. */
const encodeHistory = (history: History): string => {
  const entries: string[] = [];
  let remaining = MAX_FILE_LENGTH;
  for (const entry of [...history.values()].reverse()) {
    const encoded = JSON.stringify(entry);
    remaining -= encoded.length + 1;
    if (remaining < 0) break;
    entries.push(encoded);
  }
  return `{"schemaVersion":1,"entries":[${entries.join(",")}]}\n`;
};

const historyRecordId = (url: string): string => createHash("sha256").update(url).digest("hex");
