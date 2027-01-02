// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@nodex/runtime-shared/nodeSqliteClient";

import {
  readSessionSearch,
  type SessionSearchInput,
  type SessionSearchPage,
} from "../orchestration-v2/SessionSearch.ts";
import { indexedInBackground } from "../persistence/SessionSearchProjection.ts";
import { spawnRuntimeWorker } from "../platform/node/RuntimeWorker.ts";
import type { ConversationRole } from "./ClaudeConversation.ts";
import { hasClaudeConversation, isConversationFileGone } from "./ClaudeConversationFiles.ts";
import { claudeHistoryThreadId, COVERED_HOMES } from "./ExternalHistoryScan.ts";
import { installExternalHistorySchema } from "./ExternalHistorySchema.ts";
import type {
  ExternalHistoryWorkerData,
  ExternalHistoryWorkerReply,
} from "./ExternalHistoryWorkerEntry.ts";

export type ExternalHistoryState =
  | {
      readonly access: "unset";
      /** Claude Code kept conversations Nodex does not show, so there is something to ask about. */
      readonly found: boolean;
    }
  | {
      readonly access: "granted";
      /** The pass under way, counted in conversations that changed since the last one. */
      readonly scan: { readonly done: number; readonly total: number } | null;
      /** Every conversation has been read once, so a search covers all of them. */
      readonly covered: boolean;
      /** Conversations the last pass could not read. The next pass tries them again. */
      readonly failed: number;
    };
export interface ExternalConversation {
  /** Claude Code's own session id. */
  readonly id: string;
  /** Names the conversation in search input and results. */
  readonly threadId: string;
  readonly home: string;
  readonly title: string;
  readonly cwd: string | null;
  readonly branch: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** When Nodex noticed Claude Code had removed the original, or null while it exists. */
  readonly sourceRemovedAt: string | null;
}
export interface ExternalConversationItem {
  /** Orders the conversation and continues a read. Valid while `revision` stays the same. */
  readonly position: number;
  readonly itemId: string;
  readonly runId: string;
  readonly role: ConversationRole;
  readonly text: string;
  readonly at: string;
}
export interface ExternalConversationReadInput {
  readonly id: string;
  /** Leaves out the commands and files between the messages. */
  readonly messagesOnly?: boolean | undefined;
  /** Where to read: around an item, before or after a position, or the end when absent. */
  readonly from?:
    | { readonly around: string }
    | { readonly before: number }
    | { readonly after: number }
    | undefined;
  readonly limit: number;
}
export interface ExternalConversationPage {
  readonly conversation: ExternalConversation;
  readonly revision: string;
  /** In conversation order, whichever direction was read. */
  readonly items: readonly ExternalConversationItem[];
  readonly earlier: boolean;
  readonly later: boolean;
}

/** Someone may search many times a minute, but each pass asks the disk about every session file. */
const MIN_PASS_INTERVAL_MS = 15_000;
const MAX_CONVERSATIONS = 10_000;
/** Long answers end a page early instead of sending megabytes for one screen. */
const MAX_PAGE_CHARS = 1_000_000;

class ExternalHistoryError extends Schema.TaggedError<ExternalHistoryError>()(
  "ExternalHistoryError",
  { message: Schema.String },
) {}

interface OpenStore {
  readonly sql: SqlClient.SqlClient;
  readonly scope: Scope.Closeable;
}

const openStore = Effect.fn("ExternalHistory.open")(function* (filename: string) {
  const scope = yield* Scope.make();
  return yield* Effect.gen(function* () {
    const sql = Context.get(
      yield* Layer.build(NodeSqliteClient.layer({ filename, workerConnections: true })),
      SqlClient.SqlClient,
    );
    yield* sql`PRAGMA busy_timeout = 5000`;
    yield* sql`PRAGMA auto_vacuum = INCREMENTAL`;
    yield* sql`PRAGMA journal_mode = WAL`;
    yield* sql`PRAGMA synchronous = NORMAL`;
    yield* installExternalHistorySchema.pipe(Effect.provideService(SqlClient.SqlClient, sql));
    indexedInBackground(sql);
    return { sql, scope } satisfies OpenStore;
  }).pipe(
    Scope.provide(scope),
    Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void)),
  );
});

/** One pass on its own thread. Interrupting it ends the thread. */
const runPass = (
  input: ExternalHistoryWorkerData,
  onReply: (reply: ExternalHistoryWorkerReply) => void,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() =>
      spawnRuntimeWorker(new URL("./ExternalHistoryWorkerEntry.ts", import.meta.url), { ...input }),
    ),
    (worker) =>
      Effect.callback<void, ExternalHistoryError>((resume) => {
        worker.on("message", (reply: ExternalHistoryWorkerReply) => {
          onReply(reply);
          if (reply.kind === "finished") resume(Effect.void);
        });
        const fail = (message: string) =>
          resume(Effect.fail(new ExternalHistoryError({ message })));
        worker.on("error", (error) => fail(String(error)));
        worker.on("exit", (code) => fail(`Reading external history stopped (${code})`));
      }),
    (worker) => Effect.promise(() => worker.terminate()).pipe(Effect.asVoid),
  );

/**
 * Conversations a person had with Claude Code outside Nodex, kept searchable.
 *
 * The store exists exactly while access is granted: granting creates it, withdrawing deletes the
 * file, so nothing read through that grant can outlive it.
 */
export const make = Effect.fn("ExternalHistory.make")(function* (options: {
  readonly filename: string;
  readonly scope: Scope.Scope;
  readonly minPassIntervalMs?: number;
}) {
  const runtime = yield* SqlClient.SqlClient;
  /** Opening, withdrawing and starting a pass take turns, so none of them meets half of another. */
  const lock = yield* Semaphore.make(1);
  let opened: OpenStore | null = null;
  let pass: Fiber.Fiber<void> | null = null;
  let progress: { readonly done: number; readonly total: number } | null = null;
  let failed = 0;
  let passEndedAt = Number.NEGATIVE_INFINITY;

  // The database goes first: without it the other two are leftovers, and nothing opens them.
  const files = [options.filename, `${options.filename}-wal`, `${options.filename}-shm`];
  const removeStore = Effect.forEach(
    files,
    (file) =>
      Effect.tryPromise({
        try: () => NodeFSP.rm(file, { force: true }),
        catch: (cause) =>
          new ExternalHistoryError({ message: `Could not delete ${file}: ${String(cause)}` }),
      }),
    { discard: true },
  );
  const exists = Effect.promise(() =>
    NodeFSP.stat(options.filename).then(
      () => true,
      () => false,
    ),
  );
  const open = Effect.gen(function* () {
    opened ??= yield* openStore(options.filename);
    return opened;
  });
  /** The store while access is granted. Null means nothing may be read, and nothing is kept. */
  const granted = Effect.gen(function* () {
    if (opened) return opened;
    return (yield* exists) ? yield* open : null;
  }).pipe(lock.withPermit);

  /**
   * Conversations Nodex already shows as its own chats: it ran them, now or before the chat was
   * deleted, or holds an imported copy. Deleting a copy brings its original back.
   */
  const owned = runtime<{ readonly id: string }>`
    SELECT json_extract(payload_json,'$.nativeThreadRef.nativeId') AS id
      FROM orchestration_v2_projection_provider_threads
      WHERE json_extract(payload_json,'$.nativeThreadRef.nativeId') IS NOT NULL
    UNION
    SELECT imports.source_native_thread_id FROM orchestration_v2_native_imports imports
      JOIN orchestration_v2_projection_threads thread ON thread.thread_id=imports.thread_id
      WHERE imports.backend_kind='claude' AND imports.phase='complete' AND thread.deleted_at IS NULL`.pipe(
    Effect.map((rows) => rows.map(({ id }) => id)),
    NodeSqliteClient.readOnly,
  );

  if (!(yield* exists)) yield* removeStore;

  const closeStore = Effect.gen(function* () {
    const store = opened;
    opened = null;
    if (store) yield* Scope.close(store.scope, Exit.void);
  });
  yield* Scope.addFinalizer(
    options.scope,
    Effect.suspend(() => (pass ? Fiber.interrupt(pass) : Effect.void)).pipe(
      Effect.andThen(closeStore),
    ),
  );

  const state = Effect.fn("ExternalHistory.state")(function* (input: {
    readonly homes: readonly string[];
  }) {
    const store = yield* granted;
    if (!store) {
      const shown = new Set(yield* owned);
      const found = yield* Effect.promise(() => hasClaudeConversation(input.homes, shown));
      return { access: "unset", found } satisfies ExternalHistoryState;
    }
    const [row] = yield* store.sql<{ readonly value: string }>`
      SELECT value FROM external_history_meta WHERE key=${COVERED_HOMES}`.pipe(
      NodeSqliteClient.readOnly,
    );
    const covered = new Set<string>(row ? (JSON.parse(row.value) as string[]) : []);
    return {
      access: "granted",
      scan: progress,
      covered: row !== undefined && input.homes.every((home) => covered.has(home)),
      failed,
    } satisfies ExternalHistoryState;
  });

  /** Starts a pass unless one runs or has only just ended. Nobody waits for it to end. */
  const refresh = Effect.fn("ExternalHistory.refresh")(function* (input: {
    readonly homes: readonly string[];
  }) {
    const store = yield* granted;
    if (!store) return;
    yield* Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const interval = options.minPassIntervalMs ?? MIN_PASS_INTERVAL_MS;
      if (pass || opened !== store || now - passEndedAt < interval) return;
      const data: ExternalHistoryWorkerData = {
        kind: "external-history",
        filename: options.filename,
        homes: input.homes,
        owned: yield* owned,
      };
      progress = { done: 0, total: 0 };
      pass = yield* runPass(data, (reply) => {
        if (reply.kind === "progress") progress = { done: reply.done, total: reply.total };
        else failed = reply.failed;
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("External history will be read again", { error }),
        ),
        Effect.ensuring(
          Clock.currentTimeMillis.pipe(
            Effect.map((endedAt) => {
              pass = null;
              progress = null;
              passEndedAt = endedAt;
            }),
          ),
        ),
        Effect.forkIn(options.scope),
      );
    }).pipe(lock.withPermit);
  });

  const setAccess = Effect.fn("ExternalHistory.setAccess")(function* (grant: boolean) {
    yield* Effect.gen(function* () {
      if (grant) {
        // A new database would replay a log that an interrupted withdrawal left behind.
        if (!(yield* exists)) yield* removeStore;
        yield* open;
        return;
      }
      if (pass) yield* Fiber.interrupt(pass);
      yield* closeStore;
      yield* removeStore;
      failed = 0;
      passEndedAt = Number.NEGATIVE_INFINITY;
    }).pipe(Effect.uninterruptible, lock.withPermit);
  });

  const columns = (sql: SqlClient.SqlClient) =>
    sql`id,thread_id AS "threadId",home,title,cwd,branch,created_at AS "createdAt",
      updated_at AS "updatedAt",source_removed_at AS "sourceRemovedAt"`;
  /** Files without a single prompt or answer are not conversations anyone had. */
  const listed = (sql: SqlClient.SqlClient) => sql`title IS NOT NULL AND updated_at IS NOT NULL`;

  /** What a search may cover, newest first. Ownership is asked again because an import is instant. */
  const catalog = Effect.fn("ExternalHistory.catalog")(function* () {
    const store = yield* granted;
    if (!store) return [];
    const { sql } = store;
    const ids = JSON.stringify(yield* owned);
    return yield* sql<ExternalConversation>`SELECT ${columns(sql)}
      FROM external_conversations WHERE ${listed(sql)} AND id NOT IN (SELECT value FROM json_each(${ids}))
      ORDER BY updated_at DESC,id LIMIT ${sql.literal(String(MAX_CONVERSATIONS))}`.pipe(
      NodeSqliteClient.readOnly,
    );
  });

  const search = Effect.fn("ExternalHistory.search")(function* (input: SessionSearchInput) {
    const store = yield* granted;
    if (!store)
      return {
        items: [],
        nextCursor: null,
        startCursor: null,
        coverage: "indexed",
        strongWords: [],
        truncated: false,
      } satisfies SessionSearchPage;
    return yield* readSessionSearch(input).pipe(
      Effect.provideService(SqlClient.SqlClient, store.sql),
    );
  });

  const read = Effect.fn("ExternalHistory.read")(function* (input: ExternalConversationReadInput) {
    const store = yield* granted;
    if (!store) return null;
    const { sql } = store;
    const threadId = claudeHistoryThreadId(input.id);
    const page = yield* Effect.gen(function* () {
      const [found] = yield* sql<ExternalConversation & { readonly path: string }>`
        SELECT ${columns(sql)},path FROM external_conversations WHERE id=${input.id} AND ${listed(sql)}`;
      const [reading] = yield* sql<{ readonly revision: string }>`
        SELECT revision FROM session_search_native_threads WHERE thread_id=${threadId}`;
      if (!found || !reading) return null;
      const kept = input.messagesOnly
        ? sql`thread_id=${threadId} AND role IN ('user','assistant')`
        : sql`thread_id=${threadId}`;
      interface Entry {
        readonly id: number;
        readonly chars: number;
      }
      // One entry more than asked tells whether the conversation goes on in that direction.
      const before = (position: number | null, limit: number) =>
        sql<Entry>`SELECT id,length(text) AS chars FROM session_search_native_items
          WHERE ${kept} AND ${position === null ? sql`1` : sql`id<${position}`} ORDER BY id DESC LIMIT ${limit + 1}`;
      const after = (position: number, limit: number) =>
        sql<Entry>`SELECT id,length(text) AS chars FROM session_search_native_items
          WHERE ${kept} AND id>${position} ORDER BY id LIMIT ${limit + 1}`;
      let budget = MAX_PAGE_CHARS;
      const take = (entries: readonly Entry[], limit: number) => {
        const taken: number[] = [];
        for (const entry of entries.slice(0, limit)) {
          if (taken.length && entry.chars > budget) break;
          budget -= entry.chars;
          taken.push(entry.id);
        }
        return { taken, more: taken.length < entries.length };
      };
      const { from, limit } = input;
      let ids: readonly number[];
      let earlier: boolean;
      let later: boolean;
      const [anchor] =
        from && "around" in from
          ? yield* sql<Entry>`SELECT id,length(text) AS chars FROM session_search_native_items
              WHERE thread_id=${threadId} AND item_id=${from.around}`
          : [];
      if (anchor) {
        budget -= anchor.chars;
        const next = take(yield* after(anchor.id, Math.ceil(limit / 2)), Math.ceil(limit / 2));
        const previous = take(
          yield* before(anchor.id, Math.floor(limit / 2)),
          Math.floor(limit / 2),
        );
        ids = [...previous.taken.reverse(), anchor.id, ...next.taken];
        earlier = previous.more;
        later = next.more;
      } else if (from && "after" in from) {
        const page = take(yield* after(from.after, limit), limit);
        ids = page.taken;
        later = page.more;
        earlier = (yield* before(ids[0] ?? from.after + 1, 0)).length > 0;
      } else {
        const position = from && "before" in from ? from.before : null;
        const page = take(yield* before(position, limit), limit);
        ids = page.taken.reverse();
        earlier = page.more;
        later = position !== null && (yield* after(position - 1, 0)).length > 0;
      }
      const items = yield* sql<ExternalConversationItem>`
        SELECT id AS position,item_id AS "itemId",run_id AS "runId",role,text,at
        FROM session_search_native_items WHERE id IN (SELECT value FROM json_each(${JSON.stringify(ids)})) ORDER BY id`;
      return { found, revision: reading.revision, items, earlier, later };
    }).pipe(sql.withTransaction, NodeSqliteClient.readOnly);
    if (!page) return null;
    const { found, ...rest } = page;
    const { path, ...conversation } = found;
    // Whoever reads it decides whether to go on with the original, so this does not wait for a pass.
    const removedAt =
      conversation.sourceRemovedAt === null &&
      (yield* Effect.promise(() => isConversationFileGone(path)))
        ? DateTime.formatIso(yield* DateTime.now)
        : conversation.sourceRemovedAt;
    return {
      ...rest,
      conversation: { ...conversation, sourceRemovedAt: removedAt },
    } satisfies ExternalConversationPage;
  });

  return { state, setAccess, refresh, catalog, search, read };
});

export type ExternalHistory = Effect.Success<ReturnType<typeof make>>;
