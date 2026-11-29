import { OrchestrationV2StoredEvent } from "@nodex/runtime-contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { ProjectionStoreV2Shape } from "../orchestration-v2/ProjectionStore.ts";
import { isTurnItemText } from "../orchestration-v2/turnItemStorage.ts";
import {
  assertPublicWirePayloadBudget,
  projectStoredEventForWire,
} from "../orchestration-v2/WireProjection.ts";
import type {
  AgentEvent,
  AgentRuntimeNotification,
  AgentSubagentOverviewItem,
} from "./Interface.ts";
import { makeTranscriptDelivery } from "./TranscriptDelivery.ts";

const encodeEvent = Schema.encodeEffect(Schema.toCodecJson(OrchestrationV2StoredEvent));
const encodeForWire = (stored: OrchestrationV2StoredEvent) =>
  Effect.try(() => projectStoredEventForWire(stored)).pipe(Effect.flatMap(encodeEvent));

const sourceText = (event: OrchestrationV2StoredEvent["event"]) =>
  event.type === "turn-item.updated" && isTurnItemText(event.payload)
    ? event.payload.text
    : undefined;

/** Delivery owns only the bases this subscription has sent. A cold base uses a durable read. */
export function makeObservedEventDelivery(
  subscriptionId: string,
  delivery: "transcript" | "events" | "invalidation",
  readBase?: ProjectionStoreV2Shape["getTurnItemAtSequence"],
  onEncoded?: (value: unknown) => void,
): (
  stored: OrchestrationV2StoredEvent,
  overviewSubagent?: AgentSubagentOverviewItem,
) => Effect.Effect<AgentRuntimeNotification | null, unknown> {
  const transcript = delivery === "transcript" ? makeTranscriptDelivery(subscriptionId) : undefined;
  const encode =
    onEncoded === undefined
      ? encodeForWire
      : (stored: OrchestrationV2StoredEvent) =>
          encodeForWire(stored).pipe(Effect.tap((value) => Effect.sync(() => onEncoded(value))));
  return (stored, overviewSubagent) =>
    Effect.gen(function* () {
      const event = stored.event;
      if (delivery === "invalidation")
        return { type: "event.invalidation", subscriptionId, sequence: stored.sequence };

      if (transcript !== undefined) {
        if (event.type === "message.updated" && event.payload.role === "assistant") return null;
        if (
          event.type === "turn-item.updated" &&
          transcript.isHydrated(event.payload.id, stored.sequence)
        )
          return null;
        if (event.type === "turn-item.text-appended") {
          const notification = transcript.append(stored.sequence, {
            ...event.payload,
            updatedAt: DateTime.formatIso(event.payload.updatedAt),
          });
          if (notification !== "needs-base") {
            if (notification?.type === "event.item-patch") onEncoded?.(notification.patch);
            return notification;
          }
          const base =
            readBase === undefined ? null : yield* readBase(event.threadId, event.payload.itemId);
          if (base === null || base.sequence < stored.sequence)
            return yield* Effect.fail(new Error("The transcript changed. Reload its snapshot."));
          // Publish the repair at the pending cursor to keep unrelated events in order.
          // The item already includes its newer commits, which this subscriber skips.
          const replacement = {
            ...stored,
            event: { ...event, type: "turn-item.updated" as const, payload: base.item },
          };
          const encoded = yield* encode(replacement);
          return transcript.hydrate(
            encoded as AgentEvent,
            base.sequence,
            sourceText(replacement.event),
          );
        }
      }

      const encoded = yield* encode(stored);
      const delivered =
        overviewSubagent === undefined
          ? (encoded as AgentEvent)
          : { ...(encoded as AgentEvent), overviewSubagent };
      return transcript === undefined
        ? { type: "event", subscriptionId, event: assertPublicWirePayloadBudget(delivered) }
        : transcript.deliver(delivered, sourceText(event));
    });
}
