import type { ThreadId } from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as PlanLiterals from "../persistence/PlanLiterals.ts";

/** The Host names each file after an id of its own. Files it shares are named by their content. */
const FILE_NAME = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\.[A-Za-z0-9]+)?/g;
/** Small enough to read between two requests, whatever its messages hold. */
const SCAN_ROWS = 500;

export interface HostFile {
  readonly fileName: string;
  readonly path: string;
  /** What the person's message calls it, or null when only its context names it. */
  readonly label: string | null;
}

/** The text of the Markdown link whose address holds the character at `at`. */
const linkLabel = (text: string, at: number): string | null => {
  const end = text.lastIndexOf("](", at);
  let depth = 0;
  for (let index = end - 1; index >= 0; index -= 1) {
    if (text[index] === "]") depth += 1;
    else if (text[index] === "[" && depth-- === 0) return text.slice(index + 1, end);
  }
  return null;
};

/**
 * A file without a path of its own, such as one dragged out of a web page, is saved by the Host
 * when the person attaches it. Messages name it by path and nothing else owns it, so it belongs
 * to the conversation it was sent in.
 */
export const read = Effect.fn("HostFiles.read")(function* (threadIds: ReadonlyArray<ThreadId>) {
  const { hostFilesDir } = yield* ServerConfig.ServerConfig;
  if (hostFilesDir === undefined || threadIds.length === 0) return [];
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fileSystem.exists(hostFilesDir))) return [];
  const saved = new Set(yield* fileSystem.readDirectory(hostFilesDir));
  const sql = yield* SqlClient.SqlClient;
  const messages = yield* sql<{ readonly text: string | null; readonly payload: string }>`
    SELECT json_extract(payload_json, '$.text') AS text, payload_json AS payload
    FROM orchestration_v2_projection_messages
    WHERE thread_id IN ${sql.in(threadIds)} AND role = 'user'
    ORDER BY created_at, message_id
  `;
  const files = new Map<string, HostFile>();
  for (const { text, payload } of messages)
    for (const [fileName] of payload.matchAll(FILE_NAME)) {
      if (!saved.has(fileName) || files.get(fileName)?.label) continue;
      const at = text?.indexOf(fileName) ?? -1;
      files.set(fileName, {
        fileName,
        path: path.join(hostFilesDir, fileName),
        label: at < 0 ? null : linkLabel(text!, at) || fileName,
      });
    }
  return [...files.values()];
});

/**
 * Deletes the files these conversations were sent, except those another conversation names too:
 * text copied from one chat to another carries the link along. Messages have no index for that,
 * so it reads them in pages and rests in between.
 */
export const remove = Effect.fn("HostFiles.remove")(function* (
  threadIds: ReadonlyArray<ThreadId>,
  rest: Effect.Effect<void>,
) {
  const files = new Map((yield* read(threadIds)).map((file) => [file.fileName, file]));
  const sql = yield* SqlClient.SqlClient;
  let after = 0;
  while (files.size > 0) {
    const [page] = yield* sql<{ readonly last: number | null }>`
      SELECT max(row_id) AS last FROM (
        SELECT rowid AS row_id FROM orchestration_v2_projection_messages
        WHERE rowid > ${after} ORDER BY rowid LIMIT ${PlanLiterals.limit(sql, SCAN_ROWS)}
      )
    `;
    if (!page || page.last === null) break;
    const named = yield* sql<{ readonly file_name: string }>`
      SELECT DISTINCT file.value AS file_name
      FROM orchestration_v2_projection_messages AS message,
        json_each(${JSON.stringify([...files.keys()])}) AS file
      WHERE message.rowid > ${after} AND message.rowid <= ${page.last}
        AND message.thread_id NOT IN ${sql.in(threadIds)}
        AND instr(message.payload_json, file.value) > 0
    `;
    for (const { file_name } of named) files.delete(file_name);
    after = page.last;
    yield* rest;
    yield* Effect.yieldNow;
  }
  const fileSystem = yield* FileSystem.FileSystem;
  yield* Effect.forEach(files.values(), (file) => fileSystem.remove(file.path, { force: true }), {
    discard: true,
  });
});
