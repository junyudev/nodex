// @effect-diagnostics nodeBuiltinImport:off
import { duringRuntimeStep } from "../platform/node/RuntimeWatchdog.ts";
import { isNativeSearchThreadId } from "../orchestration-v2/NativeSearchHistory.ts";
import { hash } from "node:crypto";
import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { Fragment } from "effect/sql/Statement";
import { searchKernel } from "@nodex/search-kernel/node";
import { nextSearchRow, searchPairToken, searchTermTag } from "./SessionSearchIndexTokens.ts";
import { searchableMessageText } from "@nodex/runtime-shared/searchableMessageText";
import {
  actionSearchText,
  searchableMessageItem,
  searchableRun,
  searchableThread,
} from "./SessionSearchSources.ts";
import * as PlanLiterals from "./PlanLiterals.ts";

type Sql = SqlClient.SqlClient;
type Lane = 0 | 1;
type StoredSegments = string | Uint8Array;
// A slice bounds its analysis time and the text its publication indexes. FTS5 pays a fixed cost
// per transaction, so queued work shares slices; a lone change still publishes at once.
const sliceItems = 128;
const sliceBudgetMs = 100;
const sliceText = 512 * 1024;

interface Cursor {
  readonly scan: 0 | 1 | 2;
  readonly message_at: string;
  readonly action_ordinal: number;
  readonly source_id: string;
}
interface DirtyThread extends Cursor {
  readonly thread_id: string;
  readonly revision: string;
  readonly eligible: number;
}
interface Key {
  readonly lane: Lane;
  readonly source_id: string;
}
interface Source {
  readonly row_id: number;
  readonly source_id: string;
  readonly user_role: number;
  readonly at: string;
  readonly ordinal: number;
  readonly text: string | null;
}
interface Item extends Key {
  readonly row_id: number;
  readonly user_role: number;
  readonly at: string;
  readonly digest: string;
  readonly segments: StoredSegments;
}
interface Facts {
  readonly at: string;
  readonly message_max: number;
  readonly action_max: number;
}
interface IndexedItem extends Item {
  readonly existed: boolean;
  /** The item's FTS rows, present when its words changed. */
  readonly document?: {
    readonly message: string;
    readonly action: string;
    readonly inventory: string;
  };
}
/** One bounded unit of work for one chat. Publication rewrites only these items' rows. */
export interface SearchIndexSlice {
  readonly thread: DirtyThread;
  readonly upserts: readonly IndexedItem[];
  readonly removals: readonly Key[];
  readonly processed: readonly Key[];
  readonly cursor: Cursor;
  /** The chat's ranking facts: absent when unchanged, null once it has no indexed items. */
  readonly facts?: Facts | null;
  /** Dictionary terms that enter or leave the whole index with this slice. */
  readonly addedTerms: readonly string[];
  readonly removedTerms: readonly string[];
  readonly finished: boolean;
}

export const searchThreadAdmission = (sql: Sql, threadIds?: readonly string[]) =>
  threadIds === undefined
    ? sql`1`
    : sql`thread_id IN (SELECT value FROM json_each(${JSON.stringify(threadIds)}))`;

const sources = (sql: Sql, threadId: string, lane: Lane, filter: Fragment) => {
  if (isNativeSearchThreadId(threadId)) {
    // Canonical column names let both history sources share the scan filters.
    return sql<Source>`WITH source AS (
      SELECT id AS row_id,item_id AS message_id,item_id AS source_id,item_id AS turn_item_id,at AS created_at,at,id AS ordinal,role AS type,role,text
      FROM session_search_native_items WHERE thread_id=${threadId}
        AND ${lane === 0 ? sql`role IN ('user','assistant')` : sql`role IN ('command_execution','file_change')`} AND ${filter}
    ) SELECT row_id,source_id,at,ordinal,role='user' AS user_role,text FROM source
      ORDER BY ${lane === 0 ? sql`at` : sql`ordinal`},source_id`;
  }
  const selection =
    lane === 0
      ? sql`SELECT rowid AS row_id,message_id AS source_id,role,streaming,payload_json,created_at AS at,0 AS ordinal
      FROM orchestration_v2_projection_messages WHERE thread_id=${threadId} AND ${filter}`
      : sql`SELECT rowid AS row_id,turn_item_id AS source_id,type,status,payload_json,updated_at AS at,ordinal,run_id
      FROM orchestration_v2_projection_turn_items WHERE thread_id=${threadId} AND ${filter}`;
  const message = lane === 0;
  const identity = message
    ? sql`LEFT JOIN orchestration_v2_projection_turn_items item ON item.rowid=(
      SELECT candidate.rowid FROM orchestration_v2_projection_turn_items candidate INDEXED BY orchestration_v2_message_item_identity_idx
      WHERE candidate.thread_id=${threadId} AND candidate.type IN ('user_message','assistant_message')
        AND CASE WHEN json_valid(candidate.payload_json) THEN json_extract(candidate.payload_json,'$.messageId') END=source.source_id
      ORDER BY candidate.ordinal DESC,candidate.turn_item_id LIMIT 1)`
    : sql``;
  const text = message
    ? sql`CASE WHEN item.rowid IS NOT NULL AND ${searchableMessageItem(sql)}
      AND source.streaming=0 AND source.role IN ('user','assistant') AND json_valid(source.payload_json)
      THEN CASE WHEN json_extract(source.payload_json,'$.notification') IS NULL
        AND json_type(source.payload_json,'$.text')='text' THEN json_extract(source.payload_json,'$.text') END END`
    : sql`CASE WHEN source.status='completed' THEN ${actionSearchText(sql, "source")} END`;
  const order = message ? sql`source.at` : sql`source.ordinal`;
  return sql<Source>`WITH source AS (${selection})
    SELECT source.row_id,source.source_id,source.at,source.ordinal,${message ? sql`source.role='user'` : sql`0`} AS user_role,
      CASE WHEN ${searchableRun(sql)} THEN ${text} END AS text
    FROM source ${identity}
    LEFT JOIN orchestration_v2_projection_runs run ON run.run_id=${message ? sql`item.run_id` : sql`source.run_id`}
    ORDER BY ${order},source.source_id`;
};

const readSource = (sql: Sql, threadId: string, key: Key) =>
  sources(
    sql,
    threadId,
    key.lane,
    key.lane === 0 ? sql`message_id=${key.source_id}` : sql`turn_item_id=${key.source_id}`,
  );

const scanSources = (sql: Sql, thread: DirtyThread, lane: Lane) =>
  sources(
    sql,
    thread.thread_id,
    lane,
    lane === 0
      ? sql`(created_at,message_id)>(${thread.message_at},${thread.source_id})
      ORDER BY created_at,message_id LIMIT ${PlanLiterals.limit(sql, sliceItems)}`
      : sql`type IN ('command_execution','file_change') AND (ordinal,turn_item_id)>(${thread.action_ordinal},${thread.source_id})
      ORDER BY ordinal,turn_item_id LIMIT ${PlanLiterals.limit(sql, sliceItems)}`,
  );

const keysJson = (keys: readonly Key[]) =>
  JSON.stringify(keys.map(({ lane, source_id }) => [lane, source_id]));
const keyIn = (sql: Sql, keys: readonly Key[]) =>
  sql`(lane,source_id) IN (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(${keysJson(keys)}))`;
const keyId = ({ lane, source_id }: Key) => `${lane}\0${source_id}`;

const readItems = Effect.fn("SessionSearch.readItems")(function* (
  sql: Sql,
  threadId: string,
  keys: readonly Key[],
) {
  if (!keys.length) return new Map<string, Item>();
  const rows = yield* sql<Item>`SELECT lane,source_id,row_id,user_role,at,digest,segments
    FROM session_search_items WHERE thread_id=${threadId} AND ${keyIn(sql, keys)}`;
  return new Map(rows.map((row) => [keyId(row), row]));
});

// Larger values can allocate a whole overflow page in the WITHOUT ROWID table.
const compression = { params: { [constants.ZSTD_c_compressionLevel]: 1 } };
function storeSegments(segments: string): StoredSegments {
  const bytes = Buffer.byteLength(segments);
  if (bytes < 768) return segments;
  const compressed = zstdCompressSync(segments, compression);
  return compressed.length < bytes ? compressed : segments;
}
const readSegments = (segments: StoredSegments) =>
  typeof segments === "string" ? segments : zstdDecompressSync(segments).toString("utf8");

/** Dictionary terms are whole segments of four or more characters. */
function collectTerms(segments: string, into: Set<string>) {
  for (const segment of segments.split(" "))
    if (segment.length >= 4 && Array.from(segment).length >= 4) into.add(segment);
}

/** Tagged words feed word lookups; adjacent pairs answer short two-word phrases. */
function itemDocument(lane: Lane, segments: string) {
  const tag = searchTermTag(lane === 0 ? "message" : "action");
  const inventory = new Set<string>();
  let previous = "";
  for (const segment of segments.split(" ")) {
    inventory.add(tag + segment);
    if (segment.length < 4 || segment.length >= 4000) {
      previous = "";
      continue;
    }
    if (previous) inventory.add(searchPairToken(previous, segment));
    previous = segment;
  }
  return {
    message: lane === 0 ? segments : "",
    action: lane === 1 ? segments : "",
    inventory: [...inventory].join(" "),
  };
}

const quote = (token: string) => `"${token.replaceAll('"', '""')}"`;

/** New terms not yet in the dictionary. */
const unknownTerms = (sql: Sql, terms: readonly string[]) =>
  sql<{
    readonly term: string;
  }>`SELECT candidate.value AS term FROM json_each(${JSON.stringify(terms)}) candidate
    WHERE NOT EXISTS(SELECT 1 FROM session_search_terms known WHERE known.term=candidate.value)`;

/** Terms whose only occurrences are in the replaced items. Usually the first posting answers. */
const orphanedTerms = (
  sql: Sql,
  threadId: string,
  terms: readonly string[],
  replaced: readonly Key[],
) => {
  const occurrences = terms.map((term) => [
    term,
    (["message", "action"] as const)
      .map((field) => quote(searchTermTag(field) + term))
      .join(" OR "),
  ]);
  return sql<{ readonly term: string }>`WITH replaced(doc) AS MATERIALIZED (
      SELECT doc FROM session_search_items WHERE thread_id=${threadId} AND ${keyIn(sql, replaced)}
    ) SELECT json_extract(candidate.value,'$[0]') AS term FROM json_each(${JSON.stringify(occurrences)}) candidate
    WHERE NOT EXISTS(SELECT 1 FROM session_search_inventory
      WHERE session_search_inventory MATCH json_extract(candidate.value,'$[1]')
        AND rowid NOT IN (SELECT doc FROM replaced))`;
};

function withItems(base: Facts, items: readonly Item[]): Facts {
  let { at, message_max, action_max } = base;
  for (const item of items) {
    if (item.at > at) at = item.at;
    if (item.lane === 0) message_max = Math.max(message_max, item.row_id);
    else action_max = Math.max(action_max, item.row_id);
  }
  return { at, message_max, action_max };
}
const emptyFacts: Facts = { at: "", message_max: 0, action_max: 0 };
const sameFacts = (left: Facts, right: Facts) =>
  left.at === right.at &&
  left.message_max === right.message_max &&
  left.action_max === right.action_max;

/**
 * Prepare against a read snapshot: WASM analysis and every lookup that decides the dictionary
 * and ranking facts run here on the worker, so publication only writes the changed rows.
 */
export const prepareSearchIndexSlice = Effect.fn("SessionSearch.prepareIndex")(function* (
  sql: Sql,
  threadIds?: readonly string[],
) {
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const [thread] = yield* sql<DirtyThread>`SELECT dirty.*,EXISTS(
        SELECT 1 FROM orchestration_v2_projection_threads thread
        WHERE thread.thread_id=dirty.thread_id AND ${searchableThread(sql, "thread")}
       ) OR EXISTS(SELECT 1 FROM session_search_native_threads native WHERE native.thread_id=dirty.thread_id)
      AS eligible FROM session_search_dirty dirty WHERE ${searchThreadAdmission(sql, threadIds)}
      ORDER BY scan DESC,thread_id LIMIT 1`;
      if (!thread) return null;
      const threadId = thread.thread_id;
      const upserts: IndexedItem[] = [];
      const removals: Key[] = [];
      const processed: Key[] = [];
      const added = new Set<string>();
      const dropped = new Set<string>();
      let shrinks = false;
      const start = performance.now();
      let text = 0;
      const spent = () => text >= sliceText || performance.now() - start >= sliceBudgetMs;
      const remove = (item: Item) => {
        const segments = readSegments(item.segments);
        removals.push({ lane: item.lane, source_id: item.source_id });
        collectTerms(segments, dropped);
        text += segments.length;
        shrinks = true;
      };
      const analyze = (key: Key, row: Source | undefined, stored: Item | undefined) => {
        if (typeof row?.text !== "string") {
          if (stored) remove(stored);
          return;
        }
        const digest = hash(
          "sha256",
          `${searchKernel().analyzerVersion()}:${row.text}`,
          "base64url",
        );
        const facts = { row_id: row.row_id, user_role: row.user_role, at: row.at };
        if (stored && (stored.at > facts.at || stored.row_id > facts.row_id)) shrinks = true;
        if (stored?.digest === digest) {
          if (
            stored.row_id !== facts.row_id ||
            stored.user_role !== facts.user_role ||
            stored.at !== facts.at
          )
            upserts.push({ ...stored, ...facts, existed: true });
          return;
        }
        const source = row.text;
        const segments = duringRuntimeStep("search.index", () =>
          searchKernel().indexText(key.lane === 0 ? searchableMessageText(source) : source),
        );
        if (!segments) {
          if (stored) remove(stored);
          return;
        }
        collectTerms(segments, added);
        if (stored) collectTerms(readSegments(stored.segments), dropped);
        text += segments.length;
        upserts.push({
          ...key,
          ...facts,
          digest,
          segments: storeSegments(segments),
          existed: stored !== undefined,
          document: itemDocument(key.lane, segments),
        });
      };

      let cursor: Cursor = thread;
      let finished: boolean;
      if (!thread.eligible) {
        const items = yield* sql<Item>`SELECT lane,source_id,row_id,user_role,at,digest,segments
          FROM session_search_items WHERE thread_id=${threadId} LIMIT ${PlanLiterals.limit(sql, sliceItems + 1)}`;
        for (const item of items.slice(0, sliceItems)) {
          remove(item);
          if (spent()) break;
        }
        finished = removals.length === items.length;
      } else {
        const keys = yield* sql<Key>`SELECT lane,source_id FROM session_search_changes
          WHERE thread_id=${threadId} ORDER BY lane,source_id LIMIT ${PlanLiterals.limit(sql, sliceItems + 1)}`;
        if (keys.length) {
          const batch = keys.slice(0, sliceItems);
          const stored = yield* readItems(sql, threadId, batch);
          for (const key of batch) {
            const [row] = yield* readSource(sql, threadId, key);
            analyze(key, row, stored.get(keyId(key)));
            processed.push(key);
            if (spent()) break;
          }
          finished = thread.scan === 2 && processed.length === keys.length;
        } else if (thread.scan !== 2) {
          const lane = thread.scan;
          const rows = yield* scanSources(sql, thread, lane);
          const stored = yield* readItems(
            sql,
            threadId,
            rows.map(({ source_id }) => ({ lane, source_id })),
          );
          let count = 0;
          for (const row of rows) {
            const key = { lane, source_id: row.source_id };
            analyze(key, row, stored.get(keyId(key)));
            count++;
            if (spent()) break;
          }
          const last = rows[count - 1];
          const advance = !last || (rows.length < sliceItems && count === rows.length);
          cursor = advance
            ? { scan: lane === 0 ? 1 : 2, message_at: "", action_ordinal: -1, source_id: "" }
            : {
                scan: lane,
                message_at: last.at,
                action_ordinal: last.ordinal,
                source_id: last.source_id,
              };
          finished = cursor.scan === 2;
        } else finished = true;
      }

      // Terms still present through a replacement item stay; the rest may leave the index.
      for (const term of added) dropped.delete(term);
      const replaced = [...removals, ...upserts.filter((item) => item.existed && item.document)];
      const addedTerms = added.size ? yield* unknownTerms(sql, [...added]) : [];
      const removedTerms = dropped.size
        ? yield* orphanedTerms(sql, threadId, [...dropped], replaced)
        : [];

      // Growth folds into the current facts; only a removal or a lowered item rereads the chat.
      let facts: Facts | null | undefined;
      if (!thread.eligible) facts = finished ? null : undefined;
      else if (upserts.length || removals.length) {
        const [current] = yield* sql<Facts>`SELECT at,message_max,action_max
          FROM session_search_threads WHERE thread_id=${threadId}`;
        let next: Facts | null = withItems(current ?? emptyFacts, upserts);
        if (shrinks) {
          const [rest] = yield* sql<Facts & { readonly items: number }>`SELECT COUNT(*) AS items,
            COALESCE(MAX(at),'') AS at,COALESCE(MAX(CASE WHEN lane=0 THEN row_id END),0) AS message_max,
            COALESCE(MAX(CASE WHEN lane=1 THEN row_id END),0) AS action_max
            FROM session_search_items WHERE thread_id=${threadId}
              AND NOT ${keyIn(sql, [...removals, ...upserts])}`;
          next = rest!.items || upserts.length ? withItems(rest!, upserts) : null;
        }
        if (next ? !current || !sameFacts(next, current) : current) facts = next;
      }
      return {
        thread,
        upserts,
        removals,
        processed,
        cursor,
        ...(facts === undefined ? {} : { facts }),
        addedTerms: addedTerms.map(({ term }) => term),
        removedTerms: removedTerms.map(({ term }) => term),
        finished,
      } satisfies SearchIndexSlice;
    }),
  );
});

const publishItems = Effect.fn("SessionSearch.publishItems")(function* (
  sql: Sql,
  slice: SearchIndexSlice,
) {
  const threadId = slice.thread.thread_id;
  const item = (key: Key) =>
    sql`thread_id=${threadId} AND lane=${key.lane} AND source_id=${key.source_id}`;
  const removeDocument = (key: Key) =>
    Effect.gen(function* () {
      const doc = sql`(SELECT doc FROM session_search_items WHERE ${item(key)})`;
      yield* sql`DELETE FROM session_search_words WHERE rowid=${doc}`;
      yield* sql`DELETE FROM session_search_inventory WHERE rowid=${doc}`;
    });
  const { facts } = slice;
  if (facts)
    yield* sql`INSERT INTO session_search_threads(thread_id,at,message_max,action_max)
      VALUES(${threadId},${facts.at},${facts.message_max},${facts.action_max})
      ON CONFLICT(thread_id) DO UPDATE SET at=excluded.at,message_max=excluded.message_max,action_max=excluded.action_max`;
  for (const key of slice.removals) {
    yield* removeDocument(key);
    yield* sql`DELETE FROM session_search_items WHERE ${item(key)}`;
  }
  for (const upsert of slice.upserts) {
    const { document, existed, lane, source_id, row_id, user_role, at, digest, segments } = upsert;
    if (existed && document) yield* removeDocument(upsert);
    // An item keeps its row for life; a new one takes the chat's next sequence.
    yield* sql`INSERT INTO session_search_items(thread_id,lane,source_id,doc,row_id,user_role,at,digest,segments)
      SELECT ${threadId},${lane},${source_id},${nextSearchRow(sql, "chat")},${row_id},${user_role},${at},${digest},${segments}
      FROM session_search_threads chat WHERE chat.thread_id=${threadId}
      ON CONFLICT(thread_id,lane,source_id) DO UPDATE SET
        row_id=excluded.row_id,user_role=excluded.user_role,at=excluded.at,digest=excluded.digest,segments=excluded.segments`;
    if (!existed)
      yield* sql`UPDATE session_search_threads SET next_item=next_item+1 WHERE thread_id=${threadId}`;
    if (!document) continue;
    yield* sql`INSERT INTO session_search_words(rowid,message,action)
      SELECT doc,${document.message},${document.action} FROM session_search_items WHERE ${item(upsert)}`;
    yield* sql`INSERT INTO session_search_inventory(rowid,tokens)
      SELECT doc,${document.inventory} FROM session_search_items WHERE ${item(upsert)}`;
  }
  if (facts === null) yield* sql`DELETE FROM session_search_threads WHERE thread_id=${threadId}`;
  // The dictionary lists every term in the index, so loose queries expand without reading postings.
  if (slice.addedTerms.length)
    yield* sql`INSERT INTO session_search_terms(term)
      SELECT value FROM json_each(${JSON.stringify(slice.addedTerms)}) WHERE 1 ON CONFLICT DO NOTHING`;
  if (slice.removedTerms.length)
    yield* sql`DELETE FROM session_search_terms
      WHERE term IN (SELECT value FROM json_each(${JSON.stringify(slice.removedTerms)}))`;
  if (slice.processed.length)
    yield* sql`DELETE FROM session_search_changes WHERE thread_id=${threadId} AND ${keyIn(sql, slice.processed)}`;
  if (!slice.finished) {
    const { cursor } = slice;
    yield* sql`UPDATE session_search_dirty SET revision=hex(randomblob(16)),scan=${cursor.scan},message_at=${cursor.message_at},
      action_ordinal=${cursor.action_ordinal},source_id=${cursor.source_id} WHERE thread_id=${threadId}`;
    return;
  }
  if (!slice.thread.eligible)
    yield* sql`DELETE FROM session_search_changes WHERE thread_id=${threadId}`;
  yield* sql`DELETE FROM session_search_dirty WHERE thread_id=${threadId}`;
});

/** The revision fences concurrent canonical writes, other builders and interrupted batches. */
export const publishSearchIndexSlice = Effect.fn("SessionSearch.publishIndex")(function* (
  sql: Sql,
  slice: SearchIndexSlice,
) {
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const [current] = yield* sql`SELECT 1 FROM session_search_dirty
        WHERE thread_id=${slice.thread.thread_id} AND revision=${slice.thread.revision}`;
      if (!current) return false;
      yield* publishItems(sql, slice);
      return true;
    }),
  );
});
