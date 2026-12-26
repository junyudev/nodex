import {
  keepPreviousData,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { useLocalMember } from "@/lib/members-runtime";
import { useProjectionRegistration } from "@/lib/projection-invalidation-context";
import { invokeRendererQuery } from "@/lib/renderer-command";
import { spaceQueryKey } from "@/lib/renderer-space";
import { createValueStore } from "@/lib/value-store";
import type {
  CalendarScope,
  ScheduleRead,
  ScheduleReadKind,
  ScheduleReadResult,
} from "../../../shared/page-schedule";
import { projectionCursorCovers, type ProjectionCursor } from "../../../shared/projection-stream";
import {
  calendarAfter,
  scheduleAfter,
  unscheduledAfter,
  type CalendarEdit,
} from "./schedule-overlay";

/** One change on its way to Core, or committed and not yet in every read. */
interface PendingEdits {
  readonly edits: readonly CalendarEdit[];
  readonly cursor: ProjectionCursor | null;
}

const pending = createValueStore<readonly PendingEdits[]>([]);
const usePendingEdits = (): readonly PendingEdits[] =>
  useSyncExternalStore(pending.subscribe, pending.get);

/** What a read shows with the changes it cannot know about yet. */
const withPending = <Value>(
  read: ProjectionCursor & { readonly value: Value },
  changes: readonly PendingEdits[],
  apply: (value: Value, edit: CalendarEdit) => Value,
): Value =>
  changes
    .filter((change) => !change.cursor || !projectionCursorCovers(read, change.cursor))
    .flatMap((change) => change.edits)
    .reduce(apply, read.value);

const SCHEDULES_KEY = ["schedules"] as const;

/** An edit people already see. It stays until every schedule on screen includes it. */
export interface PresentedEdits {
  readonly committed: (cursor: ProjectionCursor | null) => void;
  readonly withdraw: () => void;
}

export const presentEdits = (
  client: QueryClient,
  edits: readonly CalendarEdit[],
): PresentedEdits => {
  let shown: PendingEdits = { edits, cursor: null };
  const withdraw = () => pending.set(pending.get().filter((change) => change !== shown));
  pending.set([...pending.get(), shown]);
  return {
    committed: (cursor) => {
      const settled: PendingEdits = { edits, cursor };
      pending.set(pending.get().map((change) => (change === shown ? settled : change)));
      shown = settled;
      void client.invalidateQueries({ queryKey: spaceQueryKey(SCHEDULES_KEY) }).finally(withdraw);
    },
    withdraw,
  };
};

export const readerZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

const readSchedule = async <Kind extends ScheduleReadKind>(
  read: Extract<ScheduleRead, { readonly kind: Kind }>,
): Promise<ScheduleReadResult<Kind>> => {
  const result = await invokeRendererQuery(
    "schedule:read",
    read.kind === "calendar_sources" ? read : { ...read, zone: readerZone() },
  );
  if (!result.ok) throw new Error(result.error.message);
  return result.value as unknown as ScheduleReadResult<Kind>;
};

function useScheduleRead<Kind extends ScheduleReadKind>(
  read: Extract<ScheduleRead, { readonly kind: Kind }> | null,
  pageId?: string,
) {
  const client = useQueryClient();
  const libraryId = useLocalMember().data?.library_id;
  const key = spaceQueryKey([...SCHEDULES_KEY, read] as const);
  const query = useQuery({
    queryKey: key,
    queryFn: () => readSchedule<Kind>(read!),
    enabled: read !== null,
    staleTime: Infinity,
    // Another week keeps this one on screen until it arrives; another Page starts empty.
    ...(pageId ? {} : { placeholderData: keepPreviousData }),
  });
  useProjectionRegistration(
    libraryId && read
      ? {
          scope: { kind: "library", libraryId },
          consumerKey: `schedule:${JSON.stringify(read)}`,
          getDependencies: () => (pageId ? { pageIds: [pageId] } : { aggregate: true }),
          getCursor: () =>
            query.data && !query.isPlaceholderData
              ? { storeEpoch: query.data.storeEpoch, commitSeq: query.data.commitSeq }
              : null,
          invalidate: () => client.invalidateQueries({ queryKey: key, exact: true }),
        }
      : null,
  );
  return query;
}

const position = <Value>(
  result: ProjectionCursor,
  value: Value,
): ProjectionCursor & { readonly value: Value } => ({
  storeEpoch: result.storeEpoch,
  commitSeq: result.commitSeq,
  value,
});

/** One Page's schedule. `undefined` until it is known; `null` for a Page nobody has planned. */
export function usePageSchedule(pageId: string) {
  const query = useScheduleRead<"page_schedule">(
    pageId ? { kind: "page_schedule", page_id: pageId } : null,
    pageId,
  );
  const changes = usePendingEdits();
  return query.data
    ? withPending(position(query.data, query.data.value.value ?? null), changes, (value, edit) =>
        edit.pageId === pageId ? scheduleAfter(value, edit) : value,
      )
    : undefined;
}

export function useCalendar(scope: CalendarScope, firstDay: string, lastDay: string) {
  const query = useScheduleRead<"calendar">({
    kind: "calendar",
    scope,
    first_day: firstDay,
    last_day: lastDay,
  });
  const changes = usePendingEdits();
  return {
    error: query.error,
    refetch: query.refetch,
    calendar: query.data
      ? withPending(position(query.data, query.data.value.value), changes, calendarAfter)
      : null,
  };
}

/** The Databases and subscribed calendars a whole Library is planned from. */
export function useCalendarSources() {
  const query = useScheduleRead<"calendar_sources">({ kind: "calendar_sources" });
  return {
    sources: query.data?.value.value ?? null,
    storeEpoch: query.data?.storeEpoch ?? null,
  };
}

/** Open Pages with nothing planned ahead. A closed tray reads nothing. */
export function useUnscheduledPages(scope: CalendarScope, search: string, enabled: boolean) {
  const query = useScheduleRead<"unscheduled_pages">(
    enabled ? { kind: "unscheduled_pages", scope, query: search.trim() || null } : null,
  );
  const changes = usePendingEdits();
  return {
    error: query.error,
    refetch: query.refetch,
    waiting: query.data
      ? withPending(position(query.data, query.data.value.value), changes, unscheduledAfter)
      : null,
  };
}
