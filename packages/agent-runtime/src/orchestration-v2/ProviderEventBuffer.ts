import type { ProviderThreadId, ThreadId } from "@nodex/runtime-contracts";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import * as BoundedQueue from "@nodex/runtime-shared/BoundedQueue";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { openProviderEventSpool } from "../platform/node/ProviderEventSpool.ts";

export function providerEventThreadId(
  event: ProviderAdapter.ProviderAdapterV2Event,
): ThreadId | undefined {
  switch (event.type) {
    case "app_thread.created":
      return event.appThread.id;
    case "provider_thread.updated":
      return event.providerThread.appThreadId ?? undefined;
    case "provider_turn.updated":
    case "runtime_request.updated":
    case "message.delivery.updated":
    case "model_request.reported":
      return event.threadId;
    case "node.updated":
      return event.node.threadId;
    case "subagent.updated":
      return event.subagent.threadId;
    case "message.updated":
      return event.message.threadId;
    case "turn_item.updated":
      return event.turnItem.threadId;
    case "plan.updated":
      return event.plan.threadId;
    default:
      return undefined;
  }
}

export function providerEventProviderThreadId(
  event: ProviderAdapter.ProviderAdapterV2Event,
): ProviderThreadId | undefined {
  switch (event.type) {
    case "provider_thread.updated":
      return event.providerThread.id;
    case "provider_turn.updated":
      return event.providerTurn.providerThreadId;
    case "turn.terminal":
      return event.providerThreadId;
    case "turn_item.updated":
      return event.turnItem.providerThreadId ?? undefined;
    case "node.updated":
      return event.node.providerThreadId ?? undefined;
    case "subagent.updated":
      return event.subagent.providerThreadId ?? undefined;
    default:
      return undefined;
  }
}

/**
 * Learns from a session's own events which app thread each one belongs to, and which
 * native child threads descend from which.
 */
export function makeProviderEventAddresses() {
  const threadByProvider = new Map<ProviderThreadId, ThreadId>();
  const parentByChild = new Map<ThreadId, ThreadId>();
  return {
    /** The event's app thread, or undefined while no event has named it. */
    resolve(event: ProviderAdapter.ProviderAdapterV2Event): ThreadId | undefined {
      const threadId = providerEventThreadId(event);
      const providerThreadId = providerEventProviderThreadId(event);
      if (event.type === "provider_thread.updated" || event.type === "provider_turn.updated") {
        if (threadId !== undefined && providerThreadId !== undefined)
          threadByProvider.set(providerThreadId, threadId);
      } else if (event.type === "app_thread.created") {
        const { relationshipToParent, parentThreadId } = event.appThread.lineage;
        if (relationshipToParent === "subagent" && parentThreadId !== null)
          parentByChild.set(event.appThread.id, parentThreadId);
      } else if (event.type === "subagent.updated" && event.subagent.childThreadId !== null) {
        if (event.subagent.origin === "provider_native")
          parentByChild.set(event.subagent.childThreadId, event.subagent.threadId);
        for (const member of ProviderAdapter.workflowMemberThreads(event))
          parentByChild.set(member.id, event.subagent.childThreadId);
      }
      return (
        threadId ??
        (providerThreadId === undefined ? undefined : threadByProvider.get(providerThreadId))
      );
    },
    /** The thread itself, then each observed ancestor up to the top of its work tree. */
    lineage(threadId: ThreadId): ReadonlySet<ThreadId> {
      const lineage = new Set<ThreadId>();
      let current: ThreadId | undefined = threadId;
      while (current !== undefined && !lineage.has(current)) {
        lineage.add(current);
        current = parentByChild.get(current);
      }
      return lineage;
    },
    clear() {
      threadByProvider.clear();
      parentByChild.clear();
    },
  };
}
export type ProviderEventAddresses = ReturnType<typeof makeProviderEventAddresses>;

/**
 * FIFO delivery preserves cross-thread causality; admission budgets belong to individual threads.
 * Only streamed text and a subagent's progress can arrive early, with the waiting event of the same
 * record that they join: nothing depends on either.
 */
export const makeProviderEventBuffer = Effect.fnUntraced(function* (options: {
  readonly mapOverflow: (
    cause: BoundedQueue.BufferOverflow,
  ) => ProviderAdapter.ProviderAdapterEventStreamError;
  readonly maxItems?: number;
  readonly maxBytes?: number;
}) {
  type Lane = {
    readonly key: string;
    readonly events: Array<BoundedQueue.Waiting<ProviderAdapter.ProviderAdapterV2Event>>;
    readonly backlog: BoundedQueue.Backlog<ProviderAdapter.ProviderAdapterV2Event>;
    loss?: Extract<ProviderAdapter.ProviderAdapterV2Observation, { type: "observation_loss" }>;
  };
  const ready = yield* Queue.unbounded<Lane, ProviderAdapter.ProviderAdapterV2Error>();
  const lanes = new Map<string, Lane>();
  const addresses = makeProviderEventAddresses();
  const providerByThread = new Map<ThreadId, string>();
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      Queue.shutdownUnsafe(ready);
      lanes.clear();
      addresses.clear();
      providerByThread.clear();
    }),
  );
  const maxItems = options.maxItems ?? BoundedQueue.AGENT_OUTPUT_BUDGET.maxItems;
  const maxBytes = options.maxBytes ?? BoundedQueue.AGENT_OUTPUT_BUDGET.maxBytes;
  const openLane = (key: string): Lane => {
    const lane: Lane = {
      key,
      events: [],
      backlog: new BoundedQueue.Backlog({
        maxItems,
        maxBytes,
        sizeOf: ProviderAdapter.providerEventBytes,
        joining: ProviderAdapter.joiningProgress,
      }),
    };
    lanes.set(key, lane);
    return lane;
  };
  const route = (event: ProviderAdapter.ProviderAdapterV2Event) => {
    if (event.type === "provider_thread.updated" && event.providerThread.appThreadId !== null)
      providerByThread.set(event.providerThread.appThreadId, event.providerThread.id);
    const providerThreadId = providerEventProviderThreadId(event);
    const threadId = addresses.resolve(event);
    // App-thread-only artifacts join the already routed provider lane.
    const key =
      providerThreadId ??
      (threadId === undefined ? "session" : (providerByThread.get(threadId) ?? threadId));
    return { key, threadId };
  };
  const lose = (
    key: string,
    threadId: ThreadId | undefined,
    cause: ProviderAdapter.ProviderAdapterV2Error,
  ) => {
    const lane = lanes.get(key) ?? openLane(key);
    if (lane.loss !== undefined) return;
    // The loss arrives with the token of the first event it replaces.
    if (lane.events.length === 0) Queue.offerUnsafe(ready, lane);
    lane.loss = { type: "observation_loss", threadId, cause };
    lane.events.length = 0;
    lane.backlog.clear();
  };
  const observations = Stream.fromEffectRepeat(
    Queue.take(ready).pipe(
      Effect.map((lane): ProviderAdapter.ProviderAdapterV2Observation | undefined => {
        // Tokens of events a loss discarded find their lane closed.
        if (lanes.get(lane.key) !== lane) return undefined;
        const entry = lane.events.shift();
        if (entry !== undefined) lane.backlog.release(entry);
        if (lane.events.length === 0) lanes.delete(lane.key);
        return entry === undefined ? lane.loss : { type: "event", event: entry.value };
      }),
    ),
  ).pipe(Stream.filter((signal) => signal !== undefined));
  return {
    observations,
    events: observations.pipe(
      Stream.mapEffect((signal) =>
        signal.type === "event" ? Effect.succeed(signal.event) : Effect.fail(signal.cause),
      ),
    ),
    offer: (event: ProviderAdapter.ProviderAdapterV2Event) =>
      Effect.sync(() => {
        if (ready.state._tag !== "Open") return;
        const { key, threadId } = route(event);
        const lane = lanes.get(key) ?? openLane(key);
        if (lane.loss !== undefined) return;
        const entry = lane.backlog.admit(event);
        if (entry === "joined") return;
        if (entry === "overflow") {
          const cause = new BoundedQueue.BufferOverflow({
            label: "Codex native thread events",
            maxItems,
            maxBytes,
          });
          lose(key, threadId, options.mapOverflow(cause));
          return;
        }
        lane.events.push(entry);
        Queue.offerUnsafe(ready, lane);
      }),
    lose: (threadId: ThreadId, cause: ProviderAdapter.ProviderAdapterV2Error) =>
      Effect.sync(() => lose(providerByThread.get(threadId) ?? threadId, threadId, cause)),
    fail: (cause: ProviderAdapter.ProviderAdapterV2Error) =>
      Queue.fail(ready, cause).pipe(Effect.asVoid),
  };
});

/**
 * A Run may write more slowly than its Agent talks. Keep the newest events in memory so
 * progress can still join them. Once a reader owns the stream, move the oldest waiting
 * events to private temporary storage as needed. The shared pump must never wait for
 * that reader: it also carries other chats and the answers to control requests.
 */
export const makeProviderEventSubscription = Effect.fnUntraced(function* (options: {
  readonly threadId: ThreadId;
  readonly mapError: (cause: unknown) => ProviderAdapter.ProviderAdapterEventStreamError;
  readonly maxBytes?: number;
}) {
  type Event = ProviderAdapter.ProviderAdapterV2Event;
  type StreamError = ProviderAdapter.ProviderAdapterV2Error;
  const buffer = yield* BoundedQueue.make<Event, StreamError>({
    label: "Provider event subscription",
    maxItems: BoundedQueue.AGENT_OUTPUT_BUDGET.maxItems,
    maxBytes: options.maxBytes ?? BoundedQueue.AGENT_OUTPUT_BUDGET.maxBytes,
    sizeOf: ProviderAdapter.providerEventBytes,
    joining: ProviderAdapter.joiningProgress,
    mapOverflow: options.mapError,
  });
  let reading = false;
  let spool: ReturnType<typeof openProviderEventSpool> | undefined;
  const discardSpool = () => {
    spool?.close();
    spool = undefined;
  };
  const fail = (cause: Cause.Cause<StreamError>) =>
    Effect.sync(() => {
      discardSpool();
      BoundedQueue.failCauseUnsafe(buffer, cause);
    });
  const spillOldest = Effect.try({
    try: () => {
      const entry = Queue.takeUnsafe(buffer.queue);
      if (entry === undefined || Exit.isFailure(entry)) return false;
      spool ??= openProviderEventSpool();
      spool.append(entry.value.value);
      buffer.backlog.release(entry.value);
      return true;
    },
    catch: options.mapError,
  });
  const makeRoom = Effect.fnUntraced(function* (event: Event) {
    const remaining = yield* Effect.try({
      try: () => buffer.maxBytes - ProviderAdapter.providerEventBytes(event),
      catch: options.mapError,
    });
    // A single oversized event still needs normal observation recovery. Otherwise
    // move one event at a time so a large incoming item doesn't monopolize the pump.
    if (remaining < 0) {
      discardSpool();
      BoundedQueue.overflowUnsafe(buffer);
      return false;
    }
    while (buffer.backlog.bytes > remaining) {
      if (!(yield* spillOldest)) return false;
    }
    return yield* BoundedQueue.offer(buffer, event);
  });
  const offer = Effect.fnUntraced(function* (event: Event) {
    // An unopened subscription has no consumer scope to release temporary storage.
    if (!reading) return yield* BoundedQueue.offer(buffer, event);
    if (yield* BoundedQueue.tryOffer(buffer, event)) return true;
    if (buffer.queue.state._tag !== "Open") return false;
    return yield* makeRoom(event).pipe(
      Effect.catch((error) => fail(Cause.fail(error)).pipe(Effect.as(false))),
    );
  });
  // A wake only means there is work. The event that woke us may itself have moved to
  // disk before this fiber runs, so choose the head and take it in one synchronous step.
  const take: Effect.Effect<Event, StreamError | Cause.Done> = Effect.suspend(() => {
    reading = true;
    if (spool !== undefined) {
      try {
        const event = spool.take();
        if (event !== undefined) return Effect.succeed(event);
        discardSpool();
      } catch (cause) {
        return Effect.fail(options.mapError(cause));
      }
    }
    const entry = Queue.takeUnsafe(buffer.queue);
    if (entry === undefined) return Effect.andThen(Queue.peek(buffer.queue), take);
    if (Exit.isFailure(entry)) return Effect.failCause(entry.cause);
    buffer.backlog.release(entry.value);
    return Effect.succeed(entry.value.value);
  });
  const close = Effect.sync(() => {
    discardSpool();
    Queue.endUnsafe(buffer.queue);
    Queue.shutdownUnsafe(buffer.queue);
    buffer.backlog.clear();
  });
  return {
    threadId: options.threadId,
    offer,
    events: Stream.fromEffectRepeat(take).pipe(Stream.ensuring(close)),
    close,
    end: BoundedQueue.end(buffer),
    fail,
    failAfterDrain: (error: StreamError) => BoundedQueue.failAfterDrain(buffer, error),
  };
});
export type ProviderEventSubscription = Effect.Success<
  ReturnType<typeof makeProviderEventSubscription>
>;
