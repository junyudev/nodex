/** A side chat tab that selected text could join, in its panel presentation. */
export interface SideChatSelectionCandidate {
  readonly tabId: string;
  /** Selected in its group. */
  readonly active: boolean;
  /** Idle and ready, or still starting with selections collecting in its draft. */
  readonly accepting: boolean;
}

/** Prefer a side chat that shows, then any other that takes selections. */
export function selectReusableSideChat<Candidate extends SideChatSelectionCandidate>(
  candidates: readonly Candidate[],
): Candidate | null {
  const accepting = candidates.filter((candidate) => candidate.accepting);
  return accepting.find((candidate) => candidate.active) ?? accepting[0] ?? null;
}

/**
 * The side chats whose tabs come back: an unread reply lands while its tab is closed, or the person
 * arrives at the chat (`previous` is null) to find one. A tab closed after its reply landed stays
 * closed, since closing it dismissed that reply.
 */
export function sideChatTabsToReopen(
  previous: ReadonlySet<string> | null,
  unread: ReadonlySet<string>,
  open: ReadonlySet<string>,
): string[] {
  return [...unread].filter((id) => !open.has(id) && !previous?.has(id));
}
