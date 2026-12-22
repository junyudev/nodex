import { useEffect, useRef, useState } from "react";
import { useIntl } from "@/lib/i18n";
import type { InboxItem } from "../../../shared/inbox";
import { placeInStream } from "./inbox-intents";
import { describeInboxDecision, type InboxDecision, type InboxOutcome } from "./inbox-presentation";

/** How long a decided message shows where it went before it folds away. */
export const INBOX_DEPARTURE_MS = 1_800;
/** The least it lingers after the pointer that held it leaves. */
export const INBOX_DEPARTURE_RELEASE_MS = 600;

interface Departure {
  readonly item: InboxItem;
  readonly decision: InboxDecision;
  /** When it may fold away, unless the pointer is resting on it then. */
  readonly until: number;
}

export interface InboxDepartures {
  /** Shows each decided message's outcome in its place, then lets it fold away. */
  readonly depart: (items: readonly InboxItem[], decision: InboxDecision) => void;
  /** Says what Core made of a decision, such as the chat it started, on messages still leaving. */
  readonly update: (pageIds: readonly string[], decision: InboxDecision) => void;
  /** Takes the outcome back: Core refused the decision, so the messages still wait. */
  readonly recall: (pageIds: readonly string[]) => void;
  /**
   * Hears the pointer resting on a message and leaving it. A decided message stays while it
   * rests there, including the pointer that just decided it, so its chat can still be opened.
   */
  readonly hold: (pageId: string, held: boolean) => void;
  readonly outcomeOf: (pageId: string) => InboxOutcome | null;
  /** The stream's newest-first items, with decided messages kept in their places. */
  readonly items: readonly InboxItem[];
}

/**
 * Keeps a message this window just decided in its place for a moment, showing where it went,
 * although the Inbox no longer lists it. Then it leaves like any handled message.
 */
export function useInboxDepartures(items: readonly InboxItem[]): InboxDepartures {
  const intl = useIntl();
  const [departures, setDepartures] = useState<ReadonlyMap<string, Departure>>(() => new Map());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const held = useRef(new Set<string>());

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  const stay = (pageId: string) => {
    clearTimeout(timers.current.get(pageId));
    timers.current.delete(pageId);
  };

  const leaveAfter = (pageId: string, delayMs: number) => {
    stay(pageId);
    timers.current.set(
      pageId,
      setTimeout(() => {
        timers.current.delete(pageId);
        setDepartures((current) => {
          const next = new Map(current);
          next.delete(pageId);
          return next;
        });
      }, delayMs),
    );
  };

  const depart = (decided: readonly InboxItem[], decision: InboxDecision) => {
    if (decided.length === 0) return;
    const until = Date.now() + INBOX_DEPARTURE_MS;
    setDepartures((current) => {
      const next = new Map(current);
      for (const item of decided) {
        next.set(item.pageId, { item, decision, until });
      }
      return next;
    });
    for (const item of decided) {
      if (!held.current.has(item.pageId)) leaveAfter(item.pageId, INBOX_DEPARTURE_MS);
    }
  };

  const update = (pageIds: readonly string[], decision: InboxDecision) =>
    setDepartures((current) => {
      const next = new Map(current);
      for (const pageId of pageIds) {
        const departure = current.get(pageId);
        if (departure) next.set(pageId, { ...departure, decision });
      }
      return next;
    });

  const recall = (pageIds: readonly string[]) => {
    for (const pageId of pageIds) stay(pageId);
    setDepartures((current) => {
      const next = new Map(current);
      for (const pageId of pageIds) next.delete(pageId);
      return next;
    });
  };

  const hold = (pageId: string, resting: boolean) => {
    if (resting) held.current.add(pageId);
    else held.current.delete(pageId);
    const departure = departures.get(pageId);
    if (!departure) return;
    if (resting) stay(pageId);
    else leaveAfter(pageId, Math.max(INBOX_DEPARTURE_RELEASE_MS, departure.until - Date.now()));
  };

  return {
    depart,
    update,
    recall,
    hold,
    outcomeOf: (pageId) => {
      const departure = departures.get(pageId);
      if (!departure) return null;
      const decidedAt = new Date(departure.until - INBOX_DEPARTURE_MS);
      return describeInboxDecision(departure.item, departure.decision, decidedAt, intl);
    },
    items: placeInStream(
      items,
      [...departures.values()].map((departure) => departure.item),
    ),
  };
}
