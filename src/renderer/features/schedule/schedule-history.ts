import type { QueryClient } from "@tanstack/react-query";
import { toast, type ToastAction, type ToastHandle } from "@/components/ui/toast";
import { CoreApiError } from "@/lib/core-api-error";
import { getIntl } from "@/lib/i18n";
import { commitPageDetailPropertyEditWithReceipt } from "@/lib/page-detail-metadata-runtime";
import {
  defineLocalCommitRendererCommand,
  invokeLocalCommitCommand,
  RendererCommandRejectedError,
} from "@/lib/renderer-command";
import {
  createInteractionHistory,
  type HistoryCommandOutcome,
  type HistoryContentAdapter,
  type InteractionHistory,
} from "@/lib/surface-history/owner";
import { localCommitCursor } from "../../../shared/local-commit-delivery";
import { dateValueText, placedValue, type DateValue } from "../../../shared/date-value";
import { createBoundedOperationId } from "../../../shared/operation-identity";
import {
  type CalendarPage,
  type PageScheduleCommit,
  type PageScheduleSnapshot,
  type ScheduleIntent,
  type ScheduleSlot,
} from "../../../shared/page-schedule";
import { createDateRevisions } from "./date-revisions";
import type { CalendarEdit } from "./schedule-overlay";
import { presentEdits, readerZone, type PresentedEdits } from "./schedule-runtime";

export type ScheduleEdit = Extract<CalendarEdit, { readonly kind: "schedule" }>;
/** Writes the value of a Date Property that a calendar shows. */
export type DateEdit = Extract<CalendarEdit, { readonly kind: "date" }> & {
  readonly revision: number;
  readonly before: DateValue | null;
};

type Change =
  | { readonly kind: "schedules"; readonly edits: readonly ScheduleEdit[] }
  | { readonly kind: "restore"; readonly snapshots: readonly PageScheduleSnapshot[] }
  | { readonly kind: "date"; readonly edit: DateEdit; readonly restores?: number };

interface Request {
  readonly operationId: string;
  readonly change: Change;
  readonly replay: boolean;
}

type Receipt =
  | { readonly kind: "schedules"; readonly commits: readonly PageScheduleCommit[] }
  | {
      readonly kind: "date";
      readonly edit: DateEdit;
      /** The revision the edit replaced, which taking it back stands for again. */
      readonly replaced: number;
    };

/** A change a person can take back. */
export interface UndoableChange {
  /** Takes it back while it is still the latest thing that happened here. */
  readonly undo: () => Promise<boolean>;
  /** Says what was done and offers to take it back, or to do something more with it. */
  readonly tell: (title: string, more?: ToastAction) => void;
}

/** Applies schedule changes and keeps their place in one timeline of everything done here. */
export interface ScheduleHistory {
  /** `null` when nothing changed, or when Core refused, which the person is told. */
  readonly change: (edits: readonly ScheduleEdit[]) => Promise<UndoableChange | null>;
  readonly changeDate: (edit: DateEdit) => Promise<UndoableChange | null>;
}

const applyCommand = defineLocalCommitRendererCommand({
  key: "schedule.apply",
  channel: "schedule:apply",
  authority: "core",
  owner: "Schedules",
  protocol: { kind: "receipt_fenced_projection", presentation: "pending" },
});

/** Sends one command about schedules or subscribed calendars to Core. */
export const applyScheduleIntent = async (operationId: string, intent: ScheduleIntent) => {
  const { value, acknowledgement } = await invokeLocalCommitCommand(applyCommand, {
    operationId,
    intent,
  });
  return { value, cursor: localCommitCursor(acknowledgement) };
};

/** Core answered and said no, unlike a reply that never came. */
class RefusedError extends Error {}
const wasRefused = (error: unknown): boolean =>
  error instanceof RefusedError ||
  error instanceof CoreApiError ||
  error instanceof RendererCommandRejectedError;

const dateRevisions = createDateRevisions();

const send = async ({ operationId, change }: Request) => {
  if (change.kind !== "date") {
    const { value, cursor } = await applyScheduleIntent(
      operationId,
      change.kind === "restore"
        ? { kind: "restore_page_schedules", zone: readerZone(), snapshots: change.snapshots }
        : {
            kind: "change_page_schedules",
            zone: readerZone(),
            edits: change.edits.map((edit) => ({ page_id: edit.pageId, change: edit.change })),
          },
    );
    return { receipt: { kind: "schedules", commits: value.schedules } satisfies Receipt, cursor };
  }
  const { edit, restores } = change;
  const replaced = dateRevisions.toReplace(edit, restores);
  const { result, commitCursor, committedRevisions } =
    await commitPageDetailPropertyEditWithReceipt({
      pageId: edit.pageId,
      propertyId: edit.propertyId,
      operationId,
      edit: {
        kind: "replace",
        value: edit.value && dateValueText(edit.value),
        expectedValueRevision: replaced,
      },
    });
  if (result.status !== "updated")
    throw new RefusedError(result.status === "error" ? result.error : result.status);
  const revision =
    Object.entries(committedRevisions ?? {}).find(([key]) =>
      key.endsWith(`:${edit.propertyId}`),
    )?.[1] ?? replaced + 1;
  dateRevisions.committed(edit, replaced, revision, restores);
  return {
    receipt: { kind: "date", edit: { ...edit, revision }, replaced } satisfies Receipt,
    cursor: commitCursor,
  };
};

/** What was last said about a change. Its offers hold only until something else happens. */
let notice: ToastHandle | null = null;
const withdrawNotice = (): void => {
  notice?.close();
  notice = null;
};

const editsOf = (change: Change): readonly CalendarEdit[] =>
  change.kind === "schedules" ? change.edits : change.kind === "date" ? [change.edit] : [];

const reportRefusal = (error: unknown, replay: boolean): void => {
  console.error("[schedule:apply]", error);
  const intl = getIntl();
  toast.danger(
    replay
      ? intl.formatMessage({
          id: "schedule.runtime.undoFailed",
          defaultMessage: "This schedule has changed since, so there’s nothing to undo.",
        })
      : intl.formatMessage({
          id: "schedule.runtime.failed",
          defaultMessage: "Couldn’t save the schedule. Try again.",
        }),
  );
};

/**
 * Joins one timeline, such as the one a Database View and its editors share, so undo always
 * takes back whatever happened last, on a calendar or beside it.
 */
export const createScheduleHistory = (
  client: QueryClient,
  timeline: InteractionHistory,
): ScheduleHistory & { readonly close: () => void } => {
  const presented = new Map<string, PresentedEdits>();
  const present = (operationId: string, change: Change) => {
    const shown = presented.get(operationId) ?? presentEdits(client, editsOf(change));
    presented.set(operationId, shown);
    return shown;
  };

  const submit = async (request: Request): Promise<HistoryCommandOutcome<Receipt>> => {
    const shown = present(request.operationId, request.change);
    presented.delete(request.operationId);
    withdrawNotice();
    try {
      const { receipt, cursor } = await send(request);
      shown.committed(cursor);
      return { kind: "committed", receipt };
    } catch (error) {
      shown.withdraw();
      if (!wasRefused(error))
        return { kind: "unknown", reason: error instanceof Error ? error.message : String(error) };
      reportRefusal(error, request.replay);
      // Someone else changed it since. Earlier actions must stay within reach of undo.
      if (request.replay) setTimeout(forgetOvertaken);
      return { kind: "rejected", reason: String(error), retryable: false };
    }
  };

  const adapter: HistoryContentAdapter<Request, Request, Receipt, Change> = {
    describe: ({ change }) =>
      change.kind === "date"
        ? getIntl().formatMessage({
            id: "schedule.runtime.changeDate",
            defaultMessage: "Change Date",
          })
        : getIntl().formatMessage({
            id: "schedule.runtime.changeSchedule",
            defaultMessage: "Change Schedule",
          }),
    prepare: (request) => Promise.resolve({ kind: "submit", request }),
    prepareInverse: (change) =>
      Promise.resolve({
        kind: "submit",
        request: { operationId: createBoundedOperationId("schedule.undo"), change, replay: true },
      }),
    submit,
    interpret: (receipt) => {
      if (receipt.kind === "date") {
        const { edit, replaced } = receipt;
        return {
          kind: "reversible",
          inverse: {
            kind: "date",
            edit: { ...edit, value: edit.before, before: edit.value },
            restores: replaced,
          },
        };
      }
      return receipt.commits.length === 0
        ? { kind: "noop" }
        : {
            kind: "reversible",
            inverse: { kind: "restore", snapshots: receipt.commits.map((commit) => commit.undo) },
          };
    },
  };
  const owner = timeline.bind({ adapter });
  const forgetOvertaken = () => {
    for (const entry of owner.retained())
      if (entry.state === "blocked" && entry.inverse !== undefined)
        owner.reconcile({
          entryId: entry.entryId,
          expectedInverse: entry.inverse,
          state: "superseded",
        });
  };

  const run = async (change: Change): Promise<UndoableChange | null> => {
    const operationId = createBoundedOperationId(`schedule.${change.kind}`);
    const shown = present(operationId, change);
    const handle = owner.execute({ operationId, change, replay: false });
    const result = await handle.result;
    if (presented.delete(operationId)) shown.withdraw();
    if (!handle.accepted && result.status === "rejected") reportRefusal(result.reason, false);
    if (result.status !== "committed") return null;
    const { entryId } = result;
    const undo = async () => {
      const { status } = await owner.request("undo", entryId).result;
      if (status === "noop")
        toast.info(
          getIntl().formatMessage({
            id: "schedule.runtime.undoLaterFirst",
            defaultMessage: "Undo what you did after this first.",
          }),
        );
      return status === "committed";
    };
    return {
      undo,
      tell: (title, more) => {
        const takeBack = {
          label: getIntl().formatMessage({
            id: "schedule.actions.undo",
            defaultMessage: "Undo",
          }),
          onClick: () => void undo(),
        };
        withdrawNotice();
        notice = toast.info(
          title,
          more ? { action: more, secondaryAction: takeBack } : { action: takeBack },
        );
      },
    };
  };
  return {
    change: (edits) => run({ kind: "schedules", edits }),
    changeDate: (edit) => run({ kind: "date", edit }),
    close: owner.close,
  };
};

/** Where a Page written on the calendar goes. */
export interface NewPageDestination {
  readonly dataSourceId: string | null;
  readonly viewId: string | null;
}

/** Text that reads as itself where Markdown is expected. */
const plainMarkdown = (text: string): string => text.replace(/[!-/:-@[-`{-~]/g, "\\$&");

/** Creates a Page at its time, drawn there from the start. Resolves to its id once it exists. */
export const createScheduledPage = async (
  client: QueryClient,
  {
    page,
    slot,
    placeBy,
    destination,
  }: {
    /** How the Page looks until Core names it. */
    readonly page: CalendarPage;
    readonly slot: ScheduleSlot;
    /** The Date Property that places Pages here, or `null` for their schedule. */
    readonly placeBy: string | null;
    readonly destination: NewPageDestination;
  },
): Promise<string | null> => {
  const value = placedValue(slot, null);
  const shown = presentEdits(client, [
    placeBy === null
      ? { kind: "schedule", pageId: page.page_id, change: { kind: "set", slot }, page }
      : { kind: "date", pageId: page.page_id, propertyId: placeBy, value, page },
  ]);
  try {
    const created = await applyScheduleIntent(createBoundedOperationId("schedule.create"), {
      kind: "create_page_from_text",
      title_markdown: plainMarkdown(page.title),
      markdown: "",
      destination: destination.dataSourceId
        ? {
            kind: "data_source",
            data_source_id: destination.dataSourceId,
            view_id: destination.viewId,
          }
        : { kind: "library" },
      ...(placeBy === null
        ? { schedule: { slot, zone: readerZone() } }
        : { values: [{ property_id: placeBy, value: dateValueText(value) }] }),
    });
    shown.committed(created.cursor);
    return created.value.createdPageId;
  } catch (error) {
    shown.withdraw();
    console.error("[schedule:create]", error);
    toast.danger(
      getIntl().formatMessage({
        id: "schedule.runtime.createFailed",
        defaultMessage: "Couldn’t create the Page. Try again.",
      }),
    );
    return null;
  }
};

let elsewhere: { readonly client: QueryClient; readonly history: ScheduleHistory } | null = null;

/** The timeline of schedules changed outside any surface that keeps one, such as Page detail. */
export const windowScheduleHistory = (client: QueryClient): ScheduleHistory => {
  if (elsewhere?.client !== client)
    elsewhere = {
      client,
      history: createScheduleHistory(client, createInteractionHistory({ scopeKey: "schedules" })),
    };
  return elsewhere.history;
};
