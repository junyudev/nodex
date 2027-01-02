import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { nativeSearchThreadId } from "../orchestration-v2/NativeSearchHistory.ts";
import { indexSessionSearchBatch } from "../persistence/SessionSearchProjection.ts";
import { claudeConversationTitle } from "./ClaudeConversation.ts";
import {
  listClaudeConversationFiles,
  readClaudeConversationFile,
  type ClaudeConversationFile,
  type ConversationPosition,
  type ConversationRead,
} from "./ClaudeConversationFiles.ts";

export interface ExternalHistoryScanInput {
  /** Claude Code homes that hold conversations Nodex did not start. */
  readonly homes: readonly string[];
  /** Conversations Nodex already has, because it ran them or imported a copy. */
  readonly owned: readonly string[];
}
export interface ExternalHistoryScanProgress {
  readonly done: number;
  readonly total: number;
}
class ExternalHistoryReadError extends Schema.TaggedError<ExternalHistoryReadError>()(
  "ExternalHistoryReadError",
  { cause: Schema.Defect() },
) {}
const attempt = <A>(read: () => Promise<A>) =>
  Effect.tryPromise({ try: read, catch: (cause) => new ExternalHistoryReadError({ cause }) });

export const claudeHistoryThreadId = (sessionId: string) =>
  nativeSearchThreadId("claude-code", sessionId);

/** Homes whose conversations have all been read once. Until then a search covers only part of them. */
export const COVERED_HOMES = "covered_homes";

interface StoredConversation {
  readonly id: string;
  readonly home: string;
  readonly path: string;
  readonly size: number;
  readonly mtime_ms: number;
  readonly source_removed_at: string | null;
}

/** Background reading rests as long as it works, so it never takes more than half of one core. */
const paced = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    const result = yield* effect;
    yield* Effect.sleep((yield* Clock.currentTimeMillis) - startedAt);
    return result;
  });

const forget = Effect.fn("ExternalHistory.forget")(function* (ids: readonly string[]) {
  if (!ids.length) return;
  const sql = yield* SqlClient.SqlClient;
  const threads = JSON.stringify(ids.map(claudeHistoryThreadId));
  yield* sql.withTransaction(
    Effect.gen(function* () {
      for (const table of ["session_search_native_items", "session_search_native_threads"])
        yield* sql`DELETE FROM ${sql(table)} WHERE thread_id IN (SELECT value FROM json_each(${threads}))`;
      yield* sql`DELETE FROM external_conversations WHERE id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;
    }),
  );
});

/** A file's new messages and the position after them commit together, so a stopped pass resumes. */
const store = Effect.fn("ExternalHistory.store")(function* (
  file: ClaudeConversationFile,
  { resumed, changes, position }: ConversationRead,
) {
  const sql = yield* SqlClient.SqlClient;
  const threadId = claudeHistoryThreadId(file.sessionId);
  yield* sql.withTransaction(
    Effect.gen(function* () {
      if (!resumed) {
        yield* sql`DELETE FROM session_search_native_items WHERE thread_id=${threadId}`;
        // Positions in the earlier reading no longer lead anywhere.
        yield* sql`INSERT INTO session_search_native_threads(thread_id,revision,complete) VALUES(${threadId},hex(randomblob(8)),1)
          ON CONFLICT(thread_id) DO UPDATE SET revision=excluded.revision`;
      }
      for (const change of changes) {
        if (change.kind === "rewind") {
          yield* sql`DELETE FROM session_search_native_items WHERE id IN (
            SELECT id FROM session_search_native_items WHERE thread_id=${threadId}
            ORDER BY id LIMIT -1 OFFSET ${change.kept})`;
          continue;
        }
        const items = change.items.map(({ itemId, runId, role, text, at }) => [
          itemId,
          runId,
          role,
          text,
          at,
        ]);
        for (let offset = 0; offset < items.length; offset += 500)
          yield* sql`INSERT INTO session_search_native_items(thread_id,item_id,run_id,role,text,at)
            SELECT ${threadId},json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),
              json_extract(value,'$[3]'),json_extract(value,'$[4]')
            FROM json_each(${JSON.stringify(items.slice(offset, offset + 500))}) WHERE 1
            ON CONFLICT(thread_id,item_id) DO UPDATE SET text=excluded.text WHERE text IS NOT excluded.text`;
      }
      const { state } = position;
      yield* sql`INSERT INTO external_conversations
          (id,thread_id,home,path,size,mtime_ms,position,title,cwd,branch,created_at,updated_at,source_removed_at)
        VALUES(${file.sessionId},${threadId},${file.home},${file.path},${file.size},${file.mtimeMs},${JSON.stringify(position)},
          ${claudeConversationTitle(state)},${state.cwd},${state.branch},${state.startedAt},${state.lastMessageAt},NULL)
        ON CONFLICT(id) DO UPDATE SET home=excluded.home,path=excluded.path,size=excluded.size,mtime_ms=excluded.mtime_ms,
          position=excluded.position,title=excluded.title,cwd=excluded.cwd,branch=excluded.branch,
          created_at=excluded.created_at,updated_at=excluded.updated_at,source_removed_at=NULL`;
    }),
  );
});

/**
 * Brings the store up to date with the homes. Unchanged files cost a stat, a longer one is read from
 * where the last pass stopped, and recent conversations come first because they are searched most.
 */
export const scanExternalHistory = Effect.fn("ExternalHistory.scan")(function* (
  input: ExternalHistoryScanInput,
  report: (progress: ExternalHistoryScanProgress) => Effect.Effect<void> = () => Effect.void,
) {
  const sql = yield* SqlClient.SqlClient;
  const owned = new Set(input.owned);
  const listings = yield* Effect.forEach(input.homes, (home) =>
    attempt(() => listClaudeConversationFiles(home)).pipe(
      Effect.map((listing) => ({ home, ...listing })),
    ),
  );
  // The same conversation can sit in two homes when one was copied. The newest file is current.
  const files = new Map<string, ClaudeConversationFile>();
  for (const file of listings.flatMap((listing) => listing.files)) {
    const other = files.get(file.sessionId);
    if (owned.has(file.sessionId) || (other && other.mtimeMs >= file.mtimeMs)) continue;
    files.set(file.sessionId, file);
  }

  const stored = new Map(
    (yield* sql<StoredConversation>`SELECT id,home,path,size,mtime_ms,source_removed_at
      FROM external_conversations`).map((row) => [row.id, row]),
  );
  const listed = new Map(listings.map((listing) => [listing.home, listing.complete]));
  const now = DateTime.formatIso(yield* DateTime.now);
  const gone: string[] = [];
  for (const row of stored.values()) {
    if (files.has(row.id)) continue;
    // Claude Code deletes old sessions by itself, so what was read stays. Only Nodex's own copy or
    // a home that is no longer one of this Profile's removes it.
    if (owned.has(row.id) || !listed.has(row.home)) gone.push(row.id);
    else if (listed.get(row.home) && row.source_removed_at === null)
      yield* sql`UPDATE external_conversations SET source_removed_at=${now} WHERE id=${row.id}`;
  }
  yield* forget(gone);

  const pending = [...files.values()]
    .filter((file) => {
      const row = stored.get(file.sessionId);
      return (
        row?.path !== file.path ||
        row.size !== file.size ||
        row.mtime_ms !== file.mtimeMs ||
        row.source_removed_at !== null
      );
    })
    .sort((left, right) => right.mtimeMs - left.mtimeMs);
  let failed = 0;
  yield* report({ done: 0, total: pending.length });
  const index = Effect.gen(function* () {
    while (yield* paced(indexSessionSearchBatch()));
  });
  yield* index;
  for (const [done, file] of pending.entries()) {
    yield* paced(
      Effect.gen(function* () {
        const previous = stored.get(file.sessionId);
        const [row] =
          previous?.path === file.path
            ? yield* sql<{ readonly position: string }>`
                SELECT position FROM external_conversations WHERE id=${file.sessionId}`
            : [];
        // The position is this store's own writing; its schema version covers the shape.
        const from = row ? (JSON.parse(row.position) as ConversationPosition) : null;
        yield* store(file, yield* attempt(() => readClaudeConversationFile(file.path, from)));
      }),
    ).pipe(
      // A file can vanish or be locked between listing and reading. The next pass tries it again.
      Effect.catchTag("ExternalHistoryReadError", () =>
        Effect.sync(() => {
          failed += 1;
        }),
      ),
    );
    yield* index;
    yield* report({ done: done + 1, total: pending.length });
  }
  if (failed === 0 && listings.every((listing) => listing.complete))
    yield* sql`INSERT INTO external_history_meta(key,value) VALUES(${COVERED_HOMES},${JSON.stringify(input.homes)})
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`;
  return { read: pending.length - failed, failed };
});
