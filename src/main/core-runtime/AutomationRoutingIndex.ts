import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as MutableRef from "effect/MutableRef";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { AutomationReadSnapshot } from "../core-client/types";
import { CoreModules } from "./CoreModules";
import type { CoreRuntimeError } from "./CoreRuntimeError";

export type AutomationRoutingRun = Extract<
  AutomationReadSnapshot["value"],
  { readonly kind: "runs" }
>["window"]["items"][number];

export interface AutomationRoutingCommit {
  readonly runs?: {
    readonly removeRunIds?: readonly string[];
    readonly upsert?: readonly AutomationRoutingRun[];
  };
}

export class AutomationRoutingIndexError extends Schema.TaggedError<AutomationRoutingIndexError>()(
  "AutomationRoutingIndexError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

interface AutomationRoutingState {
  readonly accepting: boolean;
  readonly completedRefresh: number;
  readonly mutationRevision: number;
  readonly requestedRefresh: number;
  readonly runAutomationByRunId: ReadonlyMap<string, string>;
}

export class AutomationRoutingIndex extends Context.Service<
  AutomationRoutingIndex,
  {
    /** Applies the routing consequences of one successfully committed Core mutation. */
    readonly commit: (input: AutomationRoutingCommit) => void;
    /** Rebuilds the complete routing projection from canonical Core state. */
    readonly synchronize: Effect.Effect<void, CoreRuntimeError | AutomationRoutingIndexError>;
    readonly runAutomationId: (runId: string) => string | null;
  }
>()("nodex/main/core-runtime/AutomationRoutingIndex") {}

const emptyState = (): AutomationRoutingState => ({
  accepting: true,
  completedRefresh: 0,
  mutationRevision: 0,
  requestedRefresh: 0,
  runAutomationByRunId: new Map(),
});

const runIndex = (items: readonly AutomationRoutingRun[]): ReadonlyMap<string, string> =>
  new Map(items.map((item) => [item.run_id, item.automation_id] as const));

const applyCommit = (
  state: AutomationRoutingState,
  input: AutomationRoutingCommit,
): AutomationRoutingState => {
  if (!state.accepting) return state;

  const runAutomationByRunId = new Map(state.runAutomationByRunId);
  const runChanges = input.runs;

  for (const runId of runChanges?.removeRunIds ?? []) {
    runAutomationByRunId.delete(runId);
  }
  for (const run of runChanges?.upsert ?? []) {
    runAutomationByRunId.set(run.run_id, run.automation_id);
  }

  return {
    ...state,
    mutationRevision: state.mutationRevision + 1,
    runAutomationByRunId,
  };
};

/**
 * Owns the synchronous lookup from an Automation run to its Automation, so runtime events
 * route to the Automation that started them. Core commits update it before
 * returning to application code; causal invalidations rebuild it as recovery.
 * A rebuild that began before a newer commit can never overwrite that commit.
 */
export const live: Layer.Layer<AutomationRoutingIndex, never, CoreModules> = Layer.effect(
  AutomationRoutingIndex,
  Effect.gen(function* () {
    const core = yield* CoreModules;
    const state = MutableRef.make(emptyState());
    const refreshLock = yield* Semaphore.make(1);

    const readRuns = Effect.fn("AutomationRoutingIndex.readRuns")(function* () {
      const items: AutomationRoutingRun[] = [];
      const seenCursors = new Set<string>();
      let after: string | null = null;
      while (true) {
        const snapshot: AutomationReadSnapshot = yield* core.automation.read({
          kind: "runs",
          include_archived: true,
          window: { after, first: 200 },
        });
        if (snapshot.value.kind !== "runs") {
          return yield* new AutomationRoutingIndexError({
            operation: "synchronize.runs",
            cause: new Error("Core returned a non-Runs Automation read"),
          });
        }
        items.push(...snapshot.value.window.items);
        const next: string | null = snapshot.value.window.next_cursor ?? null;
        if (next === null) return items;
        if (seenCursors.has(next)) {
          return yield* new AutomationRoutingIndexError({
            operation: "synchronize.runs",
            cause: new Error("Core repeated an Automation Run cursor"),
          });
        }
        seenCursors.add(next);
        after = next;
      }
    });

    const synchronize = Effect.suspend(() => {
      const requested = MutableRef.updateAndGet(state, (current) => ({
        ...current,
        requestedRefresh: current.requestedRefresh + 1,
      })).requestedRefresh;

      const refreshStable: Effect.Effect<void, CoreRuntimeError | AutomationRoutingIndexError> =
        Effect.suspend(() =>
          Effect.gen(function* () {
            const before = MutableRef.get(state);
            if (!before.accepting || before.completedRefresh >= requested) return;
            const mutationRevision = before.mutationRevision;
            const refreshRevision = before.requestedRefresh;
            const runs = yield* readRuns();
            let committed = false;
            MutableRef.update(state, (current) => {
              if (!current.accepting || current.mutationRevision !== mutationRevision) {
                return current;
              }
              committed = true;
              return {
                ...current,
                completedRefresh: refreshRevision,
                runAutomationByRunId: runIndex(runs),
              };
            });
            if (!committed && MutableRef.get(state).accepting) yield* refreshStable;
          }),
        );

      return refreshLock.withPermit(refreshStable);
    });

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        MutableRef.set(state, {
          ...MutableRef.get(state),
          accepting: false,
          runAutomationByRunId: new Map(),
        });
      }),
    );

    return AutomationRoutingIndex.of({
      commit: (input) => MutableRef.update(state, (current) => applyCommit(current, input)),
      runAutomationId: (runId) => MutableRef.get(state).runAutomationByRunId.get(runId) ?? null,
      synchronize,
    });
  }),
);
