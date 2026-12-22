import {
  MAX_INBOX_BATCH_PAGES,
  type InboxBatch,
  type InboxItem,
  type InboxPageBasis,
} from "../../../shared/inbox";

/** Follow-ups one start would hand over together, as this Inbox shows them. */
export interface FollowUpBatchGroup {
  readonly batch: InboxBatch;
  readonly items: readonly InboxItem[];
  /** Members another Project's Follow-ups show; a start still includes them. */
  readonly elsewhere: number;
  /** Nodex offered to start it and does so itself once its Agent has usage to spare. */
  readonly startsItself: boolean;
}

export interface FollowUpSections {
  readonly batches: readonly FollowUpBatchGroup[];
  /** Nodex checked these and found nothing left to do. */
  readonly finished: readonly InboxItem[];
  /** In no batch: not grouped yet, taken out by the person, or fitting none. */
  readonly loose: readonly InboxItem[];
}

const looksFinished = ({ proposal }: InboxItem): boolean =>
  proposal?.state === "open" && !proposal.outdated && proposal.action.type === "mark_done";

/** Lays follow-ups out the way they are decided: whole batches, then what is left by itself. */
export function followUpSections(items: readonly InboxItem[]): FollowUpSections {
  const byBatch = new Map<string, { batch: InboxBatch; items: InboxItem[] }>();
  const finished: InboxItem[] = [];
  const loose: InboxItem[] = [];
  for (const item of items) {
    if (!item.batch) {
      (looksFinished(item) ? finished : loose).push(item);
      continue;
    }
    const group = byBatch.get(item.batch.batchId);
    if (group) group.items.push(item);
    else byBatch.set(item.batch.batchId, { batch: item.batch, items: [item] });
  }
  return {
    batches: [...byBatch.values()].map((group) => {
      const shown = new Set(group.items.map((item) => item.pageId));
      return {
        batch: group.batch,
        items: group.items.map(memberRow),
        elsewhere: group.batch.members.filter(({ pageId }) => !shown.has(pageId)).length,
        startsItself: group.items.some(
          ({ proposal }) => proposal?.state === "open" && proposal.batchId === group.batch.batchId,
        ),
      };
    }),
    finished,
    loose,
  };
}

/** What Nodex advises about a whole batch belongs to the batch, so its rows carry none of it. */
const memberRow = (item: InboxItem): InboxItem => ({
  ...item,
  proposal: null,
  suggestionState: "settled",
  suggestionError: null,
});

/**
 * The follow-ups a person's `Group` asks about, oldest first: as many as one batch can hold,
 * without those Nodex is already looking at. Nothing when a single one has no batch to join.
 */
export function groupableFollowUps({
  batches,
  loose,
}: Pick<FollowUpSections, "batches" | "loose">): readonly InboxPageBasis[] {
  const open = loose.filter((item) => item.suggestionState !== "pending");
  if (open.length < 2 && !(open.length === 1 && batches.length > 0)) return [];
  return open
    .toSorted((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt))
    .slice(0, MAX_INBOX_BATCH_PAGES)
    .map((item) => item.basis);
}
