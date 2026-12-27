import type * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import { providerEventBytes } from "@nodex/provider-core/server/ProviderAdapter";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";

/**
 * Provider streams share the writer's commits. Each commit appends its events to the log and
 * the projection's B-tree pages, so a transaction that carries several streamed snapshots writes
 * each touched page once instead of once per snapshot.
 *
 * Only full-state snapshots batch: a node, message, turn item or plan, which an idempotent write
 * records whole. Everything else a stream carries, such as a provider turn, request, terminal or
 * a conditional write, runs in stream order outside the shared commit once that stream's queued
 * snapshots have committed. Writes outside a stream wait only for queued snapshots of the
 * Threads they touch, through `barrier`, so processing a snapshot must never wait for a lock such
 * a write may hold.
 */
const MAX_EVENTS = 64;
const MAX_BYTES = 1024 * 1024;
// While another write or a reader waits, a shared transaction stops taking jobs after this long.
const MAX_HOLD_NANOS = 100_000_000n;
// A stream waiting this long ranks like a main Thread, so delegated work cannot starve.
const STARVATION_MILLIS = 30_000;
// Bounds snapshots held across stream queues; a full backlog makes streams wait to read more.
const MAX_QUEUED = 4 * MAX_EVENTS;

export type ProviderSnapshot = Extract<
  ProviderAdapter.ProviderAdapterV2Event,
  { readonly type: "node.updated" | "message.updated" | "turn_item.updated" | "plan.updated" }
>;
const requestKinds: ReadonlySet<string> = new Set(["approval_request", "user_input_request"]);
/**
 * A node, message, turn item or plan, except the node and card of an approval or question: a
 * person acts on those against current state, so they commit in order like the request itself.
 */
const isSnapshot = (event: { readonly type: string }): event is ProviderSnapshot => {
  const snapshot = event as ProviderSnapshot;
  switch (snapshot.type) {
    case "node.updated":
      return !requestKinds.has(snapshot.node.kind);
    case "turn_item.updated":
      return !requestKinds.has(snapshot.turnItem.type);
    case "message.updated":
    case "plan.updated":
      return true;
    default:
      return false;
  }
};
const snapshotEntity = (event: ProviderSnapshot) => {
  const entity =
    event.type === "node.updated"
      ? event.node
      : event.type === "message.updated"
        ? event.message
        : event.type === "turn_item.updated"
          ? event.turnItem
          : event.plan;
  return { key: `${event.type}:${entity.id}`, threadId: entity.threadId };
};

/** Who a provider stream writes for; ranks its snapshots against other streams'. */
export interface StreamPriority {
  readonly threadId: string;
  /** Delegated work, which yields to a person's own conversations. */
  readonly delegated: boolean;
}

export class ProviderCommitBatchError extends Schema.TaggedError<ProviderCommitBatchError>()(
  "ProviderCommitBatchError",
  { cause: Schema.Defect() },
) {}
export const isProviderCommitBatchError = Schema.is(ProviderCommitBatchError);

interface StreamState {
  readonly owner: { active: boolean };
  readonly priority: StreamPriority | undefined;
  /** Queued snapshots not yet taken into a batch, in stream order. */
  readonly jobs: Array<Job>;
  unsettled: number;
  servedAt: number;
  /** A control, failure or end of this stream waits for its queued snapshots. */
  finishing: boolean;
  /** Completes when the snapshot of this stream that the writer is processing finishes. */
  running: Deferred.Deferred<void> | undefined;
}
interface Job {
  readonly stream: StreamState;
  /** Still in its stream's queue, holding one of the backlog's `MAX_QUEUED` slots. */
  queued: boolean;
  readonly snapshot: ProviderSnapshot;
  readonly key: string;
  /** The snapshot's Thread and its stream's owner, which its processing may also write. */
  readonly threadIds: ReadonlySet<string>;
  readonly queuedAt: number;
  readonly bytes: number;
  readonly execute: Effect.Effect<void, ProviderCommitBatchError>;
  readonly settle: (
    exit: Exit.Exit<void, ProviderCommitBatchError>,
    preserveFailure: boolean,
  ) => Effect.Effect<void>;
  /** Settles a job a later snapshot of the same entity replaced, with that snapshot's outcome. */
  readonly skip: (exit: Exit.Exit<void, ProviderCommitBatchError>) => Effect.Effect<void>;
  readonly cancel: Effect.Effect<void>;
  readonly settled: Effect.Effect<void>;
}
interface Unit {
  readonly job: Job;
  readonly superseded: ReadonlyArray<Job>;
}
interface Batch {
  readonly units: ReadonlyArray<Unit>;
  readonly reason: "ready" | "limit";
  readonly dequeued: number;
}

/** A command's output is stored until a snapshot brings another, so one without it adds to it. */
const omitsOutput = (later: ProviderSnapshot, earlier: ProviderSnapshot) =>
  later.type === "turn_item.updated" &&
  later.turnItem.type === "command_execution" &&
  later.turnItem.output === undefined &&
  earlier.type === "turn_item.updated" &&
  earlier.turnItem.type === "command_execution" &&
  earlier.turnItem.output !== undefined;

/**
 * Snapshots carry an entity's full state, so an earlier one is dropped when a later one of the
 * same entity follows it in this stream with no first appearance of another entity in between.
 * Kept jobs stay in stream order, and entities first appear in the same order as before.
 *
 * Streamed text coalesces too. A provider's text snapshot carries the whole text so far, and a
 * Run derives the durable append from what it last delivered only when the snapshot runs, so the
 * kept snapshot appends what the dropped ones carried. An item's appends still commit in stream
 * order, each on the base and revision the previous one left.
 */
function coalesce(jobs: ReadonlyArray<Job>): Array<Unit> {
  const firstSeen = new Map<string, number>();
  jobs.forEach((job, index) => {
    if (!firstSeen.has(job.key)) firstSeen.set(job.key, index);
  });
  const survivor: Array<number> = Array.from({ length: jobs.length }, (_, index) => index);
  const nextOfKey = new Map<string, number>();
  for (let index = jobs.length - 1; index >= 0; index--) {
    const job = jobs[index]!;
    const next = nextOfKey.get(job.key);
    nextOfKey.set(job.key, index);
    if (next === undefined) continue;
    // What replaces the next one has to replace this one as well.
    let replaced = !omitsOutput(jobs[survivor[next]!]!.snapshot, job.snapshot);
    for (let between = index + 1; replaced && between < next; between++) {
      if (firstSeen.get(jobs[between]!.key)! > index) replaced = false;
    }
    if (replaced) survivor[index] = survivor[next]!;
  }
  const superseded = new Map<number, Array<Job>>();
  jobs.forEach((job, index) => {
    const kept = survivor[index]!;
    if (kept !== index) superseded.set(kept, [...(superseded.get(kept) ?? []), job]);
  });
  return jobs.flatMap((job, index) =>
    survivor[index] === index ? [{ job, superseded: superseded.get(index) ?? [] }] : [],
  );
}

/** Measures a snapshot by what its write carries, the appended suffix for streamed text. */
function snapshotBytes(snapshot: ProviderSnapshot): number {
  try {
    return providerEventBytes(snapshot);
  } catch {
    return 0;
  }
}

const CurrentWorker = Context.Reference<number | undefined>(
  "nodex/runtime/orchestration-v2/ProviderCommitBatch/CurrentWorker",
  { defaultValue: () => undefined },
);

/**
 * True while a snapshot runs inside the shared commit. Its failure rolls back with its unit and
 * fails its stream, so retrying in place could not undo what the failed attempt wrote.
 */
export const inSharedCommit: Effect.Effect<boolean> = Effect.gen(function* () {
  const worker = yield* CurrentWorker;
  return worker !== undefined && worker === (yield* Effect.fiberId);
});

// The worker outlives whatever span was open when its owner was built.
const withoutParentSpan = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.updateContext(
    effect,
    (context: Context.Context<R>) => Context.omit(Tracer.ParentSpan)(context) as Context.Context<R>,
  );

export type Work = Effect.Effect<void, ProviderCommitBatchError>;

export const make = Effect.fnUntraced(function* (
  /** Runs `work` in one transaction, which is about to write `snapshots`. */
  commit: (work: Work, snapshots: ReadonlyArray<ProviderSnapshot>) => Work,
  isolate: {
    /**
     * Runs one stream's share of a commit, so that losing it costs no other stream anything. The
     * share can be lost even after it ran; the result tells, once the transaction has committed.
     */
    readonly share: (
      work: Work,
    ) => Effect.Effect<() => ProviderCommitBatchError | undefined, ProviderCommitBatchError>;
    /** Runs one snapshot of a share, so that its failure keeps the share's earlier ones. */
    readonly snapshot: (work: Work) => Work;
  } = {
    share: Effect.as(() => undefined),
    snapshot: (work) => work,
  },
) {
  const wake = yield* Queue.sliding<void>(1);
  const backlog = yield* Semaphore.make(MAX_QUEUED);
  const streams = new Set<StreamState>();
  const pending = new Set<Job>();
  let closed = false;
  let servings = 0;
  // The snapshots each unfinished `barrier` write waits on.
  const waitingWrites = new Set<ReadonlySet<Job>>();
  const shutdown = Effect.gen(function* () {
    closed = true;
    yield* Queue.shutdown(wake);
    for (const job of pending) yield* job.cancel;
    yield* backlog.releaseAll;
  });
  yield* Effect.addFinalizer(() => shutdown);
  // These helpers run once per raw event; the shared transaction owns the tracing span.
  const enqueue = Effect.fnUntraced(function* <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    stream: StreamState,
    snapshot: ProviderSnapshot,
    skipped: A,
  ) {
    const caller = yield* Effect.context<R>();
    const reply = yield* Deferred.make<A, E | ProviderCommitBatchError>();
    let ownFailure: Cause.Cause<E> | undefined;
    let result: A;
    const release = () => {
      if (pending.delete(job)) stream.unsettled--;
    };
    const entity = snapshotEntity(snapshot);
    const threadIds = new Set<string>([entity.threadId]);
    if (stream.priority !== undefined) threadIds.add(stream.priority.threadId);
    const job: Job = {
      stream,
      queued: false,
      snapshot,
      key: entity.key,
      threadIds,
      queuedAt: yield* Clock.currentTimeMillis,
      bytes: snapshotBytes(snapshot),
      execute: effect.pipe(
        Effect.tapCause((cause) =>
          Effect.sync(() => {
            ownFailure = cause;
          }),
        ),
        Effect.mapError((cause) => new ProviderCommitBatchError({ cause })),
        Effect.provideContext(caller),
        Effect.tap((value) =>
          Effect.sync(() => {
            result = value;
          }),
        ),
        Effect.asVoid,
      ),
      settle: Effect.fnUntraced(function* (
        exit: Exit.Exit<void, ProviderCommitBatchError>,
        preserveFailure: boolean,
      ) {
        release();
        if (Exit.isFailure(exit)) {
          stream.owner.active = false;
          yield* Deferred.failCause(
            reply,
            preserveFailure && ownFailure !== undefined ? ownFailure : exit.cause,
          );
        } else yield* Deferred.succeed(reply, result);
      }),
      skip: (exit) =>
        Exit.isFailure(exit)
          ? job.settle(exit, false)
          : Effect.suspend(() => {
              release();
              return Deferred.succeed(reply, skipped);
            }),
      cancel: Effect.suspend(() => {
        release();
        const dequeued = job.queued;
        job.queued = false;
        return Deferred.interrupt(reply).pipe(
          Effect.andThen(dequeued ? backlog.release(1) : Effect.void),
        );
      }),
      settled: Deferred.await(reply).pipe(Effect.exit, Effect.asVoid),
    };
    yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        if (closed) return yield* Deferred.interrupt(reply);
        yield* restore(backlog.take(1));
        if (closed) {
          yield* backlog.release(1);
          return yield* Deferred.interrupt(reply);
        }
        job.queued = true;
        pending.add(job);
        stream.unsettled++;
        stream.jobs.push(job);
        yield* Queue.offer(wake, undefined);
      }),
    );
    return Deferred.await(reply);
  });
  // How many readers have each Thread open.
  const readers = new Map<string, number>();
  const isRead = (stream: StreamState, job = stream.jobs[0]) =>
    readers.size > 0 &&
    job !== undefined &&
    Array.from(job.threadIds).some((threadId) => readers.has(threadId));
  const rank = (stream: StreamState, now: number) => {
    const starved = now - stream.jobs[0]!.queuedAt >= STARVATION_MILLIS;
    const delegated = stream.priority?.delegated === true && !starved;
    return [isRead(stream) ? 0 : delegated ? 2 : 1, stream.finishing ? 0 : 1, stream.servedAt];
  };
  // The conversation someone is reading first, then a person's other conversations, then delegated
  // work; within a tier, streams finishing a control first, then the stream served longest ago.
  const nextBatch = (now: number, from: Iterable<StreamState> = streams): Batch | undefined => {
    const ready = Array.from(from, (stream) =>
      stream.jobs.length === 0 ? [] : [{ stream, rank: rank(stream, now) }],
    )
      .flat()
      .sort((left, right) => {
        for (let index = 0; index < left.rank.length; index++) {
          const order = left.rank[index]! - right.rank[index]!;
          if (order !== 0) return order;
        }
        return 0;
      });
    if (ready.length === 0) return undefined;
    const units: Array<Unit> = [];
    let bytes = 0;
    let dequeued = 0;
    let reason: Batch["reason"] = "ready";
    for (const { stream } of ready) {
      let take = 0;
      while (take < stream.jobs.length && take < MAX_EVENTS - units.length) {
        const next = stream.jobs[take]!.bytes;
        if (units.length + take > 0 && bytes + next > MAX_BYTES) break;
        bytes += next;
        take++;
      }
      if (take < stream.jobs.length) reason = "limit";
      if (take === 0) break;
      const taken = stream.jobs.splice(0, take);
      for (const job of taken) job.queued = false;
      dequeued += take;
      units.push(...coalesce(taken));
      stream.servedAt = ++servings;
      if (units.length >= MAX_EVENTS || bytes >= MAX_BYTES) break;
    }
    return { units, reason, dequeued };
  };
  // Streams whose next snapshot someone waits to read, except one with snapshots still in `rest`,
  // which come before anything it queued since.
  const readBefore = (rest: ReadonlyArray<Unit>) => {
    const owners = new Set(rest.map(({ job }) => job.stream));
    return Array.from(streams).filter((stream) => !owners.has(stream) && isRead(stream));
  };
  // Commits a prefix of `units` in one transaction and returns how many it took.
  const commitPrefix = (units: ReadonlyArray<Unit>, reason: Batch["reason"]) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const outcomes = new Map<Job, Exit.Exit<void, ProviderCommitBatchError>>();
        const fail = (share: ReadonlyArray<Unit>, cause: Cause.Cause<ProviderCommitBatchError>) => {
          for (const { job } of share) {
            job.stream.owner.active = false;
            if (Exit.isSuccess(outcomes.get(job) ?? Exit.void))
              outcomes.set(job, Exit.failCause(cause));
          }
        };
        let detached: Array<{
          readonly share: ReadonlyArray<Unit>;
          readonly lost: () => ProviderCommitBatchError | undefined;
        }> = [];
        let taken = 0;
        const work = Effect.gen(function* () {
          // A retried transaction runs this again from the first unit.
          outcomes.clear();
          detached = [];
          taken = 0;
          const startedAt = yield* Clock.monotonicTimeNanos;
          // Cutting only helps a write or a reader that needs none of the units still to run.
          const cut = Effect.map(Clock.monotonicTimeNanos, (now) => {
            if (taken === 0 || now - startedAt < MAX_HOLD_NANOS) return false;
            const rest = units.slice(taken);
            const writeWaits = Array.from(waitingWrites).some((jobs) =>
              rest.every(({ job, superseded }) => ![job, ...superseded].some((j) => jobs.has(j))),
            );
            const read = ({ job }: Unit) => isRead(job.stream, job);
            return (
              writeWaits ||
              ((units.slice(0, taken).some(read) || readBefore(rest).length > 0) &&
                !rest.some(read))
            );
          });
          const runUnit = Effect.fnUntraced(function* (
            { job, superseded }: Unit,
            isolated: boolean,
          ) {
            taken++;
            if (!job.stream.owner.active) {
              yield* job.cancel;
              for (const replaced of superseded) yield* replaced.cancel;
              return;
            }
            const running = yield* Deferred.make<void>();
            job.stream.running = running;
            const outcome = yield* (isolated ? isolate.snapshot(job.execute) : job.execute).pipe(
              Effect.exit,
              Effect.ensuring(
                Effect.suspend(() => {
                  if (job.stream.running === running) job.stream.running = undefined;
                  return Deferred.done(running, Exit.void);
                }),
              ),
            );
            outcomes.set(job, outcome);
            if (Exit.isSuccess(outcome)) return;
            job.stream.owner.active = false;
            // Without a savepoint of its own, its writes go with the level around it.
            if (!isolated) yield* Effect.failCause(outcome.cause);
          });
          while (taken < units.length && !(yield* cut)) {
            const { stream } = units[taken]!.job;
            const other = units.findIndex(
              (unit, index) => index > taken && unit.job.stream !== stream,
            );
            const share = units.slice(taken, other < 0 ? units.length : other);
            const run = Effect.gen(function* () {
              for (const unit of share) {
                if (yield* cut) return;
                yield* runUnit(unit, share.length > 1);
              }
            });
            if (share.length === units.length) {
              yield* run;
              continue;
            }
            const outcome = yield* Effect.exit(isolate.share(run));
            if (Exit.isSuccess(outcome)) detached.push({ share, lost: outcome.value });
            else fail(share, outcome.cause);
          }
        });
        const exit = yield* restore(
          commit(
            work,
            units.map(({ job }) => job.snapshot),
          ).pipe(Effect.provideService(CurrentWorker, yield* Effect.fiberId)),
        ).pipe(Effect.exit);
        for (const { share, lost } of detached) {
          const cause = lost();
          if (cause !== undefined) fail(share, Cause.fail(cause));
        }
        const committed = taken === 0 ? units : units.slice(0, taken);
        const jobs = committed.flatMap((unit) => [unit.job, ...unit.superseded]);
        yield* Effect.annotateCurrentSpan({
          "orchestration_v2.work_item_count": committed.length,
          "orchestration_v2.coalesced_work_item_count": jobs.length - committed.length,
          "orchestration_v2.deferred_work_item_count": units.length - committed.length,
          "orchestration_v2.consumer_count": new Set(jobs.map((job) => job.stream)).size,
          "orchestration_v2.snapshot_bytes": jobs.reduce((bytes, job) => bytes + job.bytes, 0),
          "orchestration_v2.batch_flush_reason": reason,
          "orchestration_v2.batch_wait_ms":
            (yield* Clock.currentTimeMillis) - Math.min(...jobs.map((job) => job.queuedAt)),
        });
        for (const { job, superseded } of committed) {
          const outcome = outcomes.get(job) ?? Exit.void;
          const final = Exit.isSuccess(exit) ? outcome : exit;
          yield* job.settle(
            final,
            Exit.isSuccess(exit) ||
              (Exit.isFailure(exit) &&
                Exit.isFailure(outcome) &&
                Cause.squash(exit.cause) === Cause.squash(outcome.cause)),
          );
          for (const replaced of superseded) yield* replaced.skip(final);
        }
        return committed.length;
      }),
    ).pipe(Effect.withSpan("orchestrationV2.ProviderCommitBatch.flush"));
  const commitBatch = Effect.fnUntraced(function* (batch: Batch) {
    yield* backlog.release(batch.dequeued);
    let units = batch.units;
    while (units.length > 0) {
      units = units.slice(yield* commitPrefix(units, batch.reason));
      if (units.length === 0) return;
      // What someone is reading goes between the parts of a batch that was cut, so it waits for
      // one part of other work and the rest of that work still advances after it.
      const read = nextBatch(yield* Clock.currentTimeMillis, readBefore(units));
      if (read !== undefined) {
        yield* backlog.release(read.dequeued);
        let first = read.units;
        while (first.length > 0) first = first.slice(yield* commitPrefix(first, read.reason));
      }
    }
  });
  yield* Effect.forever(
    Effect.gen(function* () {
      const batch = nextBatch(yield* Clock.currentTimeMillis);
      yield* batch === undefined ? Queue.take(wake) : commitBatch(batch);
    }),
  ).pipe(Effect.ensuring(shutdown), withoutParentSpan, Effect.forkScoped);
  /** Someone is reading this Thread while the scope is open, so its snapshots commit first. */
  const read = (threadId: string) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        readers.set(threadId, (readers.get(threadId) ?? 0) + 1);
      }),
      () =>
        Effect.sync(() => {
          const left = readers.get(threadId)! - 1;
          if (left > 0) readers.set(threadId, left);
          else readers.delete(threadId);
        }),
    );
  /**
   * Runs `effect` after queued snapshots that may write `threadIds` commit; omitted, after every
   * queued snapshot. Other Threads' snapshots never delay it.
   */
  const barrier = Effect.fnUntraced(function* <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    threadIds?: ReadonlyArray<string>,
  ) {
    if (closed) return yield* Effect.interrupt;
    if ((yield* CurrentWorker) === (yield* Effect.fiberId)) return yield* effect;
    const jobs: ReadonlySet<Job> = new Set(
      Array.from(pending).filter(
        (job) => threadIds === undefined || threadIds.some((id) => job.threadIds.has(id)),
      ),
    );
    return yield* Effect.uninterruptibleMask((restore) => {
      waitingWrites.add(jobs);
      return restore(
        Effect.gen(function* () {
          for (const job of jobs) yield* job.settled;
          if (closed) return yield* Effect.interrupt;
          return yield* effect;
        }),
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            waitingWrites.delete(jobs);
          }),
        ),
      );
    });
  });
  /**
   * Processes `source` in order. A snapshot that `canBatch` admits joins the shared commit; any
   * other item runs after this stream's queued snapshots settle, followed by `after`, which ends
   * the stream when it returns true. Other streams' snapshots never delay this stream's items.
   */
  const consume = Effect.fnUntraced(function* <A extends { readonly type: string }, E, R, E2, R2>(
    source: Stream.Stream<A, E, R>,
    process: (event: A) => Effect.Effect<void, E2, R2>,
    after: Effect.Effect<boolean, E2, R2>,
    /** Only a hint, read before earlier snapshots run; processing decides again. */
    canBatch: (event: A & ProviderSnapshot) => Effect.Effect<boolean, never, R2> = () =>
      Effect.succeed(true),
    priority?: StreamPriority,
  ) {
    const stream: StreamState = {
      owner: { active: true },
      priority,
      jobs: [],
      unsettled: 0,
      servedAt: 0,
      finishing: false,
      running: undefined,
    };
    streams.add(stream);
    const signals = source.pipe(
      Stream.map((event) => ({ _tag: "Event" as const, event })),
      Stream.catchCause((cause) => Stream.succeed({ _tag: "Failure" as const, cause })),
      Stream.concat(Stream.succeed({ _tag: "End" as const })),
    );
    let resume: Effect.Effect<void> = Effect.void;
    // Items handed to the reply stage that have not finished there.
    let outstanding = 0;
    let stopped = false;
    const settle = (stop: boolean) =>
      Effect.sync(() => {
        if (stop) {
          stopped = true;
          stream.owner.active = false;
        }
        return stop;
      });
    // Replies run in order, so an end, a failure and controls follow this stream's earlier
    // snapshots without waiting for other streams' work. A control with nothing ahead of it runs
    // at once, as it would without a shared writer.
    yield* signals.pipe(
      Stream.mapEffect((signal) =>
        Effect.gen(function* () {
          yield* resume;
          // Nothing read after the stream stops runs.
          if (stopped) return { reply: Effect.succeed(true), processed: undefined, check: false };
          const snapshot =
            signal._tag === "Event" && isSnapshot(signal.event) && (yield* canBatch(signal.event))
              ? signal.event
              : undefined;
          if (snapshot === undefined && outstanding === 0) {
            if (signal._tag === "Failure") return yield* Effect.failCause(signal.cause);
            const stop =
              signal._tag === "End" || (yield* process(signal.event).pipe(Effect.andThen(after)));
            return {
              reply: Effect.succeed(yield* settle(stop)),
              processed: undefined,
              check: false,
            };
          }
          const processed = yield* Deferred.make<void>();
          let reply: Effect.Effect<boolean, E | E2 | ProviderCommitBatchError, R2>;
          let check = false;
          if (snapshot !== undefined) {
            reply = yield* enqueue(
              process(snapshot).pipe(Effect.as(false)),
              stream,
              snapshot,
              false,
            );
          } else {
            if (stream.unsettled > 0) stream.finishing = true;
            if (signal._tag === "End") reply = Effect.succeed(true);
            else if (signal._tag === "Failure") reply = Effect.failCause(signal.cause);
            else {
              const event = signal.event;
              reply = Effect.sync(() => {
                stream.finishing = false;
              }).pipe(Effect.andThen(process(event)), Effect.as(false));
              check = true;
              resume = Deferred.await(processed);
            }
          }
          outstanding++;
          return { reply, processed, check };
        }),
      ),
      Stream.buffer({ capacity: MAX_EVENTS }),
      Stream.mapEffect(({ reply, processed, check }) =>
        processed === undefined
          ? reply
          : reply.pipe(
              Effect.flatMap((end) =>
                end ? Effect.succeed(true) : check ? after : Effect.succeed(false),
              ),
              Effect.flatMap(settle),
              Effect.ensuring(
                Effect.suspend(() => {
                  outstanding--;
                  return Deferred.succeed(processed, undefined);
                }),
              ),
            ),
      ),
      Stream.takeUntil(Boolean),
      Stream.runDrain,
      Effect.ensuring(
        Effect.gen(function* () {
          stream.owner.active = false;
          streams.delete(stream);
          for (const job of stream.jobs.splice(0)) yield* job.cancel;
          // Taken snapshots no longer start, and one already running finishes first, so none of
          // this stream's items runs after it returns.
          if (stream.running !== undefined) yield* Deferred.await(stream.running);
        }),
      ),
    );
  });
  return { barrier, consume, read };
});
