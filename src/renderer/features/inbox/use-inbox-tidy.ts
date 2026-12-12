import { useState } from "react";
import type { InboxItem } from "../../../shared/inbox";
import { inboxCurrentTurnAdvice } from "./inbox-tidy";

/** A failure Core reports right away may arrive before the reader ever sees the row advising. */
const FAILURE_SETTLE_MS = 3_000;

interface TidySession {
  readonly pageIds: readonly string[];
  /** When Core admitted the tidy, on this clock; advice written since is this tidy's. */
  readonly askedAt: number;
  /** Rows seen while Nodex was still going through them. */
  readonly seen: ReadonlySet<string>;
}

const advising = (item: InboxItem) =>
  item.suggestionState === "pending" || item.suggestionState === "waiting";

/** Advice on the row written since the tidy began. */
const advisedSince = (item: InboxItem, askedAt: number) => {
  const writtenAt =
    item.rowKind === "turn" ? inboxCurrentTurnAdvice(item)?.created_at : item.proposal?.createdAt;
  return writtenAt !== undefined && Date.parse(writtenAt) >= askedAt - 1_000;
};

/**
 * Advice the reader asked for, as the Inbox follows it: the rows Nodex is going through, until
 * each has its advice, failed, or left the Inbox. What Nodex can then handle shows in its line.
 */
export function useInboxTidy({
  items,
  updatedAt,
}: {
  readonly items: readonly InboxItem[];
  readonly updatedAt: number;
}) {
  const [session, setSession] = useState<TidySession | null>(null);
  const byPage = new Map(items.map((item) => [item.pageId, item]));
  const rows = session
    ? session.pageIds.flatMap((pageId) => {
        const item = byPage.get(pageId);
        return item ? [item] : [];
      })
    : [];
  const newlyAdvising = session
    ? rows.filter((item) => advising(item) && !session.seen.has(item.pageId))
    : [];
  // What is seen advising is remembered, so its advice is known to be new once it settles.
  if (session && newlyAdvising.length > 0)
    setSession({
      ...session,
      seen: new Set([...session.seen, ...newlyAdvising.map((item) => item.pageId)]),
    });
  const through = (item: InboxItem) =>
    !advising(item) &&
    session !== null &&
    (session.seen.has(item.pageId) ||
      advisedSince(item, session.askedAt) ||
      (item.suggestionState === "failed" && updatedAt > session.askedAt + FAILURE_SETTLE_MS));
  // A row gone from the Inbox, decided elsewhere or handled by Nodex itself, is through.
  const remaining = session ? rows.filter((item) => !through(item)).length : 0;
  // Settling is a change of what the Inbox shows, so it happens while it renders.
  if (session !== null && remaining === 0 && updatedAt >= session.askedAt) setSession(null);
  return {
    active: session !== null,
    total: session?.pageIds.length ?? 0,
    remaining,
    /** The rows still being advised, which Stop asks Nodex to leave. */
    advisingPageIds: rows.filter(advising).map((item) => item.pageId),
    begin: (pageIds: readonly string[]) =>
      setSession({ pageIds, askedAt: Date.now(), seen: new Set() }),
    /** Stops following the rows now, as if Nodex were through with them. */
    end: () => setSession(null),
  };
}
