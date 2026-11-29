import {
  assertPublicWirePayloadBudget,
  MAX_TIMELINE_TEXT_BYTES,
  truncateDetail,
} from "../orchestration-v2/WireProjection.ts";
import type { AgentEvent, AgentRuntimeNotification } from "./Interface.ts";
import {
  diffWireItem,
  LiveWireItems,
  RUNTIME_LIVE_ITEM_LIMIT,
  type WireItem,
} from "./ItemPatch.ts";

/**
 * Deliver full structural changes and patch a live item the subscriber already holds.
 * Live text appends reach this owner before full-item wire shaping.
 */
export function makeTranscriptDelivery(subscriptionId: string) {
  const live = new LiveWireItems(RUNTIME_LIVE_ITEM_LIMIT);
  const coordinates = new WeakMap<WireItem, { offset: number; bytes: number; clipped: boolean }>();
  const hydratedThrough = new Map<string, number>();
  const whole = (event: AgentEvent): AgentRuntimeNotification => ({
    type: "event",
    subscriptionId,
    event: assertPublicWirePayloadBudget(event),
  });
  const remember = (item: WireItem, sourceText: string | undefined) => {
    live.remember(item);
    if (sourceText === undefined || typeof item.text !== "string") return;
    const clipped = sourceText !== item.text;
    coordinates.set(item, {
      offset: sourceText.length,
      bytes: clipped ? MAX_TIMELINE_TEXT_BYTES : Buffer.byteLength(item.text),
      clipped,
    });
  };
  const deliver = (event: AgentEvent, sourceText?: string): AgentRuntimeNotification | null => {
    const domain = event.event;
    if (domain.type === "message.updated" && domain.payload.role === "assistant") return null;
    if (domain.type !== "turn-item.updated") return whole(event);
    const item = domain.payload as WireItem;
    const previous = live.get(item.id);
    remember(item, sourceText);
    const patch = previous === undefined ? null : diffWireItem(previous, item);
    return patch === null
      ? whole(event)
      : {
          type: "event.item-patch",
          subscriptionId,
          sequence: event.sequence,
          patch: assertPublicWirePayloadBudget(patch),
        };
  };
  const isHydrated = (itemId: string, sequence: number) =>
    (hydratedThrough.get(itemId) ?? -1) >= sequence;
  const hydrate = (event: AgentEvent, watermark: number, sourceText?: string) => {
    if (event.event.type !== "turn-item.updated") return whole(event);
    const item = event.event.payload as WireItem;
    hydratedThrough.delete(item.id);
    hydratedThrough.set(item.id, watermark);
    if (hydratedThrough.size > RUNTIME_LIVE_ITEM_LIMIT) {
      const oldest = hydratedThrough.keys().next().value;
      if (oldest !== undefined) hydratedThrough.delete(oldest);
    }
    remember(item, sourceText);
    return whole(event);
  };
  const append = (
    sequence: number,
    payload: { itemId: string; offset: number; text: string; updatedAt: string },
  ): AgentRuntimeNotification | null | "needs-base" => {
    if (isHydrated(payload.itemId, sequence)) return null;
    const item = live.get(payload.itemId);
    const previous = item === undefined ? undefined : coordinates.get(item);
    if (
      item === undefined ||
      previous === undefined ||
      typeof item.text !== "string" ||
      previous.offset !== payload.offset
    )
      return "needs-base";

    const offset = payload.offset + payload.text.length;
    if (previous.clipped) {
      previous.offset = offset;
      return null;
    }
    const bytes = Buffer.byteLength(payload.text);
    const remaining = MAX_TIMELINE_TEXT_BYTES - previous.bytes;
    const clipped = bytes > remaining;
    const text = clipped ? truncateDetail(payload.text, remaining)! : payload.text;
    const next = { ...item, text: item.text + text, updatedAt: payload.updatedAt };
    live.remember(next);
    coordinates.set(next, { offset, bytes: previous.bytes + bytes, clipped });
    return {
      type: "event.item-patch",
      subscriptionId,
      sequence,
      patch: assertPublicWirePayloadBudget({
        itemId: payload.itemId,
        set: { updatedAt: payload.updatedAt },
        append: { field: "text", offset: item.text.length, text },
      }),
    };
  };
  return { deliver, append, hydrate, isHydrated };
}
