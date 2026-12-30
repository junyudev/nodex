import type { OwnedDocumentDescriptor } from "../../shared/block-documents";
import {
  createInteractionHistory,
  type HistoryNotice,
  type InteractionHistory,
} from "./surface-history/owner";
import { contentEditIssues } from "./content-edit-issues";
import { createContentHistoryIssueSource } from "./content-history-issues";

/** One timeline holds what this window did in a Library, whichever Project or Scene it was in. */
export type ContentInteractionHistoryScope = Pick<
  OwnedDocumentDescriptor,
  "libraryId" | "storeEpoch"
>;

export const contentInteractionHistoryScopeKey = (scope: ContentInteractionHistoryScope): string =>
  [scope.libraryId, scope.storeEpoch].join("\0");

interface Timeline {
  readonly key: string;
  readonly libraryId: string;
  readonly history: InteractionHistory;
  readonly close: () => void;
  references: number;
}
const timelines = new Map<string, Timeline>();
/** Lasts as long as the window: leaving the content an edit was made in is no reason to lose it. */
const current = new Map<string, Timeline>();
const noticeListeners = new Set<(notice: HistoryNotice) => void>();

const FIRST_CONFIRMATION_DELAY_MS = 2_000;
const LONGEST_CONFIRMATION_DELAY_MS = 60_000;

/**
 * Asks again about an action whose outcome never arrived, less often the longer nobody answers.
 * It holds back every later edit in this window, so it must not wait for a person to notice it.
 */
const keepConfirming = (history: InteractionHistory): (() => void) => {
  let delay = FIRST_CONFIRMATION_DELAY_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const watch = () => {
    const unconfirmed = history.attention().find((issue) => issue.kind === "unconfirmed");
    if (!unconfirmed) {
      stop();
      delay = FIRST_CONFIRMATION_DELAY_MS;
      return;
    }
    if (timer !== undefined || !unconfirmed.canRetry) return;
    timer = setTimeout(() => {
      timer = undefined;
      history.recover(unconfirmed);
    }, delay);
    delay = Math.min(delay * 2, LONGEST_CONFIRMATION_DELAY_MS);
  };
  const unsubscribe = history.subscribe(watch);
  return () => {
    unsubscribe();
    stop();
  };
};

const createTimeline = (key: string, libraryId: string): Timeline => {
  const history = createInteractionHistory({
    limits: { maxEntries: 500, maxBytes: 64 * 1024 * 1024, maxPending: 101 },
    onError: (error) => console.error("Content history failed", error),
    onNotice: (notice) => {
      for (const listener of noticeListeners) listener(notice);
    },
  });
  const unregisterIssues = contentEditIssues.register(
    createContentHistoryIssueSource(libraryId, history),
  );
  const stopConfirming = keepConfirming(history);
  return {
    key,
    libraryId,
    history,
    close: () => {
      unregisterIssues();
      stopConfirming();
      history.close();
    },
    references: 0,
  };
};

/** Edits of a replaced Store cannot be reversed in the one that took its place. */
const closeReplaced = (timeline: Timeline): void => {
  if (timeline.references > 0 || current.get(timeline.libraryId) === timeline) return;
  timelines.delete(timeline.key);
  timeline.close();
};

export function acquireContentInteractionHistory(scope: ContentInteractionHistoryScope): {
  readonly history: InteractionHistory;
  release(): void;
} {
  const key = contentInteractionHistoryScopeKey(scope);
  const timeline = timelines.get(key) ?? createTimeline(key, scope.libraryId);
  timelines.set(key, timeline);
  const previous = current.get(scope.libraryId);
  current.set(scope.libraryId, timeline);
  if (previous) closeReplaced(previous);
  timeline.references += 1;
  let released = false;
  return {
    history: timeline.history,
    release() {
      if (released) return;
      released = true;
      timeline.references -= 1;
      closeReplaced(timeline);
    },
  };
}

/** Hears what the person has to be told about their edits because nothing on screen shows it. */
export function subscribeContentHistoryNotices(
  listener: (notice: HistoryNotice) => void,
): () => void {
  noticeListeners.add(listener);
  return () => {
    noticeListeners.delete(listener);
  };
}

/** Settle admitted local work before the window flushes its durable Documents. */
export async function flushContentInteractionHistories(): Promise<void> {
  await Promise.all([...timelines.values()].map((timeline) => timeline.history.whenIdle()));
}
