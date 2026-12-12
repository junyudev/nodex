import {
  COMPLETED_WORKFLOW_STATUS,
  DEFAULT_WORKFLOW_STATUS_LABEL_MESSAGES,
} from "../../shared/workflow-status";
import { projectionCursorCovers, type ProjectionCursor } from "../../shared/projection-stream";
import type { PageTurn } from "../../shared/page-turn";
import type { ProjectSessionSummary, SessionLinkedPage } from "../../shared/types";
import { getIntl } from "./i18n";

/** The review an accept decides: its Page and the episode the reader saw. */
export interface ReviewTurn {
  readonly page_id: string;
  readonly episode: string;
}

/** Names one review: the Page and the episode the reader saw. */
export const reviewKey = (turn: ReviewTurn) => `${turn.page_id}\u0000${turn.episode}`;

/**
 * A review the reader accepted. It takes effect for them at once: the Page reads Done and the
 * chat Core settles on accepting leaves their open chats, though Core hears of it only after the
 * Undo window.
 */
export interface ReviewDecision {
  readonly turn: ReviewTurn;
  /** When the reader decided, in Unix ms; the chats it settles read as settled from then. */
  readonly decidedAt: number;
  /**
   * The chats awaiting this review as the reader last saw them, so a settled list can show them
   * before Core lists them there.
   */
  readonly awaiting: readonly ProjectSessionSummary[];
  /**
   * Core's commit of the accept, once Core answers. A projection that covers it already shows
   * the accept by itself; one that does not still needs the decision.
   */
  readonly commit: ProjectionCursor | null;
}

/** Every review the reader decided, by `reviewKey`, while projections catch up with Core. */
export type ReviewDecisions = ReadonlyMap<string, ReviewDecision>;

/** The decision on the review this Turn asks for, if the reader made one. */
export function decisionOnTurn(
  decisions: ReviewDecisions,
  turn: PageTurn | null | undefined,
): ReviewDecision | undefined {
  return turn?.reason === "review" ? decisions.get(reviewKey(turn)) : undefined;
}

/**
 * Whether Core settles this chat for its reader when its Page's review is accepted. Mirrors
 * Core's automatic settlement: a chat that is pinned, unread, snoozed, still waking, working or
 * already settled keeps its place.
 */
export function settlesWhenAccepted(
  session: Pick<
    ProjectSessionSummary,
    "archived" | "settledAt" | "pinned" | "unread" | "snoozedUntil" | "wokeAt" | "thread"
  >,
): boolean {
  return (
    !session.archived &&
    session.settledAt == null &&
    !session.pinned &&
    !session.unread &&
    session.snoozedUntil == null &&
    session.wokeAt == null &&
    session.thread?.statusType !== "active"
  );
}

/** Whether the reader's accept settles this chat, before Core lists it as settled. */
export function settledByReviewDecision(
  decisions: ReviewDecisions,
  session: Pick<ProjectSessionSummary, "pageTurn"> & Parameters<typeof settlesWhenAccepted>[0],
): boolean {
  return decisionOnTurn(decisions, session.pageTurn) !== undefined && settlesWhenAccepted(session);
}

/**
 * A chat's linked Page reads Done once the reader accepts its review, until a read covering
 * Core's commit shows the Page's own status. `readThrough` is where that read stands.
 */
export function presentLinkedPageDecision(
  page: SessionLinkedPage | null,
  readThrough: ProjectionCursor | null,
  decisions: ReviewDecisions,
): SessionLinkedPage | null {
  if (!page || page.status?.optionId !== "review" || decisions.size === 0) return page;
  const decided = [...decisions.values()].some(
    ({ turn, commit }) =>
      turn.page_id === page.pageId &&
      (commit === null || !projectionCursorCovers(readThrough, commit)),
  );
  if (!decided) return page;
  return {
    ...page,
    status: {
      optionId: COMPLETED_WORKFLOW_STATUS,
      label: getIntl().formatMessage(DEFAULT_WORKFLOW_STATUS_LABEL_MESSAGES.done),
    },
  };
}
