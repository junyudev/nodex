import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import type { CalendarFeedAnswer, CalendarSubscription } from "../../shared/page-schedule";
import { CoreModules } from "../core-runtime/CoreModules";
import { createOperationId } from "../core-runtime/operation-identity";

/** Calendars elsewhere change a few times a day, and their hosts ask for restraint. */
const REFRESH_EVERY = "30 minutes";
const AT_ONCE = 4;

/**
 * Keeps the calendars a Member subscribed to current. Core holds the subscriptions and reads what
 * the addresses answer; this only asks them, from the computer of whoever subscribed.
 */
export class CalendarFeeds extends Context.Service<
  CalendarFeeds,
  {
    /** Asks one address now, such as the one that was just added. */
    readonly refresh: (subscriptionId: string) => Effect.Effect<void>;
  }
>()("nodex/main/calendar-feeds/CalendarFeeds") {}

export const layer = (
  ask: (subscription: CalendarSubscription) => Effect.Effect<CalendarFeedAnswer>,
) =>
  Layer.effect(
    CalendarFeeds,
    Effect.gen(function* () {
      const core = yield* CoreModules;
      const scope = yield* Effect.scope;
      const refresh = (keep: (subscription: CalendarSubscription) => boolean) =>
        Effect.gen(function* () {
          const { value } = yield* core.library.read({ kind: "calendar_sources" });
          if (value.kind !== "calendar_sources") return;
          yield* Effect.forEach(
            value.value.subscriptions.filter(keep),
            (subscription) =>
              ask(subscription).pipe(
                Effect.flatMap((answer) =>
                  core.library.apply({
                    operationId: createOperationId("calendar.feed"),
                    intent: {
                      kind: "record_calendar_feed",
                      subscription_id: subscription.subscription_id,
                      answer,
                    },
                  }),
                ),
                // Someone can unsubscribe while its address is still answering.
                Effect.catchCause((cause) =>
                  Effect.logWarning("A subscribed calendar was not refreshed").pipe(
                    Effect.annotateLogs({ cause }),
                  ),
                ),
              ),
            { concurrency: AT_ONCE, discard: true },
          );
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Subscribed calendars could not be read").pipe(
              Effect.annotateLogs({ cause }),
            ),
          ),
        );
      yield* refresh(() => true).pipe(
        Effect.repeat(Schedule.spaced(REFRESH_EVERY)),
        Effect.forkIn(scope),
      );
      return CalendarFeeds.of({
        refresh: (subscriptionId) =>
          refresh((subscription) => subscription.subscription_id === subscriptionId).pipe(
            Effect.forkIn(scope),
            Effect.asVoid,
          ),
      });
    }),
  );
