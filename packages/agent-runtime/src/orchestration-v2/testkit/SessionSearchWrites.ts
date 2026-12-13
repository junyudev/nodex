// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import * as NodeSqliteClient from "@nodex/runtime-shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../../persistence/Migrations.ts";
import { indexSessionSearchBatch } from "../../persistence/SessionSearchProjection.ts";

const at = "2026-10-01T00:00:00.000Z";

/** Deterministic prose whose common words recur across items, as they do in real transcripts. */
export function makeSearchText(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  const syllables = [
    "ka",
    "lo",
    "mi",
    "ren",
    "sto",
    "vel",
    "dra",
    "pin",
    "qua",
    "tor",
    "zen",
    "fi",
  ];
  const vocabulary = Array.from({ length: 20_000 }, () =>
    Array.from(
      { length: 2 + Math.floor(next() * 3) },
      () => syllables[Math.floor(next() * syllables.length)],
    ).join(""),
  );
  return (characters: number) => {
    const words: string[] = [];
    let length = 0;
    while (length < characters) {
      const word = vocabulary[Math.floor(vocabulary.length * next() ** 3)]!;
      words.push(word);
      length += word.length + 1;
    }
    return words.join(" ");
  };
}

export const insertSearchThread = (threadId: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({ thread_id: threadId, project_id: "project:a", title: "Large chat", default_provider: "codex", provider_instance_id: "codex", runtime_mode: "full-access", interaction_mode: "default", created_at: at, updated_at: at, payload_json: "{}" })}`,
  );

export const insertSearchMessage = (
  threadId: string,
  messageId: string,
  ordinal: number,
  text: string,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({ message_id: messageId, thread_id: threadId, role: "assistant", streaming: 0, created_at: at, updated_at: at, payload_json: JSON.stringify({ text }) })}`;
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items ${sql.insert({ turn_item_id: `item:${messageId}`, thread_id: threadId, type: "assistant_message", status: "completed", ordinal, updated_at: at, payload_json: JSON.stringify({ messageId }) })}`;
  });

export const insertSearchCommand = (threadId: string, id: string, ordinal: number, input: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql`INSERT INTO orchestration_v2_projection_turn_items ${sql.insert({ turn_item_id: id, thread_id: threadId, type: "command_execution", status: "completed", ordinal, updated_at: at, payload_json: JSON.stringify({ input, output: "done" }) })}`,
  );

/** Alternate long Agent replies and command lines; returns the searchable characters seeded. */
export const seedLargeSearchChat = Effect.fn("SessionSearchWrites.seed")(function* (
  threadId: string,
  items: number,
) {
  const text = makeSearchText(7);
  yield* insertSearchThread(threadId);
  let characters = 0;
  for (let index = 0; index < items; index++) {
    const body = index % 2 === 0 ? text(6_000) : `vp run ${text(1_400)}`;
    characters += body.length;
    yield* index % 2 === 0
      ? insertSearchMessage(threadId, `${threadId}:message:${index}`, index, body)
      : insertSearchCommand(threadId, `${threadId}:command:${index}`, index, body);
  }
  return characters;
});

const indexAll = indexSessionSearchBatch().pipe(Effect.repeat({ until: (active) => !active }));

/** Checkpoints are off, so the WAL holds exactly the pages indexing wrote since the truncation. */
const indexWalBytes = (wal: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`;
    yield* indexAll;
    return NodeFS.existsSync(wal) ? NodeFS.statSync(wal).size : 0;
  });

export interface SearchWriteMeasurement {
  readonly characters: number;
  readonly initialBytes: number;
  readonly changeBytes: readonly number[];
}

/**
 * Index a chat of `items` long replies and command lines on a file-backed WAL database, then
 * finish `changes` commands in it one at a time, indexing after each like the background worker
 * does. Reports the WAL bytes indexing wrote; canonical writes are checkpointed away first.
 */
export const measureSearchIndexWrites = Effect.fn("SessionSearchWrites.measure")(function* ({
  items,
  changes,
}: {
  readonly items: number;
  readonly changes: number;
}) {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "nodex-search-writes-"));
  const filename = NodePath.join(directory, "runtime.sqlite");
  return yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA journal_mode=WAL`;
    yield* sql`PRAGMA wal_autocheckpoint=0`;
    // Durability does not change which pages a commit writes.
    yield* sql`PRAGMA synchronous=OFF`;
    yield* runMigrations();
    const characters = yield* seedLargeSearchChat("thread:large", items);
    const initialBytes = yield* indexWalBytes(`${filename}-wal`);
    const text = makeSearchText(11);
    const changeBytes: number[] = [];
    for (let index = 0; index < changes; index++) {
      yield* insertSearchCommand(
        "thread:large",
        `finished:${index}`,
        items + index,
        `vp test ${text(120)}`,
      );
      changeBytes.push(yield* indexWalBytes(`${filename}-wal`));
    }
    return { characters, initialBytes, changeBytes } satisfies SearchWriteMeasurement;
  }).pipe(
    Effect.provide(NodeSqliteClient.layer({ filename })),
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true }))),
  );
});

// `node --import tsx src/orchestration-v2/testkit/SessionSearchWrites.ts` measures a
// 1,000-item, multi-megabyte chat and 50 finished commands.
if (process.argv[1] && import.meta.url === NodeUrl.pathToFileURL(process.argv[1]).href) {
  const { characters, initialBytes, changeBytes } = await Effect.runPromise(
    measureSearchIndexWrites({ items: 1_000, changes: 50 }),
  );
  const total = changeBytes.reduce((sum, bytes) => sum + bytes, 0);
  console.log(
    JSON.stringify({
      characters,
      initialBytes,
      changes: changeBytes.length,
      changeBytesTotal: total,
      changeBytesMean: Math.round(total / changeBytes.length),
      changeBytesMax: Math.max(...changeBytes),
    }),
  );
}
