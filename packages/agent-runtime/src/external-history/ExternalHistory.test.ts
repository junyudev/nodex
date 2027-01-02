import { assert, describe, it } from "@effect/vitest";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqliteClient from "@nodex/runtime-shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { make, type ExternalConversation, type ExternalHistory } from "./ExternalHistory.ts";
import { installExternalHistorySchema } from "./ExternalHistorySchema.ts";
import { claudeTranscript } from "./testkit/ClaudeTranscripts.ts";

type Transcript = ReturnType<typeof claudeTranscript>;
const at = "2026-10-01T00:00:00.000Z";

const withHistory = <A, E>(
  use: (input: {
    readonly directory: string;
    readonly home: string;
    readonly filename: string;
    readonly history: ExternalHistory;
    /** Writes a session file, in the home unless told otherwise. */
    readonly write: (chat: Transcript, home?: string) => Effect.Effect<string>;
    readonly pass: (
      ...homes: readonly string[]
    ) => Effect.Effect<readonly ExternalConversation[], unknown>;
    readonly find: (query: string) => Effect.Effect<readonly string[], unknown>;
  }) => Effect.Effect<A, E, SqlClient.SqlClient>,
) =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "nodex-external-"))),
      (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
    );
    const home = NodePath.join(directory, "claude");
    const filename = NodePath.join(directory, "external-history.sqlite");
    const history = yield* make({ filename, scope: yield* Scope.Scope, minPassIntervalMs: 0 });
    const write = (chat: Transcript, target = home) =>
      Effect.promise(async () => {
        const folder = NodePath.join(target, "projects", "-w");
        await NodeFSP.mkdir(folder, { recursive: true });
        const path = NodePath.join(folder, `${chat.sessionId}.jsonl`);
        await NodeFSP.writeFile(path, chat.text());
        return path;
      });
    const pass = (...homes: readonly string[]) =>
      Effect.gen(function* () {
        const input = { homes: homes.length ? homes : [home] };
        yield* history.refresh(input);
        yield* history.state(input).pipe(
          Effect.repeat({
            while: (state) => state.access === "granted" && state.scan !== null,
            schedule: Schedule.spaced("20 millis"),
          }),
        );
        return yield* history.catalog();
      });
    const find = (query: string) =>
      Effect.gen(function* () {
        const conversations = yield* history.catalog();
        const page = yield* history.search({
          query,
          threadIds: conversations.map(({ threadId }) => threadId),
        });
        return page.items.map(
          ({ threadId }) => conversations.find((entry) => entry.threadId === threadId)!.title,
        );
      });
    return yield* use({ directory, home, filename, history, write, pass, find });
  }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory));

const chatAbout = (title: string, answer: string) => {
  const chat = claudeTranscript();
  chat.prompt(title);
  chat.answer({ type: "text", text: answer });
  return chat;
};

describe("External history", () => {
  it.live("reads nothing until it may, and deletes everything when it no longer may", () =>
    withHistory(({ directory, home, write, pass, find, history }) =>
      Effect.gen(function* () {
        const state = () => history.state({ homes: [home] });
        assert.deepEqual(yield* state(), { access: "unset", found: false });
        yield* write(chatAbout("Plan the trip", "Take the night train to Lisbon."));
        assert.deepEqual(yield* pass(), []);
        assert.deepEqual(yield* state(), { access: "unset", found: true });
        assert.deepEqual(yield* Effect.promise(() => NodeFSP.readdir(directory)), ["claude"]);

        yield* history.setAccess(true);
        const granted = { access: "granted", scan: null, failed: 0 } as const;
        assert.deepEqual(yield* state(), { ...granted, covered: false });
        assert.equal((yield* pass()).length, 1);
        assert.deepEqual(yield* state(), { ...granted, covered: true });
        assert.deepEqual(yield* find("night train"), ["Plan the trip"]);

        yield* history.setAccess(false);
        assert.deepEqual(yield* state(), { access: "unset", found: true });
        assert.deepEqual(yield* Effect.promise(() => NodeFSP.readdir(directory)), ["claude"]);
        assert.deepEqual(yield* find("night train"), []);
      }),
    ),
  );

  it.live("shows each conversation once, whoever ran or copied it", () =>
    withHistory(({ directory, home, write, pass, history }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const thread = (id: string) =>
          sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({ thread_id: id, project_id: "project:a", title: id, default_provider: "claudeAgent", provider_instance_id: "claudeAgent", runtime_mode: "full-access", interaction_mode: "default", created_at: at, updated_at: at, payload_json: "{}" })}`;
        const ran = chatAbout("Run by Nodex", "one");
        const imported = chatAbout("Imported", "two");
        const terminal = chatAbout("From a terminal", "three");
        yield* thread("thread:ran");
        yield* sql`INSERT INTO orchestration_v2_projection_provider_threads ${sql.insert({ provider_thread_id: "provider:ran", provider: "claudeAgent", provider_instance_id: "claudeAgent", thread_id: "thread:ran", status: "idle", updated_at: at, payload_json: JSON.stringify({ nativeThreadRef: { nativeId: ran.sessionId } }) })}`;
        yield* thread("thread:imported");
        yield* sql`INSERT INTO orchestration_v2_native_imports ${sql.insert({ command_id: "command:import", thread_id: "thread:imported", backend_kind: "claude", source_home: home, source_native_thread_id: imported.sessionId, request_json: "{}", phase: "complete", created_at: at, updated_at: at })}`;
        for (const chat of [ran, imported, terminal]) yield* write(chat);

        // A copied home holds the same conversation again, and a subagent's work has its own file.
        const copy = NodePath.join(directory, "copy");
        const longer = claudeTranscript({ sessionId: terminal.sessionId });
        longer.prompt("From a terminal, continued");
        const copied = yield* write(longer, copy);
        const later = new Date(Date.now() + 60_000);
        yield* Effect.promise(async () => {
          await NodeFSP.utimes(copied, later, later);
          const subagents = NodePath.join(home, "projects", "-w", terminal.sessionId, "subagents");
          await NodeFSP.mkdir(subagents, { recursive: true });
          const child = chatAbout("Subagent", "four");
          await NodeFSP.writeFile(NodePath.join(subagents, "agent-1.jsonl"), child.text());
        });

        yield* history.setAccess(true);
        const titles = (found: readonly ExternalConversation[]) => found.map(({ title }) => title);
        assert.deepEqual(titles(yield* pass(home, copy)), ["From a terminal, continued"]);

        // Deleting the copy leaves the original as the only one. Deleting a chat Nodex ran does not
        // bring back what the person deleted.
        yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at=${at}`;
        assert.deepEqual(titles(yield* pass(home, copy)).sort(), [
          "From a terminal, continued",
          "Imported",
        ]);

        // An import counts at once, before another pass has noticed it.
        yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at=NULL`;
        assert.deepEqual(titles(yield* history.catalog()), ["From a terminal, continued"]);
        assert.deepEqual(titles(yield* pass(home)), ["From a terminal"]);
      }),
    ),
  );

  it.live("follows a growing file, a rewind and a rewritten one, and keeps a removed one", () =>
    withHistory(({ write, pass, find, history }) =>
      Effect.gen(function* () {
        const chat = chatAbout("Water the garden", "Ferns want shade.");
        yield* history.setAccess(true);
        const path = yield* write(chat);
        yield* pass();
        const revision = () =>
          history
            .read({ id: chat.sessionId, limit: 10 })
            .pipe(Effect.map((page) => page?.revision));
        const first = yield* revision();

        const anchor = chat.prompt("What about tulips?");
        chat.answer({ type: "text", text: "Tulips need a cold winter." });
        // The last line is still being written.
        yield* Effect.promise(() =>
          NodeFSP.writeFile(path, `${chat.text()}{"type":"user","message":{"content":"half`),
        );
        yield* pass();
        assert.deepEqual(yield* find("cold winter"), ["Water the garden"]);
        assert.equal(yield* revision(), first);

        chat.prompt("What about orchids?", { parentUuid: anchor });
        yield* write(chat);
        yield* pass();
        assert.deepEqual(yield* find("cold winter"), []);
        assert.deepEqual(yield* find("orchids"), ["Water the garden"]);

        const rewritten = claudeTranscript({ sessionId: chat.sessionId });
        rewritten.prompt("Paint the fence");
        rewritten.answer({ type: "text", text: "Use a weatherproof stain." });
        yield* write(rewritten);
        yield* pass();
        assert.deepEqual(yield* find("orchids"), []);
        assert.deepEqual(yield* find("weatherproof"), ["Paint the fence"]);
        assert.notEqual(yield* revision(), first);

        yield* Effect.promise(() => NodeFSP.rm(path));
        // Reading it tells at once, before a pass has noticed.
        const reading = yield* history.read({ id: chat.sessionId, limit: 10 });
        assert.isString(reading?.conversation.sourceRemovedAt);
        const [kept] = yield* pass();
        assert.isString(kept?.sourceRemovedAt);
        assert.deepEqual(yield* find("weatherproof"), ["Paint the fence"]);
        yield* write(rewritten);
        assert.isNull((yield* pass())[0]?.sourceRemovedAt);
      }),
    ),
  );

  it.live("pages through a conversation from either end and around a message", () =>
    withHistory(({ write, pass, history }) =>
      Effect.gen(function* () {
        const chat = claudeTranscript();
        const ids = Array.from({ length: 9 }, (_, index) => chat.prompt(`message ${index}`));
        chat.answer({ type: "tool_use", name: "Bash", input: { command: "ls" } });
        yield* history.setAccess(true);
        yield* write(chat);
        yield* pass();
        const read = (input: Omit<Parameters<ExternalHistory["read"]>[0], "id" | "messagesOnly">) =>
          history.read({ id: chat.sessionId, messagesOnly: true, ...input }).pipe(
            Effect.map((page) => ({
              texts: page!.items.map(({ text }) => Number(text.split(" ")[1])),
              positions: page!.items.map(({ position }) => position),
              earlier: page!.earlier,
              later: page!.later,
            })),
          );
        const last = yield* read({ limit: 3 });
        assert.deepInclude(last, { texts: [6, 7, 8], earlier: true, later: false });
        const previous = yield* read({ from: { before: last.positions[0]! }, limit: 3 });
        assert.deepInclude(previous, { texts: [3, 4, 5], earlier: true, later: true });
        const next = yield* read({ from: { after: previous.positions[2]! }, limit: 10 });
        assert.deepInclude(next, { texts: [6, 7, 8], earlier: true, later: false });
        const around = yield* read({ from: { around: ids[1]! }, limit: 4 });
        assert.deepInclude(around, { texts: [0, 1, 2, 3], earlier: false, later: true });
        assert.deepInclude(yield* read({ from: { after: 0 }, limit: 2 }), {
          texts: [0, 1],
          earlier: false,
          later: true,
        });
      }),
    ),
  );

  it.effect("keeps the same search tables as the execution store", () =>
    Effect.gen(function* () {
      const tables = Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{ readonly name: string; readonly sql: string }>`
          SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name LIKE 'session_search_%'
            AND (type<>'trigger' OR name LIKE 'session_search_native_%') ORDER BY name`;
        return rows.map((row) => [row.name, row.sql.replace(/\s+|"/gu, "")]);
      });
      const external = yield* installExternalHistorySchema.pipe(
        Effect.andThen(tables),
        Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }).pipe(Layer.fresh)),
      );
      assert.deepEqual(external, yield* tables);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});
