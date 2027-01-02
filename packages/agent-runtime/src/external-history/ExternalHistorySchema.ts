import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * External history has a store of its own, so reading it never competes with Agents for the
 * execution store's writer, and withdrawing access deletes one file with everything in it.
 *
 * The `session_search_*` tables are the execution store's search tables, which lets one search
 * implementation serve both. `ExternalHistory.test.ts` fails when the two drift apart.
 */
const SCHEMA_VERSION = 1;

export const installExternalHistorySchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [current] = yield* sql<{ readonly user_version: number }>`PRAGMA user_version`;
  if (current?.user_version === SCHEMA_VERSION) return;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`CREATE TABLE external_history_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID`;
      yield* sql`CREATE TABLE external_conversations(
        id TEXT PRIMARY KEY, thread_id TEXT NOT NULL UNIQUE, home TEXT NOT NULL, path TEXT NOT NULL,
        size INTEGER NOT NULL, mtime_ms REAL NOT NULL, position TEXT NOT NULL,
        title TEXT, cwd TEXT, branch TEXT, created_at TEXT, updated_at TEXT,
        source_removed_at TEXT) WITHOUT ROWID`;
      yield* sql`CREATE INDEX external_conversations_recent ON external_conversations(updated_at DESC,id)`;

      // The search code asks these two whether an id is an execution root. Here none is.
      yield* sql`CREATE TABLE orchestration_v2_projection_threads(
        thread_id TEXT PRIMARY KEY, deleted_at TEXT, payload_json TEXT NOT NULL)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_metadata(
        projection_name TEXT PRIMARY KEY, schema_version INTEGER NOT NULL,
        last_sequence INTEGER NOT NULL, updated_at TEXT NOT NULL)`;

      yield* sql`CREATE TABLE session_search_dirty(
        thread_id TEXT PRIMARY KEY, revision TEXT NOT NULL DEFAULT (hex(randomblob(16))),
        scan INTEGER NOT NULL DEFAULT 2, message_at TEXT NOT NULL DEFAULT '',
        action_ordinal INTEGER NOT NULL DEFAULT -1, source_id TEXT NOT NULL DEFAULT '') WITHOUT ROWID`;
      yield* sql`CREATE INDEX session_search_dirty_priority ON session_search_dirty(scan DESC,thread_id)`;
      yield* sql`CREATE TABLE session_search_changes(
        thread_id TEXT NOT NULL, lane INTEGER NOT NULL, source_id TEXT NOT NULL,
        PRIMARY KEY(thread_id,lane,source_id)) WITHOUT ROWID`;
      yield* sql`CREATE TABLE session_search_threads(
        id INTEGER PRIMARY KEY, thread_id TEXT NOT NULL UNIQUE, next_item INTEGER NOT NULL DEFAULT 0,
        at TEXT NOT NULL, message_max INTEGER NOT NULL, action_max INTEGER NOT NULL)`;
      yield* sql`CREATE TABLE session_search_items(
        thread_id TEXT NOT NULL, lane INTEGER NOT NULL, source_id TEXT NOT NULL, doc INTEGER NOT NULL,
        row_id INTEGER NOT NULL, user_role INTEGER NOT NULL, at TEXT NOT NULL, digest TEXT NOT NULL,
        segments BLOB NOT NULL, PRIMARY KEY(thread_id,lane,source_id)) WITHOUT ROWID`;
      yield* sql`CREATE VIRTUAL TABLE session_search_words USING fts5(
        message, action, content='', contentless_delete=1, tokenize="ascii tokenchars '#*'")`;
      yield* sql`CREATE VIRTUAL TABLE session_search_inventory USING fts5(
        tokens, content='', contentless_delete=1, detail=none, tokenize="ascii tokenchars '#*'")`;
      yield* sql`CREATE TABLE session_search_terms(term TEXT PRIMARY KEY) WITHOUT ROWID`;
      yield* sql`CREATE TABLE session_search_native_threads(
        thread_id TEXT PRIMARY KEY, revision TEXT NOT NULL, cursor TEXT, complete INTEGER NOT NULL DEFAULT 0
      ) WITHOUT ROWID`;
      yield* sql`CREATE TABLE session_search_native_items(
        id INTEGER PRIMARY KEY, thread_id TEXT NOT NULL, item_id TEXT NOT NULL, run_id TEXT NOT NULL,
        role TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL, UNIQUE(thread_id,item_id))`;
      yield* sql`CREATE INDEX session_search_native_scan ON session_search_native_items(thread_id,at,item_id)`;
      for (const operation of ["insert", "update", "delete"] as const) {
        const row = operation === "delete" ? "old" : "new";
        const mark = (source: "old" | "new") =>
          `INSERT INTO session_search_changes(thread_id,lane,source_id)
            VALUES(${source}.thread_id,CASE WHEN ${source}.role IN ('user','assistant') THEN 0 ELSE 1 END,${source}.item_id)
            ON CONFLICT DO NOTHING;`;
        yield* sql.unsafe(`CREATE TRIGGER session_search_native_${operation}
          AFTER ${operation.toUpperCase()} ON session_search_native_items BEGIN
          INSERT INTO session_search_dirty(thread_id) VALUES(${row}.thread_id)
            ON CONFLICT(thread_id) DO UPDATE SET revision=excluded.revision;
          ${mark(row)}
          ${operation === "update" ? mark("old") : ""}
        END`);
      }
      // Items of one conversation are read in the order its file holds them.
      yield* sql`CREATE INDEX external_items_order ON session_search_native_items(thread_id,id)`;
      yield* sql.unsafe(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    }),
  );
});
