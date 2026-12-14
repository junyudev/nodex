import { useSyncExternalStore } from "react";
import type { PageTurn } from "../../shared/page-turn";
import type { PageAssignee } from "../../shared/work-graph";
import { startWork } from "./work-graph-runtime";

interface PendingStart {
  /** The Turn the reader started from; Core's next Turn for the Page replaces this one. */
  readonly episode: string;
  readonly assignee: PageAssignee | null;
}

/** Starts Core has answered are kept until their Pages read past them; the oldest go first. */
const RETAINED_STARTS = 32;

const starts = new Map<string, PendingStart>();
const listeners = new Set<() => void>();
let snapshot: ReadonlyMap<string, PendingStart> = new Map();

function publish() {
  for (const key of [...starts.keys()].slice(0, Math.max(0, starts.size - RETAINED_STARTS)))
    starts.delete(key);
  snapshot = new Map(starts);
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * Starts a ready Page's work. The Page reads as starting the moment the reader asks, while Core
 * prepares the chat and its brief, and returns to ready if Core declines.
 */
export function startPageWork(turn: PageTurn, assignee: PageAssignee | null): Promise<void> {
  const pageId = turn.page_id;
  if (starts.get(pageId)?.episode === turn.episode) return Promise.resolve();
  starts.delete(pageId);
  starts.set(pageId, { episode: turn.episode, assignee });
  publish();
  return startWork({ pageId, again: false }).then(
    () => undefined,
    (error: unknown) => {
      if (starts.get(pageId)?.episode === turn.episode) {
        starts.delete(pageId);
        publish();
      }
      throw error;
    },
  );
}

/** A Page's Turn as the reader sees it, starting from the moment they pressed Start. */
export function usePresentedPageTurn(
  turn: PageTurn | null | undefined,
): PageTurn | null | undefined {
  const pending = useSyncExternalStore(subscribe, () => snapshot);
  if (!turn || turn.reason !== "ready_to_start") return turn;
  const start = pending.get(turn.page_id);
  // Core offers Start only to a Page assigned to an Agent, which is whose move it becomes.
  if (start?.episode !== turn.episode || start.assignee?.kind !== "agent") return turn;
  return { ...turn, reason: "starting", actor: { kind: "agent", assignee: start.assignee } };
}
