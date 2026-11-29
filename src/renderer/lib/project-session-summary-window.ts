import { replaceEqualDeep, type QueryClient, type QueryKey } from "@tanstack/query-core";
import type {
  ProjectSessionSummary,
  ProjectSessionSummaryOrder,
  ProjectSessionSummaryWindow,
} from "../../shared/types";

export const PROJECT_SESSION_SUMMARY_PAGE_SIZE = 50;

export type ProjectSessionSummaryWindowReader = (
  after: string | null,
  first: number,
) => Promise<ProjectSessionSummaryWindow>;

export function normalizeProjectSessionSummaryQuery(query?: string | null): string | undefined {
  return query?.trim() || undefined;
}

/**
 * Canonical windows are monotonic by projection revision and, within one
 * revision, by loaded extent. A background first-page request must not trim
 * pages that the user has already loaded from the same snapshot.
 */
export function preferNewestProjectSessionSummaryWindow(
  current: ProjectSessionSummaryWindow | undefined,
  incoming: ProjectSessionSummaryWindow,
): ProjectSessionSummaryWindow {
  if (!current) return incoming;
  const currentRevision = Math.max(
    current.projectionRevision,
    current.minimumContinuationRevision ?? 0,
  );
  const incomingRevision = Math.max(
    incoming.projectionRevision,
    incoming.minimumContinuationRevision ?? 0,
  );
  if (currentRevision > incomingRevision) {
    return current;
  }
  if (
    current.projectionRevision === incoming.projectionRevision &&
    current.items.length > incoming.items.length &&
    current.nextCursor !== incoming.nextCursor &&
    (incoming.hasMore || incoming.nextCursor !== null)
  ) {
    return current;
  }
  return incoming;
}

/** Apply revision and extent ordering when the query actually writes to the cache. */
export function shareProjectSessionSummaryWindow(
  previous: unknown,
  data: unknown,
): ProjectSessionSummaryWindow {
  const current = previous as ProjectSessionSummaryWindow | undefined;
  const incoming = data as ProjectSessionSummaryWindow;
  return replaceEqualDeep(current, preferNewestProjectSessionSummaryWindow(current, incoming));
}

function addUniqueSummaries(
  items: ProjectSessionSummary[],
  ids: Set<string>,
  incoming: readonly ProjectSessionSummary[],
): void {
  for (const item of incoming) {
    if (ids.has(item.id)) continue;
    ids.add(item.id);
    items.push(item);
  }
}

export function appendProjectSessionSummaryWindow(
  current: ProjectSessionSummaryWindow | undefined,
  after: string,
  next: ProjectSessionSummaryWindow,
): ProjectSessionSummaryWindow | undefined {
  if (
    !current ||
    current.nextCursor !== after ||
    next.projectionRevision <
      Math.max(current.projectionRevision, current.minimumContinuationRevision ?? 0)
  )
    return current;
  const items = [...current.items];
  addUniqueSummaries(items, new Set(items.map((item) => item.id)), next.items);
  return {
    ...next,
    items,
    hasLoadedContinuation: true,
    // This read extends the prefix. Its revision does not certify rows already loaded.
    projectionRevision: current.projectionRevision,
    minimumContinuationRevision: current.minimumContinuationRevision,
  };
}

export async function loadNextProjectSessionSummaryWindow(
  queryClient: QueryClient,
  queryKey: QueryKey,
  read: ProjectSessionSummaryWindowReader,
): Promise<void> {
  const after = queryClient.getQueryData<ProjectSessionSummaryWindow>(queryKey)?.nextCursor;
  if (!after) return;
  const next = await read(after, PROJECT_SESSION_SUMMARY_PAGE_SIZE);
  queryClient.setQueryData<ProjectSessionSummaryWindow>(queryKey, (current) => {
    const appended = appendProjectSessionSummaryWindow(current, after, next);
    return appended === current ? undefined : appended;
  });
}

/** Rebuild from the head through the visible depth, even when a page hits Core's byte budget. */
export async function readProjectSessionSummaryWindowThrough({
  previousItemCount,
  projectionRevision = 0,
  read,
  signal,
}: {
  previousItemCount: () => number;
  projectionRevision?: number;
  read: ProjectSessionSummaryWindowReader;
  signal?: AbortSignal;
}): Promise<ProjectSessionSummaryWindow> {
  let first = await read(null, PROJECT_SESSION_SUMMARY_PAGE_SIZE);
  signal?.throwIfAborted();
  if (first.projectionRevision < projectionRevision) {
    first = await read(null, PROJECT_SESSION_SUMMARY_PAGE_SIZE);
    signal?.throwIfAborted();
  }
  if (first.projectionRevision < projectionRevision) {
    throw new Error("Canonical chat order has not reached the committed revision");
  }

  const items = [...first.items];
  const knownIds = new Set(items.map((item) => item.id));
  let latest = first;
  while (items.length < previousItemCount() && latest.nextCursor !== null) {
    latest = await read(latest.nextCursor, PROJECT_SESSION_SUMMARY_PAGE_SIZE);
    signal?.throwIfAborted();
    addUniqueSummaries(items, knownIds, latest.items);
  }

  return {
    ...latest,
    items,
    ...(latest !== first ? { hasLoadedContinuation: true } : {}),
    // The head determines freshness. Later pages may have seen unrelated commits.
    projectionRevision: first.projectionRevision,
  };
}

type Coordinate = NonNullable<ProjectSessionSummaryWindow["continuation"]>;

function coordinate(row: ProjectSessionSummary, order: ProjectSessionSummaryOrder): Coordinate {
  if (order === "settlement") return [0, -(row.settledAt ?? 0), row.id];
  if (row.pinned) return [0, row.pinnedOrder ?? Infinity, row.id];
  if (order === "manual" && row.manualRank != null) return [2, row.manualRank, row.id];
  return [
    1,
    -(order === "attention" ? (row.attentionAt ?? row.activityAt) : row.activityAt),
    row.id,
  ];
}

// SQLite's BINARY text order agrees with Unicode scalar order for UTF-8 IDs.
function compareIds(left: string, right: string): number {
  if (left === right) return 0;
  const rightCharacters = right[Symbol.iterator]();
  for (const character of left) {
    const next = rightCharacters.next();
    if (next.done) return 1;
    const difference = character.codePointAt(0)! - next.value.codePointAt(0)!;
    if (difference !== 0) return difference;
  }
  return -1;
}

function compareCoordinates(left: Coordinate, right: Coordinate): number {
  return left[0] - right[0] || left[1] - right[1] || compareIds(left[2], right[2]);
}

/** Capture the original Core cursor boundary before optimistic edits can touch the last row. */
export function retainProjectSessionContinuation(
  window: ProjectSessionSummaryWindow,
  order: ProjectSessionSummaryOrder = "activity",
): ProjectSessionSummaryWindow {
  const last = window.items.at(-1);
  return window.nextCursor && last ? { ...window, continuation: coordinate(last, order) } : window;
}

export function withinProjectSessionSummaryWindow(
  window: ProjectSessionSummaryWindow,
  row: ProjectSessionSummary,
  order: ProjectSessionSummaryOrder,
): boolean {
  const last = window.items.at(-1);
  const end = window.continuation ?? (last && coordinate(last, order));
  return !window.nextCursor || !end || compareCoordinates(coordinate(row, order), end) <= 0;
}

/** Replace the head and reconcile changed rows without making the sidebar refill its loaded tail. */
export function reconcileProjectSessionSummaryHead(
  previous: ProjectSessionSummaryWindow,
  head: ProjectSessionSummaryWindow,
  changedIds: ReadonlySet<string>,
  matchingChanges: readonly ProjectSessionSummary[],
  order: ProjectSessionSummaryOrder,
): ProjectSessionSummaryWindow {
  const lastHeadRow = head.items.at(-1);
  if (
    !head.hasMore ||
    !lastHeadRow ||
    !withinProjectSessionSummaryWindow(previous, lastHeadRow, order)
  ) {
    return head;
  }
  const headEnd = coordinate(lastHeadRow, order);
  const tail = [...previous.items.filter(({ id }) => !changedIds.has(id)), ...matchingChanges]
    .filter(
      (row) =>
        compareCoordinates(coordinate(row, order), headEnd) > 0 &&
        withinProjectSessionSummaryWindow(previous, row, order),
    )
    .sort((left, right) => compareCoordinates(coordinate(left, order), coordinate(right, order)));
  const items = [...head.items];
  addUniqueSummaries(items, new Set(items.map((row) => row.id)), tail);
  const hasMore = items.length < head.totalCount;
  if (hasMore && !previous.nextCursor) return head;
  return {
    ...head,
    items,
    hasLoadedContinuation: true,
    hasMore,
    nextCursor: hasMore ? previous.nextCursor : null,
    continuation: hasMore
      ? (previous.continuation ?? retainProjectSessionContinuation(previous, order).continuation)
      : undefined,
    // The head may have observed later changes whose events still have to patch the tail.
    projectionRevision: previous.projectionRevision,
    minimumContinuationRevision: Math.max(
      head.projectionRevision,
      previous.minimumContinuationRevision ?? 0,
    ),
  };
}

/** The opaque cursor seeks after a fixed key. Preserve that key when the row that minted it moves. */
export function patchProjectSessionSummaryWindow(
  window: ProjectSessionSummaryWindow,
  patches: readonly ProjectSessionSummary[],
  revision: number,
  order: ProjectSessionSummaryOrder,
): ProjectSessionSummaryWindow {
  if (revision < window.projectionRevision || !patches.length) return window;
  const patchById = new Map(patches.map((row) => [row.id, row]));
  const inPlace = window.items.map((row) => patchById.get(row.id) ?? row);
  let remaining = patches.length;
  const sameOrder =
    window.items.every((row, index) => {
      const patch = inPlace[index]!;
      if (row === patch) return true;
      remaining -= 1;
      return compareCoordinates(coordinate(row, order), coordinate(patch, order)) === 0;
    }) && remaining === 0;
  const items = sameOrder
    ? inPlace
    : [
        ...window.items.filter((row) => !patchById.has(row.id)),
        ...patches.filter((row) => withinProjectSessionSummaryWindow(window, row, order)),
      ].sort((left, right) =>
        compareCoordinates(coordinate(left, order), coordinate(right, order)),
      );
  const last = window.items.at(-1);
  const hasMore = window.nextCursor !== null && items.length < window.totalCount;
  return {
    ...window,
    items,
    hasMore,
    nextCursor: hasMore ? window.nextCursor : null,
    continuation: hasMore ? (window.continuation ?? (last && coordinate(last, order))) : undefined,
    minimumContinuationRevision: Math.max(revision, window.minimumContinuationRevision ?? 0),
  };
}
