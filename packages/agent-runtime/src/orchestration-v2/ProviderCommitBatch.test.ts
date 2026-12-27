import { assert, it } from "@effect/vitest";
import { MessageId, ProviderDriverKind, ThreadId, TurnItemId } from "@nodex/runtime-contracts";
import * as KeyedLock from "@nodex/runtime-shared/KeyedLock";
import type * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ProviderCommitBatch from "./ProviderCommitBatch.ts";

const driver = ProviderDriverKind.make("codex");
/** A stream item that is not a provider snapshot, such as a provider turn or a timer. */
interface Control {
  readonly type: "control";
}
type Item = ProviderAdapter.ProviderAdapterV2Event | Control;
function event(index: number, text = `delta:${index}`): ProviderAdapter.ProviderAdapterV2Event {
  const threadId = ThreadId.make("single-thread");
  const now = DateTime.makeUnsafe("2026-11-03T00:00:00Z");
  return {
    type: "message.updated",
    driver,
    message: {
      id: MessageId.make(`message:${index}`),
      threadId,
      runId: null,
      nodeId: null,
      createdBy: "agent",
      creationSource: "provider",
      role: "assistant",
      text,
      attachments: [],
      streaming: true,
      createdAt: now,
      updatedAt: now,
    },
  };
}
function snapshot(id: string, text: string, threadId = "single-thread") {
  const base = event(0, text);
  return base.type === "message.updated"
    ? {
        ...base,
        message: { ...base.message, id: MessageId.make(id), threadId: ThreadId.make(threadId) },
      }
    : base;
}
const control: Item = { type: "control" };

const recordBatches = Effect.fn("test.recordProviderBatches")(function* (
  beforeCommit: Effect.Effect<void> = Effect.void,
) {
  const output = yield* Queue.unbounded<ReadonlyArray<Item>>();
  let current: Item[] = [];
  const coordinator = yield* ProviderCommitBatch.make((work) =>
    Effect.gen(function* () {
      yield* beforeCommit;
      current = [];
      yield* work;
      if (current.length > 0) yield* Queue.offer(output, current);
    }),
  );
  const process = (raw: Item) =>
    raw.type === "control"
      ? Queue.offer(output, [raw]).pipe(Effect.asVoid)
      : Effect.sync(() => {
          current.push(raw);
        });
  return { ...coordinator, process, output };
});

it.effect("publishes preceding snapshots before a control", () =>
  Effect.gen(function* () {
    const recorder = yield* recordBatches();
    const input = yield* Queue.unbounded<Item>();
    const consumer = yield* recorder
      .consume(Stream.fromQueue(input), recorder.process, Effect.succeed(true))
      .pipe(Effect.forkScoped);
    yield* Queue.offer(input, event(1));
    assert.deepEqual(yield* Queue.take(recorder.output), [event(1)]);
    yield* Queue.offer(input, event(2));
    yield* Queue.offer(input, control);
    assert.deepEqual(yield* Queue.take(recorder.output), [event(2)]);
    assert.deepEqual(yield* Queue.take(recorder.output), [control]);
    yield* Fiber.join(consumer);
  }),
);

const recordCommits = Effect.fn("test.recordProviderCommits")(function* () {
  const log: Array<string> = [];
  let committing = false;
  const coordinator = yield* ProviderCommitBatch.make((work) =>
    Effect.suspend(() => {
      committing = true;
      log.push("commit");
      return work;
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          committing = false;
        }),
      ),
    ),
  );
  const process = (raw: Item) =>
    Effect.sync(() => {
      const label = raw.type === "message.updated" ? raw.message.text : "control";
      log.push(committing ? `${label} in commit` : label);
    });
  const writes = (raw: Item) =>
    Effect.succeed(raw.type === "message.updated" && !raw.message.text.startsWith("held"));
  return { ...coordinator, log, process, writes };
});

it.effect("runs a snapshot that does not batch in stream order, outside the shared commit", () =>
  Effect.gen(function* () {
    const recorder = yield* recordCommits();
    const asked: Array<string> = [];
    yield* recorder.consume(
      Stream.make<Array<Item>>(
        snapshot("a", "write:1"),
        snapshot("a", "held:2"),
        snapshot("a", "held:3"),
        snapshot("b", "write:4"),
        control,
        snapshot("a", "held:5"),
        snapshot("a", "write:6"),
      ),
      recorder.process,
      Effect.succeed(false),
      (raw) => {
        asked.push(raw.type);
        return recorder.writes(raw);
      },
    );
    assert.deepEqual(recorder.log, [
      "commit",
      "write:1 in commit",
      "held:2",
      "held:3",
      "commit",
      "write:4 in commit",
      "control",
      "held:5",
      "commit",
      "write:6 in commit",
    ]);
    // Only snapshots are asked; a control never batches.
    assert.deepEqual(new Set(asked), new Set(["message.updated"]));
  }),
);

it.effect("bounds transactions by count and bytes, including the final partial group", () =>
  Effect.gen(function* () {
    const workloads = [
      { events: Array.from({ length: 129 }, (_, index) => event(index)) },
      { events: [event(0), event(1, "x".repeat(1024 * 1024)), event(2)] },
      {
        events: [event(0, "x".repeat(600_000)), event(1, "y".repeat(600_000)), event(2)],
      },
    ];
    for (const { events } of workloads) {
      const recorder = yield* recordBatches();
      const pulled = yield* Deferred.make<void>();
      let arrivals = 0;
      const consumer = yield* recorder
        .consume(
          Stream.fromArray<Item>(events).pipe(
            Stream.tap(() =>
              ++arrivals === events.length ? Deferred.succeed(pulled, undefined) : Effect.void,
            ),
          ),
          recorder.process,
          Effect.succeed(false),
        )
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(pulled);
      yield* TestClock.adjust(0);
      yield* recorder.barrier(Effect.void);
      yield* Fiber.join(consumer);
      const batches = yield* Queue.takeAll(recorder.output);
      assert.isTrue(batches.every((batch) => batch.length <= 64));
      if (events.length === 129) assert.isTrue(batches.some((batch) => batch.length > 1));
      assert.isTrue(
        batches.every(
          (batch) =>
            batch.length === 1 ||
            batch.reduce((bytes, raw) => bytes + Buffer.byteLength(JSON.stringify(raw)), 0) <=
              1024 * 1024,
        ),
      );
      assert.deepEqual(batches.flat(), events);
    }
  }),
);

it.effect.each([{ streams: 10, updates: 10 }])(
  "shares bounded transactions across $streams streams with $updates updates each",
  ({ streams, updates }) =>
    Effect.gen(function* () {
      const coordinator = yield* recordBatches();
      const inputs = yield* Effect.forEach(Array.from({ length: streams }), () =>
        Queue.unbounded<Item>(),
      );
      const pulled = yield* Deferred.make<void>();
      let arrivals = 0;
      const consumers = yield* Effect.forEach(inputs, (input) =>
        coordinator
          .consume(
            Stream.fromQueue(input).pipe(
              Stream.tap(() => {
                arrivals++;
                return arrivals === streams * updates
                  ? Deferred.succeed(pulled, undefined)
                  : Effect.void;
              }),
            ),
            coordinator.process,
            Effect.succeed(true),
          )
          .pipe(Effect.forkScoped({ startImmediately: true })),
      );
      for (let n = 0; n < updates; n++) {
        for (let stream = 0; stream < streams; stream++)
          yield* Queue.offer(inputs[stream]!, event(stream * updates + n));
      }
      yield* Deferred.await(pulled);
      yield* TestClock.adjust(0);

      yield* coordinator.barrier(Effect.void);
      const batches: Array<ReadonlyArray<Item>> = [];
      let count = 0;
      while (count < streams * updates) {
        const batch = yield* Queue.take(coordinator.output);
        batches.push(batch);
        count += batch.length;
      }
      assert.deepEqual(
        batches.map((batch) => batch.length),
        streams * updates > 64 ? [64, 36] : [10],
      );
      assert.equal(
        new Set(
          batches
            .flat()
            .flatMap((raw) => (raw.type === "message.updated" ? [raw.message.text] : [])),
        ).size,
        streams * updates,
      );
      for (const input of inputs) yield* Queue.offer(input, control);
      yield* Effect.forEach(consumers, Fiber.join);
    }),
);

it.effect("does not hold the shared worker while one consumer checks its stop condition", () =>
  Effect.gen(function* () {
    const checking = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const coordinator = yield* ProviderCommitBatch.make((work) => work);
    const consumer = yield* coordinator
      .consume(
        Stream.make<Array<Item>>(control),
        () => Effect.void,
        Deferred.succeed(checking, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.as(true),
        ),
      )
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(checking);
    assert.equal(
      yield* coordinator.barrier(Effect.succeed("another run can commit")),
      "another run can commit",
    );
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(consumer);
  }),
);

it.effect.each(["job", "commit"] as const)(
  "isolates a %s failure at its transaction boundary",
  (mode) =>
    Effect.gen(function* () {
      const coordinator = yield* ProviderCommitBatch.make((work) =>
        mode === "commit"
          ? work.pipe(
              Effect.andThen(
                Effect.fail(
                  new ProviderCommitBatch.ProviderCommitBatchError({ cause: "COMMIT failed" }),
                ),
              ),
            )
          : work,
      );
      const inputs = yield* Effect.forEach([0, 1], () => Queue.unbounded<Item>());
      const consumers = yield* Effect.forEach(inputs, (input, index) =>
        coordinator
          .consume(
            Stream.fromQueue(input),
            () => (mode === "job" && index === 1 ? Effect.fail("invalid update") : Effect.void),
            Effect.succeed(true),
          )
          .pipe(Effect.exit, Effect.forkScoped({ startImmediately: true })),
      );
      for (const input of inputs) yield* Queue.offer(input, event(0));
      yield* TestClock.adjust(0);
      yield* coordinator.barrier(Effect.void);
      assert.isTrue(Exit.isFailure(yield* Fiber.join(consumers[1]!)));
      if (mode === "commit") assert.isTrue(Exit.isFailure(yield* Fiber.join(consumers[0]!)));
      else {
        assert.isUndefined(consumers[0]!.pollUnsafe());
        yield* Queue.offer(inputs[0]!, control);
        assert.isTrue(Exit.isSuccess(yield* Fiber.join(consumers[0]!)));
      }
      assert.equal(yield* coordinator.barrier(Effect.succeed("recovered")), "recovered");
      assert.deepEqual(
        yield* coordinator.barrier(Effect.fail("original error")).pipe(Effect.exit),
        Exit.fail("original error"),
      );
    }),
);

it.effect(
  "allows a command holding the thread lock to commit while a provider control waits for it",
  () =>
    Effect.gen(function* () {
      const coordinator = yield* ProviderCommitBatch.make((work) => work);
      const locks = yield* KeyedLock.make<ThreadId>();
      const threadId = ThreadId.make("locked-thread");
      const held = yield* Deferred.make<void>();
      const waiting = yield* Deferred.make<void>();
      const committed = yield* Deferred.make<void>();
      const command = yield* locks
        .withLock(
          threadId,
          Deferred.succeed(held, undefined).pipe(
            Effect.andThen(Deferred.await(waiting)),
            Effect.andThen(coordinator.barrier(Deferred.succeed(committed, undefined))),
          ),
        )
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(held);
      const consumer = yield* coordinator
        .consume(
          Stream.make<Array<Item>>(control),
          () =>
            Deferred.succeed(waiting, undefined).pipe(
              Effect.andThen(locks.withLock(threadId, Effect.void)),
            ),
          Effect.succeed(true),
        )
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(waiting);
      yield* TestClock.adjust(0);
      assert.isTrue(yield* Deferred.isDone(committed));
      yield* Fiber.join(command);
      yield* Fiber.join(consumer);
    }),
);

it.effect.each([false, true])(
  "batches work accumulated behind a busy writer with cancellation=%s",
  (cancel) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let first = true;
      const recorder = yield* recordBatches(
        Effect.gen(function* () {
          if (!first) return;
          first = false;
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);
        }),
      );
      const leading = yield* recorder
        .consume(Stream.make<Array<Item>>(event(-1)), recorder.process, Effect.succeed(false))
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(started);
      const pulled = yield* Deferred.make<void>();
      let arrivals = 0;
      const consumers = yield* Effect.forEach(Array.from({ length: 10 }), (_, index) =>
        recorder
          .consume(
            Stream.make<Array<Item>>(event(index)).pipe(
              Stream.tap(() =>
                ++arrivals === 10 ? Deferred.succeed(pulled, undefined) : Effect.void,
              ),
            ),
            recorder.process,
            Effect.succeed(false),
          )
          .pipe(Effect.forkScoped({ startImmediately: true })),
      );
      yield* Deferred.await(pulled);
      yield* TestClock.adjust(0);
      if (cancel) yield* Fiber.interrupt(consumers[0]!);
      assert.equal(yield* Queue.size(recorder.output), 0);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(leading);
      yield* Effect.forEach(consumers.slice(cancel ? 1 : 0), Fiber.join);
      assert.deepEqual(yield* Queue.takeAll(recorder.output), [
        [event(-1)],
        Array.from({ length: cancel ? 9 : 10 }, (_, index) => event(index + (cancel ? 1 : 0))),
      ]);
    }),
);

it.effect.each(["none", "writer", "snapshots"] as const)(
  "runs another stream's control during a busy commit; splits slow backlogs only for a write waiting on the writer (%s)",
  (waitingOn) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let first = true;
      const recorder = yield* recordBatches(
        Effect.gen(function* () {
          if (!first) return;
          first = false;
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);
        }),
      );
      const leading = yield* recorder
        .consume(Stream.make<Array<Item>>(event(-1)), recorder.process, Effect.succeed(false))
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(started);
      yield* recorder.consume(
        Stream.make<Array<Item>>(control),
        recorder.process,
        Effect.succeed(true),
      );
      assert.deepEqual(yield* Queue.takeAll(recorder.output), [[control]]);

      const pulled = yield* Deferred.make<void>();
      const backlog = [event(0), event(1), event(2)];
      const slow = yield* recorder
        .consume(
          Stream.fromArray<Item>(backlog).pipe(
            Stream.tap((raw) =>
              raw === backlog.at(-1) ? Deferred.succeed(pulled, undefined) : Effect.void,
            ),
          ),
          (raw) => recorder.process(raw).pipe(Effect.andThen(TestClock.adjust("100 millis"))),
          Effect.succeed(false),
        )
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(pulled);
      yield* TestClock.adjust(0);
      // An unrelated write stands in for one waiting on the writer the batch holds.
      const writerFree = yield* Deferred.make<void>();
      const write = yield* recorder
        .barrier(
          waitingOn === "writer" ? Deferred.await(writerFree) : Effect.void,
          waitingOn === "snapshots" ? ["single-thread"] : ["other-thread"],
        )
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(leading);
      yield* Fiber.join(slow);
      yield* Deferred.succeed(writerFree, undefined);
      yield* Fiber.join(write);
      assert.deepEqual(
        yield* Queue.takeAll(recorder.output),
        // A write still waiting on its own thread's snapshots gains nothing from a shorter batch.
        waitingOn !== "writer"
          ? [[event(-1)], backlog]
          : [[event(-1)], ...backlog.map((raw) => [raw])],
      );
    }),
);

it.effect("commits what someone reads between the parts of a slow backlog", () =>
  Effect.gen(function* () {
    const writer = yield* blockFirstCommit;
    const recorder = yield* recordBatches(writer.block);
    const start = (source: Stream.Stream<Item>, process = recorder.process) =>
      recorder
        .consume(source, process, Effect.succeed(false))
        .pipe(Effect.forkScoped({ startImmediately: true }));
    const leading = yield* start(Stream.make<Array<Item>>(event(-1)));
    yield* Deferred.await(writer.started);
    const read = yield* Queue.unbounded<Item>();
    yield* recorder.read("read");
    yield* start(Stream.fromQueue(read));
    const backlog = [0, 1, 2].map((index) => snapshot(`other:${index}`, "", "other"));
    const streamed = snapshot("read", "", "read");
    yield* start(Stream.fromArray<Item>(backlog), (raw) =>
      Effect.gen(function* () {
        yield* recorder.process(raw);
        if (raw === backlog[0]) yield* Queue.offer(read, streamed);
        yield* TestClock.adjust("100 millis");
      }),
    );
    yield* TestClock.adjust(0);
    yield* Deferred.succeed(writer.release, undefined);
    yield* Fiber.join(leading);
    // The rest of the backlog has nobody left to yield to, so it shares one commit.
    assert.deepEqual(Array.from(yield* Queue.takeN(recorder.output, 4)), [
      [event(-1)],
      backlog.slice(0, 1),
      [streamed],
      backlog.slice(1),
    ]);
  }),
);

it.effect.each(["reader", "writer"] as const)(
  "keeps a stream in order when its batch is cut for a waiting %s",
  (waiting) =>
    Effect.gen(function* () {
      const writer = yield* blockFirstCommit;
      const recorder = yield* recordBatches(writer.block);
      const start = (source: Stream.Stream<Item>, process = recorder.process) =>
        recorder
          .consume(source, process, Effect.succeed(false))
          .pipe(Effect.forkScoped({ startImmediately: true }));
      const leading = yield* start(Stream.make<Array<Item>>(event(-1)));
      yield* Deferred.await(writer.started);
      yield* recorder.read("read");
      const input = yield* Queue.unbounded<Item>();
      yield* start(Stream.fromQueue(input), (raw) =>
        Effect.gen(function* () {
          yield* recorder.process(raw);
          if (raw === queued[0]) yield* Queue.offerAll(input, later);
          yield* TestClock.adjust("60 millis");
        }),
      );
      // The parent's stream also carries what a subagent someone reads writes.
      const thread = waiting === "reader" ? "parent" : "read";
      const queued = [
        snapshot("text", "one", thread),
        snapshot("more", "two", thread),
        snapshot("tool", "running", thread),
      ];
      const later = [snapshot("child", "reply", "read"), snapshot("tool", "completed", thread)];
      yield* Queue.offerAll(input, queued);
      yield* TestClock.adjust(0);
      const free = yield* Deferred.make<void>();
      if (waiting === "writer")
        yield* recorder
          .barrier(Deferred.await(free), ["unrelated"])
          .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.succeed(writer.release, undefined);
      yield* Fiber.join(leading);
      const committed: Array<Item> = [];
      while (committed.length < 6) committed.push(...(yield* Queue.take(recorder.output)));
      yield* Deferred.succeed(free, undefined);
      assert.deepEqual(committed, [event(-1), ...queued, ...later]);
    }),
);

const blockFirstCommit = Effect.gen(function* () {
  const started = yield* Deferred.make<void>();
  const release = yield* Deferred.make<void>();
  let first = true;
  const block = Effect.gen(function* () {
    if (!first) return;
    first = false;
    yield* Deferred.succeed(started, undefined);
    yield* Deferred.await(release);
  });
  return { started, release, block };
});

it.effect("keeps a command's output when a later snapshot omits it", () =>
  Effect.gen(function* () {
    const writer = yield* blockFirstCommit;
    const recorder = yield* recordBatches(writer.block);
    const run = (source: Stream.Stream<Item>) =>
      recorder
        .consume(source, recorder.process, Effect.succeed(false))
        .pipe(Effect.forkScoped({ startImmediately: true }));
    const leading = yield* run(Stream.make<Array<Item>>(event(-1)));
    yield* Deferred.await(writer.started);
    const now = DateTime.makeUnsafe("2026-11-03T00:00:00Z");
    const command = (output?: string): Item => ({
      type: "turn_item.updated",
      driver,
      turnItem: {
        id: TurnItemId.make("command"),
        threadId: ThreadId.make("single-thread"),
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: "command",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "command_execution",
        input: "run",
        ...(output === undefined ? {} : { output }),
      },
    });
    const snapshots = [command("one"), command(), command("whole"), command(), command()];
    const consumer = yield* run(Stream.fromIterable(snapshots));
    yield* TestClock.adjust(0);
    yield* Deferred.succeed(writer.release, undefined);
    yield* Fiber.join(leading);
    yield* Fiber.join(consumer);
    assert.deepEqual(yield* Queue.takeAll(recorder.output), [
      [event(-1)],
      snapshots.filter((_, index) => index === 2 || index === 4),
    ]);
  }),
);

it.effect.each([
  { keys: ["a", "b", "a", "b", "a", "b"], kept: [0, 4, 5] },
  // A first appearance between two snapshots of an entity keeps the earlier snapshot.
  { keys: ["a", "b", "a", "b", "c", "a", "b"], kept: [0, 2, 3, 4, 5, 6] },
])("combines superseded snapshots queued behind a busy commit: $keys", ({ keys, kept }) =>
  Effect.gen(function* () {
    const writer = yield* blockFirstCommit;
    const recorder = yield* recordBatches(writer.block);
    const leading = yield* recorder
      .consume(Stream.make<Array<Item>>(event(-1)), recorder.process, Effect.succeed(false))
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(writer.started);
    const snapshots = keys.map((key, index) => snapshot(key, `${key}:${index}`));
    const pulled = yield* Deferred.make<void>();
    const consumer = yield* recorder
      .consume(
        Stream.fromIterable<Item>(snapshots).pipe(
          Stream.tap((raw) =>
            raw === snapshots.at(-1) ? Deferred.succeed(pulled, undefined) : Effect.void,
          ),
        ),
        recorder.process,
        Effect.succeed(false),
      )
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(pulled);
    yield* TestClock.adjust(0);
    yield* Deferred.succeed(writer.release, undefined);
    yield* Fiber.join(leading);
    yield* Fiber.join(consumer);
    assert.deepEqual(yield* Queue.takeAll(recorder.output), [
      [event(-1)],
      kept.map((index) => snapshots[index]!),
    ]);
  }),
);

it.effect("makes streams wait to read more once the shared backlog is full", () =>
  Effect.gen(function* () {
    const writer = yield* blockFirstCommit;
    const recorder = yield* recordBatches(writer.block);
    const leading = yield* recorder
      .consume(Stream.make<Array<Item>>(event(-1)), recorder.process, Effect.succeed(false))
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(writer.started);
    let arrivals = 0;
    const streams = Array.from({ length: 5 }, (_, stream) =>
      Array.from({ length: 64 }, (_, n) => snapshot(`${stream}:${n}`, `${stream}:${n}`)),
    );
    const consumers = yield* Effect.forEach(streams, (snapshots) =>
      recorder
        .consume(
          Stream.fromIterable<Item>(snapshots).pipe(
            Stream.tap(() =>
              Effect.sync(() => {
                arrivals++;
              }),
            ),
          ),
          recorder.process,
          Effect.succeed(false),
        )
        .pipe(Effect.forkScoped({ startImmediately: true })),
    );
    yield* TestClock.adjust(0);
    // 256 queued, plus at most one read per stream waiting for room.
    assert.isAtMost(arrivals, 256 + streams.length);
    yield* Deferred.succeed(writer.release, undefined);
    yield* Fiber.join(leading);
    yield* Effect.forEach(consumers, Fiber.join, { discard: true });
    assert.lengthOf((yield* Queue.takeAll(recorder.output)).flat(), 1 + 5 * 64);
  }),
);

it.effect.each([
  { starved: false, order: ["finishing", "main", "subagent"] },
  // Waiting 30 seconds ranks delegated work like a person's own conversation.
  { starved: true, order: ["finishing", "subagent", "main"] },
  { starved: false, reading: "subagent", order: ["subagent", "finishing", "main"] },
])(
  "orders a backlog by who reads it, thread kind and a finishing control: $order",
  ({ starved, reading, order }) =>
    Effect.gen(function* () {
      const writer = yield* blockFirstCommit;
      const recorder = yield* recordBatches(writer.block);
      if (reading !== undefined) yield* recorder.read(reading);
      // A conversation nobody reads any more ranks like the others.
      yield* Effect.scoped(recorder.read("main"));
      const leading = yield* recorder
        .consume(Stream.make<Array<Item>>(event(-1)), recorder.process, Effect.succeed(false))
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(writer.started);
      const streams = [
        { name: "subagent", delegated: true, finishing: false },
        { name: "main", delegated: false, finishing: false },
        { name: "finishing", delegated: false, finishing: true },
      ];
      const pulled = yield* Deferred.make<void>();
      let arrivals = 0;
      const consumers = yield* Effect.forEach(streams, ({ name, delegated, finishing }) =>
        recorder
          .consume(
            // Open streams, so only the control marks a stream as finishing; its end would too.
            Stream.concat(
              Stream.make<Array<Item>>(snapshot(name, name, name), ...(finishing ? [control] : [])),
              Stream.never,
            ).pipe(
              Stream.tap(() =>
                ++arrivals === streams.length + 1
                  ? Deferred.succeed(pulled, undefined)
                  : Effect.void,
              ),
            ),
            recorder.process,
            Effect.succeed(false),
            () => Effect.succeed(true),
            { threadId: name, delegated },
          )
          .pipe(Effect.forkScoped({ startImmediately: true })),
      );
      yield* Deferred.await(pulled);
      yield* TestClock.adjust(starved ? "30 seconds" : 0);
      yield* Deferred.succeed(writer.release, undefined);
      yield* Fiber.join(leading);
      const outputs = yield* Queue.takeN(recorder.output, 3);
      yield* Effect.forEach(consumers, Fiber.interrupt, { discard: true });
      assert.deepEqual(Array.from(outputs), [
        [event(-1)],
        order.map((name) => snapshot(name, name, name)),
        [control],
      ]);
    }),
);

it.effect.each(["failure", "stop"] as const)(
  "flushes the prefix and respects a source %s barrier",
  (mode) =>
    Effect.gen(function* () {
      const seen: Item[] = [];
      const coordinator = yield* ProviderCommitBatch.make((work) => work);
      const source =
        mode === "failure"
          ? Stream.concat(
              Stream.make<Array<Item>>(event(1), event(2)),
              Stream.fail("provider failed"),
            )
          : Stream.make<Array<Item>>(event(1), control, event(2));
      const exit = yield* coordinator
        .consume(
          source,
          (raw) =>
            Effect.sync(() => {
              seen.push(raw);
            }),
          Effect.succeed(mode === "stop"),
        )
        .pipe(Effect.exit);
      assert.deepEqual(seen, mode === "failure" ? [event(1), event(2)] : [event(1), control]);
      assert.equal(Exit.isFailure(exit), mode === "failure");
      assert.equal(
        yield* coordinator.barrier(Effect.succeed("still available")),
        "still available",
      );
    }),
);

it.effect("returns from an interrupted stream only after its running snapshot finishes", () =>
  Effect.gen(function* () {
    const running = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const finished: Array<string> = [];
    const coordinator = yield* ProviderCommitBatch.make((work) => work);
    const consumer = yield* coordinator
      .consume(
        Stream.concat(Stream.make<Array<Item>>(event(1), event(2)), Stream.never),
        (raw) =>
          raw.type === "message.updated" && raw.message.text === "delta:1"
            ? Deferred.succeed(running, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(
                  Effect.sync(() => {
                    finished.push(raw.message.text);
                  }),
                ),
              )
            : Effect.sync(() => {
                finished.push("later snapshot");
              }),
        Effect.succeed(false),
      )
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(running);
    const interrupted = yield* Fiber.interrupt(consumer).pipe(
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* TestClock.adjust(0);
    assert.isUndefined(interrupted.pollUnsafe());
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(interrupted);
    // The running snapshot finished; the one taken behind it never starts.
    assert.deepEqual(finished, ["delta:1"]);
  }),
);
