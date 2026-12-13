import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { searchableThread } from "../SessionSearchSources.ts";

/**
 * Index each message and command as its own row instead of one document per chat, so a change
 * rewrites only the items it touched. The derived tables are replaced and every searchable chat
 * is queued for a background rebuild; canonical history and its change triggers are unchanged.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const table of ["words", "inventory", "threads", "items", "terms"])
    yield* sql`DROP TABLE ${sql(`session_search_${table}`)}`;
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

  yield* sql`DELETE FROM session_search_changes`;
  const rescan = sql`ON CONFLICT(thread_id) DO UPDATE SET revision=excluded.revision,scan=0,
    message_at='',action_ordinal=-1,source_id=''`;
  yield* sql`INSERT INTO session_search_dirty(thread_id,scan)
    SELECT thread_id,0 FROM orchestration_v2_projection_threads thread
    WHERE ${searchableThread(sql, "thread")} ${rescan}`;
  yield* sql`INSERT INTO session_search_dirty(thread_id,scan)
    SELECT thread_id,0 FROM session_search_native_threads WHERE 1 ${rescan}`;
});
