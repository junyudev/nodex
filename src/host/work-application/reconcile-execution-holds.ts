import type { components } from "@nodex/core-protocol";
import * as Effect from "effect/Effect";

export type ExecutionHoldInvalidation = components["schemas"]["ExecutionHoldInvalidation"];
type Binding = Pick<
  components["schemas"]["ProjectWorkspaceAgentRuntimeSessionBinding"],
  "session_id" | "runtime_thread_id"
>;

interface ReconciliationPorts {
  readonly generation: string;
  readonly listBindings: (after: string | null) => Effect.Effect<
    {
      readonly bindings: readonly Binding[];
      readonly next: string | null;
    },
    unknown
  >;
  readonly readBinding: (sessionId: string) => Effect.Effect<Binding | null, unknown>;
  readonly holdRevision: (sessionId: string) => Effect.Effect<string | null | undefined, unknown>;
  readonly readFence: (
    threadId: string,
  ) => Effect.Effect<{ readonly fenced: boolean } | null, unknown>;
  readonly applyFence: (
    threadId: string,
    revision: string | null,
  ) => Effect.Effect<boolean, unknown>;
}

/** Called by one serialized observer. Cached success is scoped to the Runtime lease and binding. */
export const makeExecutionHoldReconciler = () => {
  // A missing Runtime fence is already released. Only a settled live fence needs a receipt.
  const applied = new Map<string, string>();
  let generation: string | undefined;

  return Effect.fnUntraced(function* (
    target: ExecutionHoldInvalidation,
    ports: ReconciliationPorts,
  ) {
    if (generation !== ports.generation) {
      generation = ports.generation;
      applied.clear();
    }
    const requested: string[] = [];
    const check = Effect.fnUntraced(function* ({
      session_id: sessionId,
      runtime_thread_id: threadId,
    }: Binding) {
      const revision = yield* ports.holdRevision(sessionId);
      if (revision === undefined) {
        applied.delete(sessionId);
        return;
      }
      const held = revision !== null;
      const settled = applied.get(sessionId) === threadId;
      const fence = yield* ports.readFence(threadId);
      if (!fence) {
        applied.delete(sessionId);
        return;
      }
      if (!held && !fence.fenced) {
        applied.delete(sessionId);
        return;
      }
      if (held && settled && fence.fenced) return;
      // A lost command response leaves the result unknown. A requested pause still needs
      // to finish retiring the execution cohort even when its fence already exists.
      applied.delete(sessionId);
      if (yield* ports.applyFence(threadId, revision)) {
        if (held) applied.set(sessionId, threadId);
      } else {
        requested.push(sessionId);
      }
    });
    const visit = (sessionId: string, call: Effect.Effect<void, unknown>) =>
      call.pipe(
        Effect.timeout("30 seconds"),
        Effect.catch((cause) =>
          Effect.logWarning("Execution hold target awaits reconciliation", {
            sessionId,
            cause,
          }).pipe(Effect.tap(() => Effect.sync(() => requested.push(sessionId)))),
        ),
      );

    if (target.kind === "sessions") {
      for (const sessionId of target.session_ids) {
        yield* visit(
          sessionId,
          Effect.gen(function* () {
            const binding = yield* ports.readBinding(sessionId);
            if (binding) yield* check(binding);
            else applied.delete(sessionId);
          }),
        );
      }
      return requested;
    }

    const stale = new Set(applied.keys());
    let after: string | null = null;
    do {
      const page: Effect.Success<ReturnType<ReconciliationPorts["listBindings"]>> = yield* ports
        .listBindings(after)
        .pipe(Effect.timeout("30 seconds"));
      for (const binding of page.bindings) {
        stale.delete(binding.session_id);
        yield* visit(binding.session_id, check(binding));
      }
      after = page.next;
    } while (after);
    for (const sessionId of stale) applied.delete(sessionId);
    return requested;
  });
};
