import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EventId,
  type OrchestrationV2DomainEvent,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@nodex/runtime-contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as EventSink from "../EventSink.ts";
import * as EventStore from "../EventStore.ts";
import * as ProjectionStore from "../ProjectionStore.ts";

const dbPath = process.argv[2];
if (dbPath === undefined) throw new Error("The crash fixture needs an isolated database path.");
const database = SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer));
const stores = Layer.mergeAll(EventStore.layer, ProjectionStore.layer).pipe(
  Layer.provideMerge(database),
);
const sinkLayer = EventSink.layer.pipe(Layer.provide(stores));

await Effect.runPromise(
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:stream-crash");
    const itemId = TurnItemId.make("item:stream-crash");
    const instanceId = ProviderInstanceId.make("codex");
    const base = {
      id: EventId.make("stream-crash:head"),
      threadId,
      occurredAt: now,
      type: "turn-item.updated",
      payload: {
        id: itemId,
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "running",
        title: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "reasoning",
        text: "Before crash 🧠",
        streaming: true,
      },
    } satisfies OrchestrationV2DomainEvent;
    yield* sink.write({
      events: [
        {
          id: EventId.make("stream-crash:thread"),
          type: "thread.created",
          threadId,
          occurredAt: now,
          payload: {
            id: threadId,
            projectId: ProjectId.make("project:stream-crash"),
            title: "Stream in progress",
            providerInstanceId: instanceId,
            modelSelection: { instanceId, model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            activeProviderThreadId: null,
            forkedFrom: null,
            lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
            createdBy: "user",
            creationSource: "web",
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
        },
        base,
      ],
    });
    const [last] = yield* sink.write({
      events: [
        {
          id: EventId.make("stream-crash:append"),
          type: "turn-item.text-appended",
          threadId,
          occurredAt: now,
          payload: {
            itemId,
            revision: 1,
            offset: base.payload.text.length,
            text: "\nLast committed paragraph.\n",
            updatedAt: now,
          },
        },
      ],
    });
    process.on("disconnect", () => process.exit(0));
    process.send?.({ sequence: last?.sequence });
    // The parent kills this process before SQLite can close normally.
    return yield* Effect.never;
  }).pipe(Effect.provide(sinkLayer)),
);
