import * as Cause from "effect/Cause";
import type { MessageId, ProviderDriverKind, ThreadId } from "@nodex/runtime-contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AnalyticsService } from "../telemetry/AnalyticsService.ts";

type NativeStart = "warm" | "prewarmed" | "cold";
type TimedPhase = "baseline" | "prepare" | "session";
type Milestone = `${TimedPhase}${"Started" | "Ended"}`;
const milliseconds = (start: bigint, end: bigint) => Number(end - start) / 1_000_000;
const rounded = (start: bigint, end: bigint) => Math.round(milliseconds(start, end));

export interface DeliveryAttempt {
  readonly mark: (name: Milestone) => Effect.Effect<void>;
  readonly markEntered: Effect.Effect<void>;
  readonly markAccepted: (
    driver: ProviderDriverKind,
    nativeStart?: NativeStart,
  ) => Effect.Effect<void>;
  readonly finish: Effect.Effect<void>;
}

interface Admission {
  readonly at: bigint;
  queued: boolean;
}

export class MessageDeliveryTiming extends Context.Reference<
  | {
      readonly admit: (
        threadId: ThreadId,
        messageId: MessageId,
        queued: boolean,
      ) => Effect.Effect<void>;
      readonly markQueued: (threadId: ThreadId, messageId: MessageId) => void;
      readonly attempt: (
        threadId: ThreadId,
        messageId: MessageId,
        claimedAt: bigint,
      ) => DeliveryAttempt | undefined;
    }
  | undefined
>("nodex/runtime/MessageDeliveryTiming", { defaultValue: () => undefined }) {}

export const layer = Layer.effect(
  MessageDeliveryTiming,
  Effect.gen(function* () {
    const analytics = yield* AnalyticsService;
    const admissions = new Map<string, Admission>();
    const key = (threadId: ThreadId, messageId: MessageId) => JSON.stringify([threadId, messageId]);
    return {
      admit: Effect.fnUntraced(function* (
        threadId: ThreadId,
        messageId: MessageId,
        queued: boolean,
      ) {
        const id = key(threadId, messageId);
        if (admissions.has(id)) return;
        const at = yield* Clock.monotonicTimeNanos;
        if (admissions.size >= 4096) {
          const oldest = admissions.keys().next().value;
          if (oldest !== undefined) admissions.delete(oldest);
        }
        admissions.set(id, { at, queued });
      }),
      markQueued: (threadId, messageId) => {
        const admission = admissions.get(key(threadId, messageId));
        if (admission !== undefined) admission.queued = true;
      },
      attempt: (threadId, messageId, claimedAt) => {
        const id = key(threadId, messageId);
        const admission = admissions.get(id);
        if (admission === undefined) return undefined;
        const milestones: Partial<Record<Milestone, bigint>> = {};
        let entered: bigint | undefined;
        let acceptance:
          | {
              readonly at: bigint;
              readonly driver: ProviderDriverKind;
              readonly nativeStart: NativeStart | undefined;
            }
          | undefined;
        const mark = (name: Milestone) =>
          Clock.monotonicTimeNanos.pipe(
            Effect.tap((at) => Effect.sync(() => (milestones[name] = at))),
            Effect.asVoid,
          );
        const duration = (phase: TimedPhase) => {
          const start = milestones[`${phase}Started`];
          const end = milestones[`${phase}Ended`];
          return start === undefined || end === undefined ? undefined : rounded(start, end);
        };
        return {
          mark,
          markEntered: Clock.monotonicTimeNanos.pipe(
            Effect.tap((at) => Effect.sync(() => (entered ??= at))),
            Effect.asVoid,
          ),
          markAccepted: (driver, nativeStart) =>
            Clock.monotonicTimeNanos.pipe(
              Effect.tap((at) => Effect.sync(() => (acceptance ??= { at, driver, nativeStart }))),
              Effect.asVoid,
            ),
          finish: Effect.gen(function* () {
            if (
              entered === undefined ||
              acceptance === undefined ||
              admissions.get(id) !== admission
            )
              return;
            const { at: accepted, driver, nativeStart } = acceptance;
            admissions.delete(id);
            const total = milliseconds(admission.at, accepted);
            const properties = {
              driver,
              queued: admission.queued,
              admissionToClaimMs: rounded(admission.at, claimedAt),
              claimToProviderMs: rounded(claimedAt, entered),
              providerAcceptanceMs: rounded(entered, accepted),
              admissionToAcceptedMs: Math.round(total),
              baselineMs: duration("baseline"),
              prepareMs: duration("prepare"),
              sessionMs: duration("session"),
              nativeStart,
            };
            const offsets = Object.fromEntries(
              Object.entries(milestones).map(([name, at]) => [name, rounded(admission.at, at)]),
            );
            yield* (total > 3000 ? Effect.logInfo : Effect.logDebug)(
              "Agent message delivery timeline",
            ).pipe(Effect.annotateLogs({ threadId, messageId, ...properties, ...offsets }));
            yield* analytics
              .record("provider.message.accepted", properties)
              .pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.failCause(cause)
                    : Effect.logWarning("Could not report Agent message delivery timing"),
                ),
              );
          }),
        };
      },
    } satisfies NonNullable<Context.Service.Shape<typeof MessageDeliveryTiming>>;
  }),
);

export const timedDeliveryPhase = <A, E, R>(
  timeline: DeliveryAttempt | undefined,
  phase: TimedPhase,
  effect: Effect.Effect<A, E, R>,
) =>
  timeline === undefined
    ? effect
    : timeline
        .mark(`${phase}Started`)
        .pipe(Effect.andThen(effect), Effect.ensuring(timeline.mark(`${phase}Ended`)));
