import type { PanelId } from "./types";

/** A side chat tab that selected text could join, in its panel presentation. */
export interface SideChatSelectionCandidate {
  readonly tabId: string;
  readonly panelId: PanelId;
  /** Selected in its group. */
  readonly active: boolean;
  /** Idle and ready, or still starting with selections collecting in its draft. */
  readonly accepting: boolean;
}

/** Prefer the active idle chat in the right panel, then the bottom panel. */
export function selectReusableSideChat<Candidate extends SideChatSelectionCandidate>(
  candidates: readonly Candidate[],
): Candidate | null {
  for (const panel of ["right", "bottom"] as const) {
    const inPanel = candidates.filter((candidate) => candidate.panelId === panel);
    const ordered = [
      ...inPanel.filter((candidate) => candidate.active),
      ...inPanel.filter((candidate) => !candidate.active),
    ];
    const available = ordered.find((candidate) => candidate.accepting);
    if (available) return available;
  }
  return null;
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
