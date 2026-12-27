import type { components } from "@nodex/core-protocol";
import { z } from "zod";

/** One Member's pending snooze of a chat. */
export interface ChatSnooze {
  /** When the chat comes back, or null while it stays away until its Member wakes it. */
  readonly until: string | null;
  /** Unix milliseconds when the Member set it. */
  readonly setAt: number | null;
}

/** What a snooze is set to; no snooze at all is null. */
export type ChatSnoozeRequest = Pick<ChatSnooze, "until">;

export const chatSnoozeFromCore = (
  snooze: components["schemas"]["SessionSnooze"] | null | undefined,
): ChatSnooze | null => (snooze ? { until: snooze.until, setAt: snooze.set_at } : null);

/** When a snooze ends by itself, in Unix milliseconds; one without a return time never does. */
export const snoozeEndsAt = ({ until }: ChatSnoozeRequest): number =>
  until === null ? Number.POSITIVE_INFINITY : Date.parse(until);

/** Soonest return first; chats that wait for their Member come last. */
export function compareSnoozeEnds(
  left: ChatSnoozeRequest | null,
  right: ChatSnoozeRequest | null,
): number {
  const [a, b] = [left, right].map((snooze) => (snooze ? snoozeEndsAt(snooze) : 0)) as [
    number,
    number,
  ];
  return a === b ? 0 : a - b;
}

/** How Agent tools write a snooze that lasts until its Member wakes the chat. */
export const UNTIL_WOKEN = "woken";

/** When an Agent tool is asked to bring something back: an instant, or `woken`. */
export const AgentSnoozedUntilSchema = z.union([
  z.iso.datetime({ offset: true }).max(64),
  z.literal(UNTIL_WOKEN),
]);

export const snoozedUntilForAgent = (snooze: ChatSnoozeRequest | null): string | null =>
  snooze && (snooze.until ?? UNTIL_WOKEN);

/** Reads an `AgentSnoozedUntilSchema` value: null while it stays away until someone wakes it. */
export const snoozeEndFromAgent = (until: string): ChatSnooze["until"] =>
  until === UNTIL_WOKEN ? null : until;

/** Reads `snoozedUntil` as Agent tools write it: an instant, `woken`, or null for no snooze. */
export const snoozeFromAgent = (snoozedUntil: string | null): ChatSnoozeRequest | null =>
  snoozedUntil === null ? null : { until: snoozeEndFromAgent(snoozedUntil) };
