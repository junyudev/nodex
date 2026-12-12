import { publishAutomationProblems } from "../automation-application/AutomationProblemEvents";
import { isDeepStrictEqual } from "node:util";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type { components } from "@nodex/core-protocol";
import { createUuidV7 } from "../../shared/uuid-v7";
import { CodexApplicationEventHub } from "../../main/codex-application/CodexApplicationEventHub";
import { notificationSession } from "./notification-session";
import { CoreModules } from "../../main/core-runtime/CoreModules";
import { DatabaseNotifierRuntime } from "../../main/host-runtime/DatabaseNotifierRuntime";
import { getLogger } from "../../main/logging/logger";
import { AgentRuntimeSessionActivity } from "../../main/agent-runtime/AgentRuntimeSessionActivity";
import { ManagedChatFacts, live as factsLive } from "./ManagedChatFacts";
import { observeManagedChat, unavailableManagedChatFacts } from "./managed-chat-observation";

type Observer = components["schemas"]["SessionExecutionObserver"];
const BATCH_SIZE = 50;
export const make = Effect.gen(function* () {
  const core = yield* CoreModules;
  const events = yield* CodexApplicationEventHub;
  const facts = yield* ManagedChatFacts;
  const lane = yield* Semaphore.make(1);
  const observed = new Map<string, string>();
  const logger = getLogger({ component: "chat-execution-monitor" });
  const capture = Effect.fn("ChatExecutionMonitor.capture")(function* (observer: Observer) {
    const current = yield* facts.read(observer.session_id, observer.managed, observer.scopes);
    const previous = observer.observation ?? null;
    const now = yield* Clock.currentTimeMillis;
    const restartStallClock = observed.get(observer.session_id) !== observer.since;
    const observation = observeManagedChat({ previous, facts: current, now, restartStallClock });
    const scopedFacts = new Map(
      current.scoped?.map(({ scope, facts }) => [`${scope.kind}:${scope.id}`, facts]),
    );
    const scopedObservations = (observer.scopes ?? []).flatMap(
      ({ scope, observation: recorded }) => {
        const previous = recorded ?? null;
        const facts =
          scopedFacts.get(`${scope.kind}:${scope.id}`) ??
          (previous && current.state === "unavailable" ? unavailableManagedChatFacts : null);
        if (!facts) return [];
        const observation = observeManagedChat({ previous, facts, now, restartStallClock });
        return isDeepStrictEqual(observation, previous) ? [] : [{ scope, observation }];
      },
    );
    if (scopedObservations.length || !isDeepStrictEqual(observation, previous)) {
      // Each batch must stay within Core's observation limit and use the next revision.
      for (let offset = 0; offset < Math.max(1, scopedObservations.length); offset += BATCH_SIZE) {
        const result = yield* core.workspace.apply(
          {
            operationId: `chat-execution:observe:${createUuidV7()}`,
            intent: {
              kind: "record_session_execution",
              session_id: observer.session_id,
              expected_revision: observer.revision + offset / BATCH_SIZE,
              observation,
              scoped_observations: scopedObservations.slice(offset, offset + BATCH_SIZE),
            },
          },
          undefined,
          null,
        );
        publishAutomationProblems(events, result);
      }
    }
    observed.set(observer.session_id, observer.since);
  });
  const attempt = (observer: Observer) =>
    capture(observer).pipe(
      Effect.timeout("30 seconds"),
      Effect.catchCause(() =>
        Effect.sync(() =>
          logger.warn("Chat execution observation awaits retry", {
            sessionId: observer.session_id,
          }),
        ),
      ),
    );
  const sweep = lane.withPermits(1)(
    Effect.gen(function* () {
      let after: string | null = null;
      const live = new Set<string>();
      for (;;) {
        const page = yield* core.workspace.read(
          { kind: "session_execution_observers", after_session_id: after, limit: BATCH_SIZE },
          undefined,
          null,
        );
        if (page.value.kind !== "session_execution_observers") return;
        const sessions: readonly Observer[] = page.value.observers;
        for (const observer of sessions) live.add(observer.session_id);
        yield* Effect.forEach(sessions, attempt, { concurrency: 4, discard: true });
        if (sessions.length < BATCH_SIZE) break;
        after = sessions.at(-1)!.session_id;
      }
      for (const id of observed.keys()) if (!live.has(id)) observed.delete(id);
    }).pipe(
      Effect.catchCause(() => Effect.sync(() => logger.warn("Chat execution sweep awaits retry"))),
    ),
  );
  const wake = Effect.fn("ChatExecutionMonitor.wake")(function* (sessionId: string) {
    yield* lane.withPermits(1)(
      Effect.gen(function* () {
        const snapshot = yield* core.workspace.read(
          { kind: "session_execution_observer", session_id: sessionId },
          undefined,
          null,
        );
        if (snapshot.value.kind === "session_execution_observer" && snapshot.value.observer)
          yield* attempt(snapshot.value.observer);
      }),
    );
  }, Effect.ignoreCause());
  return { sweep, wake };
});

/** Scope-owned occurrences are wakeups; Core snapshots and dedupe keys survive dropped wakeups. */
export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const { sweep, wake } = yield* make;
    const core = yield* CoreModules;
    const notifier = yield* DatabaseNotifierRuntime;
    const hub = yield* CodexApplicationEventHub;
    const runtimeActivity = yield* AgentRuntimeSessionActivity;
    yield* hub.events.pipe(
      Stream.runForEach((event) => {
        if (event.kind !== "threadNotification") return Effect.void;
        const notification = event.value;
        return notificationSession(core, notification).pipe(
          Effect.flatMap((sessionId) => (sessionId ? wake(sessionId) : Effect.void)),
          Effect.ignore,
        );
      }),
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* Stream.mergeAll(
      [
        runtimeActivity.activityChanges.pipe(Stream.map(() => undefined)),
        runtimeActivity.connectionChanges.pipe(Stream.map(() => undefined)),
        notifier.projectSessionInvalidations.pipe(Stream.map(() => undefined)),
        Stream.fromSchedule(Schedule.spaced("120 seconds")).pipe(Stream.map(() => undefined)),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Stream.debounce("250 millis"),
      Stream.runForEach(() => sweep),
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* sweep.pipe(Effect.forkScoped);
  }),
).pipe(Layer.provide(factsLive));
