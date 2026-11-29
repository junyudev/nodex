import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { AgentRuntimeApplication } from "../../main/agent-runtime/AgentRuntimeApplication";
import { AgentRuntimeSupervisor } from "../../main/agent-runtime/AgentRuntimeSupervisor";
import { DatabaseNotifierRuntime } from "../../main/host-runtime/DatabaseNotifierRuntime";
import type { ExecutionHoldInvalidation } from "./reconcile-execution-holds";

const all: ExecutionHoldInvalidation = { kind: "all" };

const combineTargets = (batch: readonly ExecutionHoldInvalidation[]): ExecutionHoldInvalidation => {
  const ids = new Set<string>();
  for (const target of batch) {
    if (target.kind === "all") return all;
    for (const id of target.session_ids) ids.add(id);
  }
  return { kind: "sessions", session_ids: [...ids] };
};

/** Core publishes policy changes and both sides of placement changes, including CLI writes. */
export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const runtime = yield* AgentRuntimeApplication;
    const supervisor = yield* AgentRuntimeSupervisor;
    const notifier = yield* DatabaseNotifierRuntime;
    const ready = supervisor.connectionChanges.pipe(
      Stream.map((state) => (state.status === "ready" ? state.generation : null)),
      Stream.changes,
      Stream.filter((generation) => generation !== null),
      Stream.map(() => all),
    );
    yield* Stream.mergeAll(
      [
        notifier.executionHoldInvalidations,
        ready,
        Stream.tick("10 minutes").pipe(
          Stream.drop(1),
          Stream.map(() => all),
        ),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Stream.groupedWithin(100, "100 millis"),
      Stream.runForEach((batch) =>
        Effect.gen(function* () {
          const requested = yield* runtime.reconcileExecutionHolds(combineTargets(batch));
          if (!requested.length) return;
          yield* Effect.gen(function* () {
            let pending = requested;
            while (pending.length) {
              yield* Effect.sleep("250 millis");
              pending = yield* runtime.reconcileExecutionHolds({
                kind: "sessions",
                session_ids: pending,
              });
            }
          }).pipe(Effect.timeout("30 seconds"));
        }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("Execution holds await reconciliation", { cause }),
          ),
        ),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
  }),
);
