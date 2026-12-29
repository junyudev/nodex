import { assert, it } from "@effect/vitest";
import { vi } from "vitest";
import {
  CommandId,
  EventId,
  NodeId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  RunId,
  ChatAttachmentId,
} from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as EventSink from "./EventSink.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import { buildBoundedThreadStreamSnapshot } from "./ThreadStream.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No native execution needed"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const database = SqlitePersistence.layerMemory;
const layer = Layer.mergeAll(
  database,
  ProjectionStore.layer.pipe(Layer.provide(database)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "queue-window" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: database, runEffectWorker: false },
  ),
);

it.effect(
  "pages only user messages in a mixed queue without parsing bodies and binds continuation to its Thread",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("queue-root");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create:queue"),
        threadId,
        projectId: ProjectId.make("project"),
        title: "Queue",
        modelSelection: { instanceId, model: "model" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: "/workspace",
        createdBy: "user",
        creationSource: "web",
      });
      const sink = yield* EventSink.EventSinkV2;
      const deliveries: RunId[] = [];
      for (let index = 0; index < 31; index += 1) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`queue:${index}`),
          threadId,
          messageId: MessageId.make(`message:${index}`),
          modelSelection: { instanceId, model: `model-${index}` },
          text: `Queued ${index} ${"body".repeat(1000)}`,
          attachments:
            index === 6
              ? [
                  {
                    type: "image",
                    id: ChatAttachmentId.make("queue-image"),
                    name: "Queue.png",
                    mimeType: "image/png",
                    sizeBytes: 10,
                  },
                  {
                    type: "file",
                    id: ChatAttachmentId.make("queue-pasted"),
                    name: "Pasted text.txt",
                    mimeType: "text/plain",
                    sizeBytes: 9_000,
                    source: {
                      _tag: "pasted-text",
                      preview: "Build log",
                      characterCount: 9_000,
                    },
                  },
                ]
              : [],
          dispatchMode: { type: "defer_start" },
          createdBy: "user",
          creationSource: "web",
        });
        // Hidden entries before, between, at the page boundary and after user messages.
        if ([0, 6, 25, 30].includes(index)) {
          const sent = yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`notice:${index}`),
            threadId,
            messageId: MessageId.make(`notice:${index}`),
            text: "A runtime delivery",
            attachments: [],
            createdBy: "agent",
            creationSource: "server",
            dispatchMode: { type: "queue_after_active" },
            notification: {
              source: { kind: "background_task" },
              outcome: "updated",
              summary: "Task update",
            },
          });
          const created = sent.storedEvents.find(
            ({ event }) => event.type === "run.created",
          )!.event;
          if (created.type !== "run.created") throw new Error("Expected queued delivery");
          deliveries.push(created.payload.id);
          if (index === 0 || index === 25) {
            const message = (yield* store.getThreadRecords(threadId, ["messages"], {
              messageIds: [MessageId.make(`notice:${index}`)],
            })).messages[0]!;
            const { notification: _notification, ...original } = message;
            yield* sink.write({
              events: [
                {
                  id: EventId.make(`completion:${index}`),
                  threadId,
                  type: "message.updated",
                  occurredAt: message.updatedAt,
                  payload: {
                    ...original,
                    delegatedCompletion: {
                      parentRunId: RunId.make("parent"),
                      generation: 1,
                      taskIds: [NodeId.make("task")],
                    },
                  },
                },
              ],
            });
          }
        }
      }
      const parse = vi.spyOn(JSON, "parse");
      let first: ProjectionStore.ProjectionQueuedRunPage;
      try {
        first = yield* store.getQueuedRunPage(threadId);
        assert.equal(parse.mock.calls.length, 0);
      } finally {
        parse.mockRestore();
      }
      assert.equal(first.entries.length, 25);
      assert.isNotNull(first.nextCursor);
      assert.isNotNull(first.nextRunId);
      assert.deepEqual(
        first.entries.map((entry) => entry.userMessageId),
        Array.from({ length: 25 }, (_, index) => `message:${index + 1}`),
      );
      for (const runId of deliveries)
        assert.isNull(yield* store.getQueuedRunPreview(threadId, runId));
      const firstRun = RunId.make(first.entries[0]!.runId);
      const exactControl = yield* store.getThreadSnapshotWindow(threadId, {
        rowLimit: 0,
        controlOnly: true,
        requiredRunId: firstRun,
      });
      const exactSnapshot = buildBoundedThreadStreamSnapshot({
        ...exactControl,
        requiredRunId: firstRun,
      });
      assert.equal(
        exactSnapshot.projection.runs.find((run) => run.id === firstRun)?.modelSelection.model,
        `model-${first.entries[0]!.userMessageId.split(":").at(-1)}`,
      );
      assert.isAtMost(exactSnapshot.projection.runs.length, 3);
      assert.lengthOf(exactSnapshot.projection.turnItems, 0);
      assert.lengthOf(exactSnapshot.projection.visibleTurnItems, 0);
      assert.lengthOf(exactSnapshot.projection.messages, 0);
      const previewParse = vi.spyOn(JSON, "parse");
      try {
        const preview = yield* store.getQueuedRunPreview(threadId, firstRun);
        assert.equal(previewParse.mock.calls.length, 0);
        assert.equal(preview?.text.length, 2048);
        assert.equal(preview?.messageId, first.entries[0]!.userMessageId);
        assert.isTrue(JSON.stringify(preview).length < 2300);
        assert.isNull(yield* store.getQueuedRunPreview(ThreadId.make("foreign"), firstRun));
        const imageRun = first.entries.find((entry) => entry.userMessageId === "message:6");
        assert.isDefined(imageRun);
        const withImage = yield* store.getQueuedRunPreview(threadId, RunId.make(imageRun!.runId));
        assert.deepEqual(withImage?.images, [
          {
            type: "image",
            id: "queue-image",
            name: "Queue.png",
            mimeType: "image/png",
            sizeBytes: 10,
          },
        ]);
        assert.deepEqual(withImage?.pastedTexts, [
          { id: "queue-pasted", preview: "Build log", characterCount: 9_000 },
        ]);
      } finally {
        previewParse.mockRestore();
      }

      assert.isTrue(
        (yield* store.getRunUserMessage(threadId, firstRun))!.text.startsWith(
          `Queued ${first.entries[0]!.userMessageId.slice("message:".length)} `,
        ),
      );
      assert.isNull(yield* store.getRunUserMessage(ThreadId.make("foreign"), firstRun));
      const second = yield* store.getQueuedRunPage(threadId, first.nextCursor!);
      assert.equal(second.entries.length, 5);
      assert.equal(second.entries[0]?.runId, first.nextRunId);
      assert.isNull(second.nextCursor);
      assert.isNull(second.nextRunId);
      assert.deepEqual(
        second.entries.map((entry) => entry.userMessageId),
        Array.from({ length: 5 }, (_, index) => `message:${index + 26}`),
      );
      assert.equal(
        new Set([...first.entries, ...second.entries].map((entry) => entry.runId)).size,
        30,
      );
      assert.isTrue(JSON.stringify(first).length < 20_000);
      assert.equal(
        (yield* store
          .getQueuedRunPage(ThreadId.make("another"), first.nextCursor!)
          .pipe(Effect.result))._tag,
        "Failure",
      );
      const plan = yield* sql<{
        detail: string;
      }>`EXPLAIN QUERY PLAN SELECT run_id FROM orchestration_v2_projection_runs
    WHERE thread_id = ${threadId} AND status = 'queued' ORDER BY COALESCE(json_extract(payload_json, '$.queuePosition'),ordinal),ordinal,run_id LIMIT 26`;
      assert.isTrue(plan.some((row) => row.detail.includes("queued_run_window_idx")));
      yield* orchestrator.dispatch({
        type: "queued-run.edit",
        threadId,
        commandId: CommandId.make("edit:queued"),
        runId: firstRun,
        text: "Edited queued message",
      });
      assert.equal(
        (yield* store.getRunUserMessage(threadId, firstRun))?.text,
        "Edited queued message",
      );
      // Attached records stand on their own, and only a message with nothing at all is empty.
      const record = { kind: "nodex-page-reference", label: "Plan", payload: {} };
      yield* orchestrator.dispatch({
        type: "queued-run.edit",
        threadId,
        commandId: CommandId.make("edit:queued:context"),
        runId: firstRun,
        text: "",
        context: { version: 1, records: [record] },
      });
      assert.deepEqual((yield* store.getRunUserMessage(threadId, firstRun))?.context?.records, [
        record,
      ]);
      assert.equal(
        (yield* orchestrator
          .dispatch({
            type: "queued-run.edit",
            threadId,
            commandId: CommandId.make("edit:queued:empty"),
            runId: firstRun,
            text: "  ",
            context: { version: 1, records: [] },
          })
          .pipe(Effect.result))._tag,
        "Failure",
      );
      yield* orchestrator.dispatch({
        type: "queued-run.cancel",
        threadId,
        commandId: CommandId.make("cancel:queued"),
        runId: firstRun,
      });
      const remaining = yield* store.getQueuedRunPage(threadId);
      assert.isFalse(remaining.entries.some((entry) => entry.runId === firstRun));
      for (const entry of [...first.entries.slice(1), ...second.entries])
        yield* orchestrator.dispatch({
          type: "queued-run.cancel",
          threadId,
          commandId: CommandId.make(`clear:${entry.runId}`),
          runId: RunId.make(entry.runId),
        });
      const empty = yield* store.getQueuedRunPage(threadId);
      assert.deepEqual(empty.entries, []);
      assert.isNull(empty.nextCursor);
      assert.isNull(empty.nextRunId);
      assert.equal((yield* store.getQueuedRunHead(threadId))?.runId, deliveries[0]);
      const projection = yield* store.getThreadProjection(threadId);
      assert.equal(projection.runs.filter((run) => run.status === "queued").length, 4);
      const shell = (yield* orchestrator.getShellSnapshot()).threads.find(
        (thread) => thread.id === threadId,
      )!;
      const replayShell = ProjectionStore.threadShellFromProjection(projection);
      for (const value of [shell, replayShell]) {
        assert.notEqual(value.status, "queued");
      }
    }).pipe(Effect.provide(layer)),
);
