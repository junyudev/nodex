import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ThreadId,
  type OrchestrationV2DomainEvent,
} from "@nodex/runtime-contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { TestClock } from "effect/testing";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EventSink from "./EventSink.ts";
import * as HostFiles from "./HostFiles.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import * as ThreadErasure from "./ThreadErasure.ts";

const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId, model: "gpt-5.4" };
/** Stands in everything the person or an Agent wrote, so a scan finds whatever was left behind. */
const SECRET = "the-words-of-a-deleted-chat";

const makeLayer = (
  discardThread: NonNullable<ProviderAdapter.ProviderAdapterV2["Service"]["discardThread"]>,
) => {
  const database = SqlitePersistence.layerMemory;
  const registry = ProviderAdapterRegistry.layerFromAdapters([
    {
      instanceId,
      driver,
      getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
      openSession: () => Effect.die("No Agent process is needed to erase a chat"),
      discardThread,
    },
  ]);
  const config = Layer.effect(
    ServerConfig.ServerConfig,
    Effect.map(ServerConfig.ServerConfig, (test) =>
      ServerConfig.make({ ...test, hostFilesDir: `${test.baseDir}/host-files` }),
    ),
  ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "thread-erasure-" })));
  return ThreadErasure.layer.pipe(
    Layer.provideMerge(
      ProviderReplayHarness.layerWithRegistry({ name: "thread-erasure" }, registry, {
        databaseLayer: database,
      }),
    ),
    Layer.provideMerge(Layer.mergeAll(database, registry, IdAllocator.layer, config)),
    Layer.provideMerge(NodeServices.layer),
  );
};

const createChat = Effect.fnUntraced(function* (threadId: ThreadId) {
  yield* (yield* Orchestrator.OrchestratorV2).dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${threadId}`),
    threadId,
    projectId: ProjectId.make("project:erasure"),
    title: `${SECRET} title`,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: `${SECRET}-branch`,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
});

const send = Effect.fnUntraced(function* (
  threadId: ThreadId,
  attachmentIds: string[],
  text = "message",
) {
  yield* (yield* Orchestrator.OrchestratorV2).dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`send:${threadId}`),
    threadId,
    messageId: MessageId.make(`message:${threadId}`),
    text: `${SECRET} ${text}`,
    attachments: attachmentIds.map((id) => ({
      type: "file",
      id,
      name: `${SECRET}.txt`,
      mimeType: "text/plain",
      sizeBytes: 4,
    })),
    dispatchMode: { type: "defer_start" },
    createdBy: "user",
    creationSource: "web",
  });
});

const write = Effect.fnUntraced(function* (event: Record<string, unknown>) {
  yield* (yield* EventSink.EventSinkV2).write({
    events: [{ occurredAt: yield* DateTime.now, ...event } as OrchestrationV2DomainEvent],
  });
});

const keepNativeHistory = Effect.fnUntraced(function* (threadId: ThreadId, nativeId: string) {
  const now = yield* DateTime.now;
  yield* write({
    id: EventId.make(`native:${threadId}`),
    type: "provider-thread.updated",
    threadId,
    payload: {
      id: ProviderThreadId.make(`provider-thread:${threadId}`),
      driver,
      providerInstanceId: instanceId,
      providerSessionId: null,
      appThreadId: threadId,
      ownerNodeId: null,
      nativeThreadRef: { driver, nativeId, strength: "strong" },
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: null,
      lastRunOrdinal: null,
      handoffIds: [],
      forkedFrom: null,
      nativeMetadata: { title: `${SECRET} native title` },
      createdAt: now,
      updatedAt: now,
    },
  });
});

const remove = Effect.fnUntraced(function* (threadId: ThreadId) {
  yield* (yield* Orchestrator.OrchestratorV2).dispatch({
    type: "thread.delete",
    commandId: CommandId.make(`delete:${threadId}`),
    threadId,
  });
});

/** Every stored value that still holds what was said, as `table.column`. */
const findSecret = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly table: string; readonly column: string }>`
    SELECT entry.name AS "table", info.name AS "column"
    FROM pragma_table_list AS entry JOIN pragma_table_info(entry.name) AS info
    WHERE entry.schema = 'main' AND entry.type = 'table'
  `;
  const found: string[] = [];
  for (const { table, column } of columns) {
    const rows = yield* sql`
      SELECT 1 FROM ${sql(table)} WHERE instr(CAST(${sql(column)} AS TEXT), ${SECRET}) LIMIT 1
    `;
    if (rows.length > 0) found.push(`${table}.${column}`);
  }
  return found;
});

it.effect("decides for every table what erasing a chat does with it", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // Erased with a rule of their own in ThreadErasure.ts.
    const ownRule = [
      "orchestration_events",
      "orchestration_v2_projection_provider_sessions",
      "orchestration_v2_projection_provider_threads",
      "orchestration_v2_projection_threads",
    ];
    const kept = [
      // What was spent stays in the usage record; these rows count tokens and name no content.
      "orchestration_v2_model_requests",
      // Ids and outcomes that keep a repeated command from running twice.
      "orchestration_v2_command_receipts",
      // The search index follows the projections by itself.
      "session_search_changes",
      "session_search_dirty",
      "session_search_items",
      "session_search_native_items",
      "session_search_native_threads",
      "session_search_threads",
    ];
    const rows = yield* sql<{ readonly name: string }>`
      SELECT DISTINCT entry.name FROM pragma_table_list AS entry
      JOIN pragma_table_info(entry.name) AS info
      WHERE entry.schema = 'main' AND entry.type = 'table'
        AND info.name IN ('thread_id', 'root_thread_id', 'target_thread_id', 'stream_id')
      ORDER BY entry.name
    `;
    assert.deepEqual(
      rows.map((row) => row.name),
      [...ThreadErasure.ERASED_TABLES.map(({ table }) => table), ...ownRule, ...kept].toSorted(),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("leaves nothing that was said, sent or delegated in a deleted chat", () => {
  const discarded: string[] = [];
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sql = yield* SqlClient.SqlClient;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const erasure = yield* ThreadErasure.ThreadErasure;
    const { attachmentsDir, hostFilesDir } = yield* ServerConfig.ServerConfig;
    const chat = ThreadId.make("thread:chat");
    const agent = ThreadId.make("thread:chat-agent");
    const other = ThreadId.make("thread:other");
    yield* fs.makeDirectory(path.join(attachmentsDir, "originals"), { recursive: true });
    const files = ["notes.txt", "originals/notes.pdf", "shared.txt"].map((name) =>
      path.join(attachmentsDir, name),
    );
    // Files the Host saved because they had no path of their own; messages only link them.
    yield* fs.makeDirectory(hostFilesDir!);
    const [linked, quoted, unrelated] = [1, 2, 3].map((digit) =>
      path.join(hostFilesDir!, `${digit}0000000-0000-4000-8000-000000000000.epub`),
    ) as [string, string, string];
    files.push(linked, quoted, unrelated);
    for (const file of files) yield* fs.writeFileString(file, SECRET);

    yield* createChat(chat);
    yield* send(chat, ["notes", "shared"], `[a [draft] book](${linked}) [quoted](${quoted})`);
    assert.deepEqual(
      (yield* HostFiles.read([chat])).map(({ label, path }) => [label, path]),
      [
        ["a [draft] book", linked],
        ["quoted", quoted],
      ],
    );
    yield* keepNativeHistory(chat, "native:chat");
    const source = yield* projections.getThread(chat);
    // An Agent this chat delegated to, still alive when the chat is deleted.
    yield* write({
      id: EventId.make("created:agent"),
      type: "thread.created",
      threadId: agent,
      payload: {
        ...source,
        id: agent,
        activeProviderThreadId: null,
        lineage: { parentThreadId: chat, relationshipToParent: "subagent", rootThreadId: chat },
      },
    });
    yield* TestClock.adjust("1 second");
    yield* keepNativeHistory(agent, "native:agent");
    yield* createChat(other);
    yield* send(other, ["shared"], `What is in ${quoted}?`);

    yield* remove(chat);
    yield* erasure.eraseDeleted;

    for (const threadId of [chat, agent]) {
      const left = yield* projections.getThread(threadId);
      assert.isNotNull(left.deletedAt);
      assert.isDefined(left.erasedAt);
      assert.equal(left.title, "Deleted chat");
      const events = yield* sql`SELECT 1 FROM orchestration_events WHERE stream_id = ${threadId}`;
      assert.lengthOf(events, 1);
    }
    assert.deepEqual(discarded, ["native:agent", "native:chat"]);
    assert.deepEqual(yield* Effect.filter(files, (file) => fs.exists(file)), [
      files[2],
      quoted,
      unrelated,
    ]);
    // A process that was still finishing cannot bring anything back.
    yield* keepNativeHistory(chat, "native:late");
    assert.deepEqual(
      yield* sql`SELECT 1 FROM orchestration_v2_projection_provider_threads WHERE thread_id = ${chat}`,
      [],
    );

    assert.isNotEmpty(yield* findSecret);
    yield* remove(other);
    yield* erasure.eraseDeleted;
    assert.deepEqual(yield* findSecret, []);
    assert.deepEqual(yield* Effect.filter(files, (file) => fs.exists(file)), [unrelated]);
  }).pipe(
    Effect.provide(
      makeLayer((input) =>
        Effect.sync(() => {
          discarded.push(input.providerThread.nativeThreadRef!.nativeId!);
        }),
      ),
    ),
  );
});

it.effect("asks an Agent again for a history it kept, and never for what was imported", () => {
  const asked: string[] = [];
  let reachable = false;
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const erasure = yield* ThreadErasure.ThreadErasure;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const chat = ThreadId.make("thread:unreachable");
    const imported = ThreadId.make("thread:imported");
    for (const [threadId, nativeId] of [
      [chat, "native:unreachable"],
      [imported, "native:source"],
    ] as const) {
      yield* createChat(threadId);
      yield* send(threadId, []);
      yield* keepNativeHistory(threadId, nativeId);
    }
    yield* sql`INSERT INTO orchestration_v2_native_imports ${sql.insert({
      thread_id: imported,
      command_id: "import",
      request_json: JSON.stringify({ title: SECRET }),
      backend_kind: "codex",
      source_home: "/codex",
      source_native_thread_id: "native:source",
      phase: "complete",
      created_at: "2026-10-01T00:00:00.000Z",
      updated_at: "2026-10-01T00:00:00.000Z",
    })}`;
    const unreached = sql<{ readonly thread_id: string }>`
      SELECT thread_id FROM orchestration_v2_projection_provider_threads`.pipe(
      Effect.map((rows) => rows.map((row) => row.thread_id)),
    );

    yield* remove(chat);
    yield* remove(imported);
    yield* erasure.eraseDeleted;
    assert.deepEqual(asked, ["native:unreachable"]);
    assert.deepEqual(yield* unreached, [chat]);
    assert.isDefined((yield* projections.getThread(chat)).erasedAt);
    assert.deepEqual(yield* findSecret, []);

    // Codex still holds a conversation its chat has just left, so the next try comes soon.
    yield* erasure.eraseDeleted;
    assert.lengthOf(asked, 1);
    reachable = true;
    yield* TestClock.setTime((yield* erasure.nextAttemptAt)!);
    yield* erasure.eraseDeleted;
    assert.deepEqual(asked, ["native:unreachable", "native:unreachable"]);
    assert.deepEqual(yield* unreached, []);
    assert.isNull(yield* erasure.nextAttemptAt);
  }).pipe(
    Effect.provide(
      makeLayer((input) =>
        Effect.suspend(() => {
          asked.push(input.providerThread.nativeThreadRef!.nativeId!);
          return reachable
            ? Effect.void
            : Effect.fail(
                new ProviderAdapter.ProviderAdapterProtocolError({
                  driver,
                  detail: "The Agent is not installed",
                }),
              );
        }),
      ),
    ),
  );
});
