import { assert, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2Subagent,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@nodex/runtime-contracts";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { makeProviderEventBuffer, makeProviderEventSubscription } from "./ProviderEventBuffer.ts";

const driver = ProviderDriverKind.make("codex");
const event = (thread: string, text: string): ProviderAdapter.ProviderAdapterV2Event => ({
  type: "message.updated",
  driver,
  message: {
    id: MessageId.make(`${thread}:${text}`),
    threadId: ThreadId.make(thread),
    runId: null,
    nodeId: null,
    role: "assistant",
    createdBy: "agent",
    creationSource: "provider",
    text,
    attachments: [],
    streaming: false,
    createdAt: DateTime.makeUnsafe(0),
    updatedAt: DateTime.makeUnsafe(0),
  },
});
const flush = (
  thread: string,
  text: string,
  added?: string,
): ProviderAdapter.ProviderAdapterV2Event => ({
  type: "turn_item.updated",
  driver,
  ...(added === undefined
    ? {}
    : { textAppend: { offset: text.length - added.length, text: added } }),
  turnItem: {
    id: TurnItemId.make(`${thread}:text`),
    threadId: ThreadId.make(thread),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: added === undefined ? "completed" : "running",
    title: null,
    startedAt: DateTime.makeUnsafe(0),
    completedAt: null,
    updatedAt: DateTime.makeUnsafe(0),
    type: "assistant_message",
    messageId: MessageId.make(`${thread}:text`),
    text,
    streaming: added !== undefined,
  },
});
const streamError = (cause: unknown) =>
  new ProviderAdapter.ProviderAdapterEventStreamError({
    driver,
    providerSessionId: ProviderSessionId.make("shared"),
    cause,
  });
const makeBuffer = (maxItems = 2) =>
  makeProviderEventBuffer({ maxItems, mapOverflow: streamError });

it.effect("preserves FIFO causality across threads with independent admission budgets", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const buffer = yield* makeBuffer();
      const events = [
        event("parent", "started"),
        event("child", "started"),
        event("child", "finished"),
        event("parent", "finished"),
      ];
      for (const value of events) yield* buffer.offer(value);
      assert.deepEqual(
        Array.from(yield* buffer.events.pipe(Stream.take(4), Stream.runCollect)),
        events,
      );
    }),
  ),
);

it.effect("holds only the latest progress of a workflow while its reader is behind", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const buffer = yield* makeBuffer(4);
      const coordinator = ThreadId.make("coordinator");
      const progress = (
        updatedAt: number,
        newMember: string | undefined,
        status: OrchestrationV2Subagent["status"] = "running",
      ): Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "subagent.updated" }> => ({
        type: "subagent.updated",
        driver,
        subagent: {
          id: NodeId.make("workflow"),
          threadId: ThreadId.make("root"),
          runId: RunId.make("run"),
          parentNodeId: NodeId.make("root"),
          origin: "provider_native",
          createdBy: "agent",
          driver,
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          providerThreadId: null,
          childThreadId: coordinator,
          nativeTaskRef: null,
          prompt: "",
          title: null,
          model: null,
          status,
          result: null,
          startedAt: DateTime.makeUnsafe(0),
          completedAt: null,
          updatedAt: DateTime.makeUnsafe(updatedAt),
        },
        ...(newMember === undefined
          ? {}
          : {
              workflowMemberThreads: [{ id: ThreadId.make(newMember) } as OrchestrationV2AppThread],
            }),
      });
      yield* buffer.offer(progress(1, "first"));
      yield* buffer.offer(event("root", "said meanwhile"));
      for (let update = 2; update < 40; update++)
        yield* buffer.offer(progress(update, update === 20 ? "second" : undefined));
      yield* buffer.offer(progress(40, undefined, "completed"));
      // The same task can be resumed: what it does then never joins what came before its end.
      yield* buffer.offer(progress(41, undefined));
      const received = yield* buffer.events.pipe(Stream.take(4), Stream.runCollect);
      assert.deepEqual(
        Array.from(received).map((next) =>
          next.type === "subagent.updated"
            ? [
                next.subagent.status,
                DateTime.toEpochMillis(next.subagent.updatedAt),
                next.workflowMemberThreads?.map((thread) => thread.id),
              ]
            : next.type,
        ),
        [
          ["running", 39, [ThreadId.make("first"), ThreadId.make("second")]],
          "message.updated",
          ["completed", 40, undefined],
          ["running", 41, undefined],
        ],
      );
    }),
  ),
);

it.effect("holds one flush of a streaming text while its reader is behind", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const buffer = yield* makeBuffer(4);
      const text = "Working through the list.";
      for (let end = 1; end <= text.length; end++)
        yield* buffer.offer(flush("lead", text.slice(0, end), text[end - 1]));
      const between = event("lead", "tool");
      const final = flush("lead", text);
      yield* buffer.offer(between);
      yield* buffer.offer(final);
      // A flush behind the final text must not overtake it.
      const late = flush("lead", `${text}!`, "!");
      yield* buffer.offer(late);
      assert.deepEqual(Array.from(yield* buffer.events.pipe(Stream.take(4), Stream.runCollect)), [
        flush("lead", text, text),
        between,
        final,
        late,
      ]);
    }),
  ),
);

it.effect(
  "collapses a lost thread's backlog to one signal and never replays stale lane tokens",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const buffer = yield* makeBuffer();
        yield* buffer.offer(event("hot", "first"));
        yield* buffer.offer(event("sibling", "first"));
        yield* buffer.offer(event("hot", "second"));
        yield* buffer.offer(event("hot", "overflow"));
        for (let i = 0; i < 20; i++) yield* buffer.offer(event("hot", "discarded"));
        const lost = Array.from(
          yield* buffer.observations.pipe(Stream.take(1), Stream.runCollect),
        )[0]!;
        assert.equal(lost.type, "observation_loss");
        if (lost.type === "observation_loss") assert.equal(lost.threadId, "hot");
        const fresh = event("hot", "fresh");
        yield* buffer.offer(fresh);
        const observed = Array.from(yield* buffer.events.pipe(Stream.take(2), Stream.runCollect));
        assert.deepEqual(observed, [event("sibling", "first"), fresh]);
      }),
    ),
);

it.effect("drains a burst larger than the Run's memory budget in order before a disconnect", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const initial = event("root", "first");
      const subscription = yield* makeProviderEventSubscription({
        threadId: ThreadId.make("root"),
        mapError: streamError,
        maxBytes: 2 * ProviderAdapter.providerEventBytes(initial),
      });
      const pull = yield* Stream.toPull(subscription.events);
      yield* subscription.offer(initial);
      assert.deepEqual(yield* pull, [initial]);
      const burst = ["one", "two", "three", "four", "five", "six"].map((text) =>
        event("root", text),
      );
      for (const next of burst.slice(0, 4)) yield* subscription.offer(next);
      assert.deepEqual(yield* pull, [burst[0]!]);
      for (const next of burst.slice(4)) yield* subscription.offer(next);
      const disconnect = streamError("disconnected");
      yield* subscription.failAfterDrain(disconnect);
      for (const next of burst.slice(1)) assert.deepEqual(yield* pull, [next]);
      assert.strictEqual(yield* Effect.flip(pull), disconnect);
    }),
  ),
);
