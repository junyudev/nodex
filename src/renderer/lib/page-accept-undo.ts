import { useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "@/components/ui/toast";
import { getIntl } from "@/lib/i18n";
import { acceptPageWork } from "./page-turn-runtime";
import { commitInboxTurnDecision } from "./inbox-runtime";
import { findSessionsAwaitingReview } from "./project-session-query-cache";
import { createBoundedOperationId } from "../../shared/operation-identity";
import { localCommitCursor } from "../../shared/local-commit-delivery";
import {
  reviewKey,
  type ReviewDecision,
  type ReviewDecisions,
  type ReviewTurn,
} from "./review-decision";

/**
 * How long an accept waits before it commits. Accepting finishes the Page, which can start the
 * work that waited on it, so Undo takes an accept back by never sending it rather than by
 * reversing it afterwards.
 */
export const ACCEPT_UNDO_WINDOW_MS = 6_000;

interface Entry {
  readonly decision: ReviewDecision;
  readonly state:
    | {
        readonly kind: "waiting";
        readonly timer: ReturnType<typeof setTimeout>;
        /** Sends the accept now instead of when the window ends. */
        readonly send: () => void;
      }
    | { readonly kind: "sending" }
    | { readonly kind: "accepted" };
}

/**
 * Accepted reviews stay decided after Core answers: its projections catch up at their own pace,
 * and an episode once accepted never asks again. The oldest are forgotten past this many.
 */
const RETAINED_ACCEPTS = 32;

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
/** A snapshot of the decisions, rebuilt whenever one is made, sent, answered or undone. */
let decisions: ReviewDecisions = new Map();
let flushesOnLeave = false;

function publish() {
  const accepted = [...entries].filter(([, entry]) => entry.state.kind === "accepted");
  for (const [key] of accepted.slice(0, Math.max(0, accepted.length - RETAINED_ACCEPTS)))
    entries.delete(key);
  decisions = new Map([...entries].map(([key, entry]) => [key, entry.decision]));
  for (const listener of listeners) listener();
}

/** Re-inserting moves an entry to the end, so retention forgets the oldest accept first. */
function settle(key: string, entry: Entry) {
  entries.delete(key);
  entries.set(key, entry);
  publish();
}

/** A window closing mid-window still sends the reader's decision. */
function flushOnLeave() {
  if (flushesOnLeave || typeof window === "undefined") return;
  flushesOnLeave = true;
  window.addEventListener("pagehide", flushPendingAccepts);
}

export interface ScheduleAcceptOptions {
  /** The chat lists the decision presents itself in until Core lists the accept. */
  readonly queryClient: QueryClient;
  /** Reports Core's answer once the accept has been sent. */
  readonly onSent?: (result: { ok: true } | { ok: false; error: unknown }) => void;
  /**
   * Holds the accept to the episode the reader saw, so newer work is not accepted unseen. Core
   * fences only a review that asks the reader, so another Member's review is accepted unfenced.
   */
  readonly fenced?: boolean;
  /** The Inbox advice this accept confirms, which the accept then records. */
  readonly adviceId?: string | null;
}

/** Accepts a review after the Undo window, unless the returned `undo` runs first. */
export function scheduleAccept(
  turn: ReviewTurn,
  { queryClient, onSent = () => {}, fenced = true, adviceId = null }: ScheduleAcceptOptions,
): { readonly undo: () => boolean; readonly commit: () => void } {
  const key = reviewKey(turn);
  const existing = entries.get(key);
  if (existing) {
    const { state } = existing;
    return { undo: () => false, commit: state.kind === "waiting" ? state.send : () => {} };
  }
  const decision: ReviewDecision = {
    turn: { page_id: turn.page_id, episode: turn.episode },
    decidedAt: Date.now(),
    awaiting: findSessionsAwaitingReview(queryClient, turn),
    commit: null,
  };
  const send = () => {
    const entry = entries.get(key);
    if (entry?.state.kind !== "waiting") return;
    clearTimeout(entry.state.timer);
    settle(key, { decision, state: { kind: "sending" } });
    void (
      adviceId
        ? commitInboxTurnDecision({
            operationId: createBoundedOperationId("inbox.turn-accept"),
            pageId: turn.page_id,
            episode: turn.episode,
            adviceId,
            decision: { type: "accept" },
          })
        : acceptPageWork(turn.page_id, fenced ? turn.episode : undefined)
    ).then(
      ({ acknowledgement }) => {
        // The review stays decided while projections catch up with Core's commit.
        settle(key, {
          decision: { ...decision, commit: localCommitCursor(acknowledgement) },
          state: { kind: "accepted" },
        });
        onSent({ ok: true });
      },
      (error: unknown) => {
        entries.delete(key);
        publish();
        onSent({ ok: false, error });
      },
    );
  };
  entries.set(key, {
    decision,
    state: { kind: "waiting", timer: setTimeout(send, ACCEPT_UNDO_WINDOW_MS), send },
  });
  flushOnLeave();
  publish();
  return {
    commit: send,
    undo: () => {
      const entry = entries.get(key);
      if (entry?.state.kind !== "waiting") return false;
      clearTimeout(entry.state.timer);
      entries.delete(key);
      publish();
      return true;
    },
  };
}

/** Sends every accept still waiting out its window. */
export function flushPendingAccepts(): void {
  for (const { state } of [...entries.values()]) if (state.kind === "waiting") state.send();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The reviews the reader has decided, for lists that check many at once: the map keeps its
 * identity until a decision changes, and `reviewKey` names a review in it.
 */
export function useReviewDecisions(): ReviewDecisions {
  return useSyncExternalStore(subscribe, () => decisions);
}

/**
 * Whether the reader has accepted this review, within its Undo window, sent, or answered by
 * Core. Every surface treats such a review as decided, so none offers it again.
 */
export function useReviewAccepted(turn: ReviewTurn | null | undefined): boolean {
  const decided = useReviewDecisions();
  return turn ? decided.has(reviewKey(turn)) : false;
}

interface AcceptWithUndoOptions extends Pick<ScheduleAcceptOptions, "queryClient" | "fenced"> {
  /** What the toast says was done, when the move was not named Accept. */
  readonly confirmation?: string;
}

/**
 * Accepts a review and confirms it with an Undo that lasts the whole window, so a decision made
 * from a list or a chat can be taken back before it finishes the Page.
 */
export function acceptReviewWithUndo(
  turn: ReviewTurn,
  { adviceId = null, ...options }: AcceptWithUndoOptions & Pick<ScheduleAcceptOptions, "adviceId">,
): void {
  acceptReviewsWithUndo([{ turn, adviceId }], options);
}

/** Accepts reviews decided together, with one confirmation and one Undo for all of them. */
export function acceptReviewsWithUndo(
  reviews: readonly { readonly turn: ReviewTurn; readonly adviceId: string | null }[],
  { queryClient, fenced = true, confirmation }: AcceptWithUndoOptions,
): void {
  if (reviews.length === 0) return;
  const intl = getIntl();
  const accepts = reviews.map(({ turn, adviceId }) =>
    scheduleAccept(turn, {
      queryClient,
      fenced,
      adviceId,
      onSent: (result) => {
        if (result.ok) return;
        toast.danger(
          intl.formatMessage({
            id: "lib.pageAcceptUndo.acceptFailed",
            defaultMessage: "Couldn’t accept the work",
          }),
        );
      },
    }),
  );
  const toastHandle = toast.success(
    confirmation ??
      intl.formatMessage(
        {
          id: "lib.pageAcceptUndo.acceptedCount",
          defaultMessage: "{count, plural, one {Accepted} other {Accepted #}}",
        },
        { count: reviews.length },
      ),
    {
      id: `accept-review-${reviews.map(({ turn }) => reviewKey(turn)).join(" ")}`,
      duration: ACCEPT_UNDO_WINDOW_MS,
      action: {
        label: intl.formatMessage({ id: "lib.pageAcceptUndo.undo", defaultMessage: "Undo" }),
        onClick: () => {
          for (const accept of accepts) accept.undo();
        },
      },
    },
  );
  // The toast leaves when the accept is sent, even while hovered, so its Undo never outlives
  // the window.
  setTimeout(() => toastHandle.close(), ACCEPT_UNDO_WINDOW_MS);
}
