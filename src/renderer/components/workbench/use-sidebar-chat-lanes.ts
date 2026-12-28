import type { ChatSnooze } from "../../../shared/chat-snooze";
import { useCallback, useState, useSyncExternalStore, type FocusEvent } from "react";
import { presentSnoozedLane, type SnoozedLanePresentation } from "@/lib/chat-snooze";
import { useClockAt } from "@/lib/use-clock-at";
import {
  observeSidebarWorkingReturns,
  holdSidebarLanes,
  partitionSidebarChats,
  sidebarChatReaderMark,
  sidebarLaneOrder,
  type SidebarChatLane,
  type SidebarWorkingReturns,
  type SidebarLaneOrder,
  type SidebarLifecycleChat,
} from "@/lib/sidebar-chat-lifecycle";

interface LaneHold {
  /** The places the held rows came from; another scope is a new list, not news. */
  readonly scopeKey: string;
  readonly order: SidebarLaneOrder;
  /** What the reader had set on each chat they saw; a change means they acted on it. */
  readonly marks: ReadonlyMap<string, string>;
}

/** The return clock runs only while this scope is displayed and a quiet return is pending. */
function createWorkingReturnClock() {
  let scope: string | null = null;
  let working: SidebarWorkingReturns = new Map();
  return {
    read: () => working,
    observe(chats: readonly SidebarLifecycleChat[], scopeKey: string, notify: () => void) {
      let timer: number | undefined;
      const update = () => {
        const now = Date.now();
        working = observeSidebarWorkingReturns(
          chats,
          scope === scopeKey ? working : new Map(),
          now,
        );
        scope = scopeKey;
        let next = Infinity;
        for (const at of working.values()) if (at !== null) next = Math.min(next, at);
        if (Number.isFinite(next)) timer = window.setTimeout(update, next - now);
        notify();
      };
      update();
      return () => window.clearTimeout(timer);
    },
  };
}

/**
 * The open chat follows its Agent between lanes. While the reader browses the sidebar, other
 * rows keep their places until the reader leaves. A chat they pin, unpin, reorder among their pins or
 * snooze moves at once. Choosing other places to show is a new list, shown at once: the hold
 * starts again from it once its lane has been read.
 */
export function useSidebarChatLanes<Chat extends SidebarLifecycleChat>({
  chats,
  activeSessionId,
  holding,
  scopeKey,
  ready,
}: {
  chats: readonly Chat[];
  activeSessionId: string | null;
  holding: boolean;
  /** Identifies the places the chats come from. */
  scopeKey: string;
  /** Whether the chats of those places have been read. */
  ready: boolean;
}): Readonly<Record<SidebarChatLane, readonly Chat[]>> {
  const [clock] = useState(createWorkingReturnClock);
  const subscribe = useCallback(
    (notify: () => void) => clock.observe(chats, scopeKey, notify),
    [clock, chats, scopeKey],
  );
  const working = useSyncExternalStore(subscribe, clock.read);
  const fresh = partitionSidebarChats(chats, working);

  const [hold, setHold] = useState<LaneHold | null>(null);
  const currentHold = holding && ready && hold?.scopeKey === scopeKey ? hold : null;
  if (holding && ready && currentHold === null)
    setHold({
      scopeKey,
      order: sidebarLaneOrder(fresh),
      marks: new Map(chats.map((chat) => [chat.id, sidebarChatReaderMark(chat)])),
    });
  if ((!holding || !ready) && hold !== null) setHold(null);

  const released = new Set(
    chats
      .filter((chat) => {
        const mark = currentHold?.marks.get(chat.id);
        // A chat the reader just opened shows even when it arrived during the hold.
        return mark === undefined
          ? chat.id === activeSessionId
          : mark !== sidebarChatReaderMark(chat);
      })
      .map((chat) => chat.id),
  );
  // Remember the open chat's new lane in the hold too, so selecting its neighbor cannot undo the move.
  const openLane =
    activeSessionId === null
      ? undefined
      : (["active", "working"] as const).find((lane) =>
          fresh[lane].some((chat) => chat.id === activeSessionId),
        );
  const moved =
    activeSessionId !== null &&
    currentHold &&
    openLane &&
    !currentHold.order[openLane].includes(activeSessionId);
  if (moved) released.add(activeSessionId);
  const lanes = holdSidebarLanes(fresh, currentHold?.order ?? null, released);
  if (moved) setHold({ ...currentHold, order: sidebarLaneOrder(lanes) });
  return lanes;
}

function focusedByKeyboard(target: Element): boolean {
  try {
    return target.matches(":focus-visible");
  } catch {
    return false;
  }
}

/**
 * Whether the reader is in the sidebar: pointing at it, or moving through it with the keyboard.
 * A click that leaves focus on a row does not count, so the lanes settle once they look away.
 */
export function useSidebarLaneHold() {
  const [pointing, setPointing] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  return {
    holding: pointing || browsing,
    holdHandlers: {
      onPointerEnter: () => setPointing(true),
      onPointerLeave: () => setPointing(false),
      onFocus: (event: FocusEvent<HTMLElement>) => setBrowsing(focusedByKeyboard(event.target)),
      onBlur: (event: FocusEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setBrowsing(false);
      },
    },
  };
}

/**
 * The Snoozed lane as it reads now: how long until each chat returns, which ones return after
 * tomorrow, and what the fold after the last sooner chat hides. It reads again as each label
 * changes, and a snooze set between two readings counts from when it was set.
 */
export function useSnoozedLanePresentation(
  chats: readonly { readonly id: string; readonly snooze: ChatSnooze | null }[],
  shownId: string | null,
): SnoozedLanePresentation {
  const [readAt, setNow] = useState(Date.now);
  const now = Math.max(readAt, ...chats.map((chat) => chat.snooze?.setAt ?? 0));
  const presentation = presentSnoozedLane(chats, new Date(now), shownId);
  useClockAt(presentation.nextChangeAt, setNow);
  return presentation;
}
