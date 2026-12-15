import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import {
  CodexApplicationEventHub,
  isAutomationChange,
} from "../../main/codex-application/CodexApplicationEventHub";
import { CoreAuthority } from "../../main/core-runtime/CoreAuthority";
import { ScriptProbe, type ScriptProbeResult } from "../scripts/ScriptProbe";
import {
  AutomationApplication,
  type AutomationScriptCheck,
  type AutomationScriptWork,
} from "./AutomationApplication";

/** Core's work list is read again at least this often, so an edit is never missed for long. */
const SAFETY_POLL_MS = 60_000;
/** Scripts run in parallel up to this bound; the rest wait their turn. */
const MAX_CONCURRENT_CHECKS = 4;

export class ScriptTriggerRuntime extends Context.Service<
  ScriptTriggerRuntime,
  { readonly activate: Effect.Effect<void> }
>()("nodex/host/automation-application/ScriptTriggerRuntime") {}

export const scriptCheck = (result: ScriptProbeResult): AutomationScriptCheck => {
  switch (result.kind) {
    case "nothing":
      return { kind: "nothing" };
    case "failed":
      return { kind: "failed", error: result.error };
    case "records":
      return {
        kind: "records",
        records: result.records.map((record) => ({
          id: record.id,
          title: record.title ?? null,
          url: record.url ?? null,
          body: record.body ?? null,
        })),
      };
  }
};

/**
 * Runs each active script trigger on its interval and reports what it found to Core, which
 * turns new records into decisions. A check of a paused, deleted or edited trigger is stopped
 * along with the script it started.
 */
export const live: Layer.Layer<
  ScriptTriggerRuntime,
  never,
  AutomationApplication | ScriptProbe | CodexApplicationEventHub | CoreAuthority
> = Layer.effect(
  ScriptTriggerRuntime,
  Effect.gen(function* () {
    const automation = yield* AutomationApplication;
    const probe = yield* ScriptProbe;
    const events = yield* CodexApplicationEventHub;
    const authority = yield* CoreAuthority;
    const activation = yield* Deferred.make<void>();
    const checks = yield* FiberMap.make<string>();
    const permits = yield* Semaphore.make(MAX_CONCURRENT_CHECKS);
    // The trigger revision each running check belongs to.
    const running = new Map<string, number>();
    const wakes = yield* Queue.sliding<void>(1);
    const wake = Queue.offer(wakes, undefined).pipe(Effect.asVoid);

    const publishProblem = Effect.fn("ScriptTriggerRuntime.publishProblem")(function* (
      automationId: string,
    ) {
      const definition = yield* automation.automations.get(automationId);
      const attention = yield* automation.automations.attention;
      const failure = attention.items.find((item) => item.automationId === automationId)?.problem
        ?.failure;
      if (!definition || !failure) return;
      events.publish({
        kind: "automationProblemOpened",
        value: { automationId, name: definition.name, failure },
      });
    });

    const check = (work: AutomationScriptWork) =>
      permits
        .withPermits(1)(
          Effect.gen(function* () {
            const result = yield* probe.run({
              command: work.command,
              cwd: work.workingDirectory,
            });
            const opened = yield* automation.automations.recordScriptCheck(
              work,
              scriptCheck(result),
            );
            if (opened) yield* publishProblem(work.automationId);
          }),
        )
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Script trigger check could not be recorded", cause).pipe(
              Effect.annotateLogs({ automationId: work.automationId }),
              // A failed write leaves this trigger due. Avoid rerunning the command in a loop.
              Effect.andThen(Effect.sleep(SAFETY_POLL_MS)),
            ),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              if (running.get(work.automationId) === work.triggerRevision)
                running.delete(work.automationId);
            }).pipe(Effect.andThen(wake)),
          ),
        );

    /** Starts what is due and returns how long to sleep before the next check. */
    const step = Effect.gen(function* () {
      const state = yield* SubscriptionRef.get(authority.state);
      if (state.kind !== "ready") return SAFETY_POLL_MS;
      const work = yield* automation.automations.scriptTriggers;
      const current = new Map(work.map((item) => [item.automationId, item.triggerRevision]));
      for (const [automationId, revision] of running) {
        if (current.get(automationId) === revision) continue;
        running.delete(automationId);
        yield* FiberMap.remove(checks, automationId);
      }
      const now = yield* Clock.currentTimeMillis;
      let delay = SAFETY_POLL_MS;
      for (const item of work) {
        if (running.has(item.automationId)) continue;
        if (item.nextCheckAt > now) {
          delay = Math.min(delay, item.nextCheckAt - now);
          continue;
        }
        running.set(item.automationId, item.triggerRevision);
        yield* FiberMap.run(checks, item.automationId, check(item));
      }
      return delay;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Script triggers could not be read", cause).pipe(
          Effect.as(SAFETY_POLL_MS),
        ),
      ),
    );

    yield* Stream.merge(
      events.events.pipe(Stream.filter(isAutomationChange)),
      SubscriptionRef.changes(authority.state),
    ).pipe(
      Stream.runForEach(() => wake),
      Effect.forkScoped,
    );
    yield* Deferred.await(activation).pipe(
      Effect.andThen(
        Effect.forever(
          step.pipe(
            Effect.flatMap((delay) =>
              Effect.timeoutOrElse(Queue.take(wakes), {
                duration: Math.max(0, delay),
                orElse: () => Effect.void,
              }),
            ),
          ),
        ),
      ),
      Effect.forkScoped,
    );
    return ScriptTriggerRuntime.of({
      activate: Deferred.succeed(activation, undefined).pipe(Effect.asVoid),
    });
  }),
);
