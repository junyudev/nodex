import type { components } from "@nodex/core-protocol";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { CoreModules } from "../main/core-runtime/CoreModules";
import { createOperationId } from "../main/core-runtime/operation-identity";
import { DatabaseNotifierRuntime } from "../main/host-runtime/DatabaseNotifierRuntime";

export type InboxSnoozeNotification = components["schemas"]["InboxSnoozeNotification"];

export const claimInboxSnoozeNotification = (
  core: Context.Service.Shape<typeof CoreModules>,
  intent: InboxSnoozeNotification,
  forPush: boolean,
) =>
  core.workspace
    .apply(
      {
        operationId: createOperationId(`inbox.snooze-notify.${forPush ? "push" : "desktop"}`),
        intent: { kind: "claim_inbox_snooze_notification", id: intent.id, for_push: forPush },
      },
      undefined,
      null,
    )
    .pipe(
      Effect.map((result) => !result.receipt.duplicate),
      Effect.catch(() => Effect.succeed(false)),
    );

/** A missing sink retains durable intents; presentation policy runs after a successful claim. */
export class NotificationIntentPresentation extends Context.Service<
  NotificationIntentPresentation,
  {
    readonly available: Effect.Effect<boolean>;
    readonly publishSnooze?: (intent: InboxSnoozeNotification) => Effect.Effect<void>;
    readonly publish: (
      intent: components["schemas"]["InboxTurnNotification"],
      row: components["schemas"]["ProjectWorkspaceInboxItem"],
    ) => Effect.Effect<void>;
  }
>()("nodex/host/NotificationIntentPresentation") {}
export const headless = Layer.succeed(NotificationIntentPresentation, {
  available: Effect.succeed(false),
  publish: () => Effect.void,
});

export const make = Effect.gen(function* () {
  const core = yield* CoreModules;
  const presentation = yield* NotificationIntentPresentation;
  const lane = yield* Semaphore.make(1);
  const drain = lane.withPermits(1)(
    Effect.gen(function* () {
      if (!(yield* presentation.available)) return;
      if (presentation.publishSnooze) {
        const snoozes = yield* core.workspace.read(
          { kind: "inbox_snooze_notifications", for_push: false },
          undefined,
          null,
        );
        if (snoozes.value.kind === "inbox_snooze_notifications") {
          for (const intent of snoozes.value.intents) {
            if (yield* claimInboxSnoozeNotification(core, intent, false))
              yield* presentation.publishSnooze(intent);
          }
        }
      }
      const snapshot = yield* core.workspace.read(
        { kind: "inbox_turn_notifications" },
        undefined,
        null,
      );
      if (snapshot.value.kind !== "inbox_turn_notifications") return;
      // One reply can hand over every Page its chat works on; the person hears of that chat once.
      const told = new Set<string>();
      for (const intent of snapshot.value.intents) {
        const current = yield* core.workspace.read(
          { kind: "inbox_entry", page_id: intent.page_id },
          undefined,
          null,
        );
        if (
          current.value.kind !== "inbox_entry" ||
          current.value.item?.turn?.turn.episode !== intent.episode
        )
          continue;
        const row = current.value.item;
        const claim = yield* core.workspace
          .apply(
            {
              operationId: createOperationId("inbox.turn-notify"),
              intent: {
                kind: "claim_turn_notification",
                page_id: intent.page_id,
                episode: intent.episode,
              },
            },
            undefined,
            null,
          )
          .pipe(Effect.result);
        if (
          claim._tag === "Failure" ||
          claim.success.receipt.duplicate ||
          claim.success.outcome.inbox_write?.replay
        )
          continue;
        const chat = row.turn?.active_chat?.session_id;
        if (chat && told.has(chat)) continue;
        if (chat) told.add(chat);
        yield* presentation.publish(intent, row);
      }
    }),
  );
  return { drain };
});
export class NodexEntryNotifications extends Context.Service<
  NodexEntryNotifications,
  Effect.Success<typeof make>
>()("nodex/NodexEntryNotifications") {}
export const live = Layer.effect(
  NodexEntryNotifications,
  Effect.gen(function* () {
    const service = yield* make;
    const notifier = yield* DatabaseNotifierRuntime;
    yield* Stream.mergeAll(
      [
        notifier.inboxInvalidations.pipe(Stream.map(() => undefined)),
        Stream.fromSchedule(Schedule.spaced("30 seconds")).pipe(Stream.map(() => undefined)),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Stream.debounce("120 millis"),
      Stream.runForEach(() => service.drain.pipe(Effect.ignoreCause())),
      Effect.forkScoped,
    );
    yield* service.drain.pipe(Effect.ignoreCause(), Effect.forkScoped);
    return service;
  }),
);
