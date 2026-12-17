import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import {
  AutomationApplication,
  type AutomationClaim,
} from "../../host/automation-application/AutomationApplication";
import { AutomationExecution } from "../../host/automation-application/AutomationExecution";
import {
  InboxApplication,
  type InboxApplicationError,
} from "../../host/inbox-application/InboxApplication";
import type { AutomationApplicationError } from "../../host/automation-application/AutomationApplication";
import {
  AutomationExecutionError,
  fail,
} from "../../host/automation-application/AutomationExecutionError";
import type { AutomationFailure } from "../../shared/automation-failure";
import {
  CodexApplicationEventHub,
  isAutomationChange,
} from "../codex-application/CodexApplicationEventHub";
import { CoreAuthority } from "../core-runtime/CoreAuthority";
import { isTransientCoreFailure } from "../core-runtime/CoreRuntimeError";
import { getLogger } from "../logging/logger";

import {
  CLOCK_AUTOMATION_INTERVAL_MS,
  CLOCK_AUTOMATION_LEASE_DURATION_MS,
  CLOCK_AUTOMATION_MAX_PER_TICK,
  AutomationRetryError,
  emptyHeartbeatState,
  heartbeatRunContext,
  updateHeartbeatEnabled,
  updateHeartbeatThreadState,
  type AutomationHeartbeatThreadStateInput,
  type ClockAutomationHeartbeatState,
} from "./ClockAutomationPolicy";

export interface ClockAutomationRuntimeOptions {
  readonly intervalMs?: number;
  readonly maxPerTick?: number;
}

export class ClockAutomationRuntime extends Context.Service<
  ClockAutomationRuntime,
  {
    readonly activate: Effect.Effect<void>;
    readonly setHeartbeatAutomationsEnabled: (enabled: boolean) => Effect.Effect<void>;
    readonly setHeartbeatThreadRendererState: (
      input: AutomationHeartbeatThreadStateInput,
    ) => Effect.Effect<void>;
  }
>()("nodex/main/host-runtime/ClockAutomationRuntime") {}

const positiveInteger = (value: number, fallback: number): number =>
  Number.isSafeInteger(value) && value > 0 ? value : fallback;

export const live = (
  options: ClockAutomationRuntimeOptions = {},
): Layer.Layer<
  ClockAutomationRuntime,
  never,
  | AutomationApplication
  | AutomationExecution
  | InboxApplication
  | CodexApplicationEventHub
  | CoreAuthority
> =>
  Layer.effect(
    ClockAutomationRuntime,
    Effect.gen(function* () {
      const automation = yield* AutomationApplication;
      const execution = yield* AutomationExecution;
      const inbox = yield* InboxApplication;
      const authority = yield* CoreAuthority;
      const events = yield* CodexApplicationEventHub;
      const activation = yield* Deferred.make<void>();
      const heartbeatState = yield* Ref.make<ClockAutomationHeartbeatState>(emptyHeartbeatState());
      const lock = yield* Semaphore.make(1);
      const logger = getLogger({ component: "clock-automation-runtime" });
      const intervalMs = positiveInteger(
        options.intervalMs ?? CLOCK_AUTOMATION_INTERVAL_MS,
        CLOCK_AUTOMATION_INTERVAL_MS,
      );
      const maxPerTick = positiveInteger(
        options.maxPerTick ?? CLOCK_AUTOMATION_MAX_PER_TICK,
        CLOCK_AUTOMATION_MAX_PER_TICK,
      );
      const authorityReady = SubscriptionRef.get(authority.state).pipe(
        Effect.map((state) => state.kind === "ready"),
      );
      const whenActivated = (effect: Effect.Effect<void>): Effect.Effect<void> =>
        Deferred.isDone(activation).pipe(Effect.flatMap((ready) => (ready ? effect : Effect.void)));
      const operationCause = (error: { readonly cause: unknown }): unknown => error.cause;

      const initialize = yield* Effect.cached(
        automation.runs.settleInterrupted.pipe(
          Effect.tap((settled) =>
            Effect.sync(() => {
              if (settled > 0) {
                events.publish({
                  kind: "codex",
                  value: {
                    type: "automationRunsUpdated",
                    event: {
                      automationId: null,
                      runId: null,
                      reason: "settle",
                    },
                  },
                });
              }
            }),
          ),
          Effect.catch((error) =>
            Effect.sync(() => {
              logger.warn("Failed to settle interrupted clock Automation runs", {
                error: operationCause(error),
              });
            }),
          ),
        ),
      );

      const failClaim = (
        claim: AutomationClaim,
        retryDelayMs: number | null,
        failure: AutomationFailure,
      ): Effect.Effect<void> =>
        automation.automations.failLease(claim.leaseId, retryDelayMs, failure).pipe(
          Effect.map((opened) => {
            if (!opened) return;
            events.publish({
              kind: "automationProblemOpened",
              value: { automationId: opened.automation_id, name: claim.definition.name, failure },
            });
          }),
          Effect.catch((error) =>
            Effect.sync(() => {
              logger.warn("Clock Automation lease settlement failed", {
                leaseId: claim.leaseId,
                error: operationCause(error),
              });
            }),
          ),
        );

      const runClaim = (
        claim: AutomationClaim,
        tickNow: number,
        state: ClockAutomationHeartbeatState,
      ): Effect.Effect<void> =>
        Effect.gen(function* () {
          if (!(yield* authorityReady)) {
            return yield* failClaim(claim, intervalMs, fail("interrupted").failure);
          }
          const claimedRun: Effect.Effect<
            void,
            InboxApplicationError | AutomationApplicationError | AutomationExecutionError
          > =
            claim.purpose === "hold"
              ? inbox.holdAutomationDecision(claim)
              : execution
                  .executeClaimed(claim.definition, {
                    now: tickNow,
                    reason: "scheduled",
                    leaseId: claim.leaseId,
                    dispatchId: claim.dispatchId,
                    admission: claim.admission,
                    trigger: claim.trigger,
                    scriptRecords: claim.scriptRecords,
                    automationRevision: claim.automationRevision,
                    deadlineMs: claim.expiresAt,
                    ...(claim.definition.kind === "heartbeat"
                      ? {
                          heartbeat: heartbeatRunContext({
                            automation: claim.definition,
                            state,
                            now: tickNow,
                          }),
                        }
                      : {}),
                  })
                  .pipe(Effect.andThen(automation.automations.completeLease(claim.leaseId)));
          const result = yield* Effect.exit(claimedRun);
          if (Exit.isSuccess(result)) return;
          const failure = Option.getOrNull(Cause.findErrorOption(result.cause));
          const cause = failure?.cause;
          const retry = cause instanceof AutomationRetryError ? cause : null;
          const reason =
            failure instanceof AutomationExecutionError
              ? failure.failure
              : fail("unknown", {}, failure ?? Cause.squash(result.cause), "admission").failure;
          // Placing a message in the Inbox is idempotent, so a hold tries again only while Core
          // says the same request can succeed. Any other failure settles this occurrence and
          // opens the Automation's Problem; the clock moves on to the next one.
          const holdRetry =
            claim.purpose === "hold" && isTransientCoreFailure(cause) ? intervalMs : null;
          yield* failClaim(claim, retry?.retryDelayMs ?? holdRetry, reason);
          yield* Effect.sync(() => {
            // A heartbeat waiting for its chat, or for heartbeats to be enabled, has not failed.
            if (retry) {
              logger.debug("Clock heartbeat deferred", {
                automationId: claim.definition.id,
                reason: retry.reasonCode,
                retryDelayMs: retry.retryDelayMs,
              });
              return;
            }
            logger.warn("Clock Automation run failed", {
              automationId: claim.definition.id,
              purpose: claim.purpose,
              reason: reason.detail ?? reason.code,
            });
          });
        }).pipe(
          Effect.onInterrupt(() => failClaim(claim, intervalMs, fail("interrupted").failure)),
        );

      const tick: Effect.Effect<void> = lock
        .withPermitsIfAvailable(1)(
          Effect.gen(function* () {
            if (!(yield* authorityReady)) return;
            const tickNow = yield* Clock.currentTimeMillis;
            yield* initialize;
            if (!(yield* authorityReady)) return;
            const due = yield* automation.automations.planDue;
            if (!due.dueNow || due.workToken === null) return;
            const claims = yield* automation.automations.claimDue(
              due.workToken,
              maxPerTick,
              CLOCK_AUTOMATION_LEASE_DURATION_MS,
            );
            if (!(yield* authorityReady)) {
              yield* Effect.forEach(
                claims,
                (claim) => failClaim(claim, intervalMs, fail("interrupted").failure),
                { concurrency: "unbounded", discard: true },
              );
              return;
            }
            const state = yield* Ref.get(heartbeatState);
            yield* Effect.forEach(claims, (claim) => runClaim(claim, tickNow, state), {
              concurrency: "unbounded",
              discard: true,
            });
          }).pipe(
            Effect.catch((error) =>
              Effect.sync(() => {
                logger.debug("Clock Automation scheduler tick failed", {
                  error: operationCause(error),
                });
              }),
            ),
          ),
        )
        .pipe(Effect.asVoid);

      yield* Deferred.await(activation).pipe(
        Effect.andThen(Effect.forever(tick.pipe(Effect.andThen(Effect.sleep(intervalMs))))),
        Effect.forkScoped,
      );
      yield* events.events.pipe(
        Stream.filter(isAutomationChange),
        Stream.runForEach(() => whenActivated(tick)),
        Effect.forkScoped,
      );
      const initialAuthority = yield* SubscriptionRef.get(authority.state);
      let authorityWasReady = initialAuthority.kind === "ready";
      yield* SubscriptionRef.changes(authority.state).pipe(
        Stream.runForEach((state) => {
          const recovered = !authorityWasReady && state.kind === "ready";
          authorityWasReady = state.kind === "ready";
          return recovered ? whenActivated(tick) : Effect.void;
        }),
        Effect.forkScoped,
      );

      return ClockAutomationRuntime.of({
        activate: Deferred.succeed(activation, undefined).pipe(Effect.asVoid),
        setHeartbeatAutomationsEnabled: (enabled) =>
          Ref.update(heartbeatState, (state) => updateHeartbeatEnabled(state, enabled)).pipe(
            Effect.andThen(enabled ? whenActivated(tick) : Effect.void),
          ),
        setHeartbeatThreadRendererState: (input) =>
          Clock.currentTimeMillis.pipe(
            Effect.flatMap((now) =>
              Ref.update(heartbeatState, (state) => updateHeartbeatThreadState(state, input, now)),
            ),
          ),
      });
    }),
  );
