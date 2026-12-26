import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useMemo } from "react";
import { getIntl } from "@/lib/i18n";
import type {
  CalendarPage,
  PageScheduleChange,
  ScheduleScope,
  ScheduleSlot,
} from "../../../shared/page-schedule";
import { windowScheduleHistory, type DateEdit, type ScheduleHistory } from "./schedule-history";

/** One occurrence as a person sees it, wherever they see it. */
export interface OccurrenceTarget {
  readonly pageId: string;
  readonly key: string;
  readonly slot: ScheduleSlot;
  readonly repeating: boolean;
}

/**
 * What people do to schedules. Changing an occurrence of a repeat changes that one, and the
 * notice offers to make it the pattern from there on; nothing asks before it acts.
 */
export const createScheduleActions = (history: ScheduleHistory) => {
  const apply = (pageId: string, change: PageScheduleChange, page?: CalendarPage) =>
    history.change([{ kind: "schedule", pageId, change, ...(page ? { page } : {}) }]);

  /** Applies a change to one occurrence, then offers the same change for every later one. */
  const applyToOne = async (
    target: OccurrenceTarget,
    change: (scope: ScheduleScope) => PageScheduleChange,
    title: string,
  ): Promise<void> => {
    const done = await apply(target.pageId, change("one"));
    if (!done || !target.repeating) return;
    done.tell(title, {
      label: getIntl().formatMessage({
        id: "schedule.actions.everyLater",
        defaultMessage: "Every one after too",
      }),
      onClick: () => {
        void (async () => {
          if (await done.undo()) await apply(target.pageId, change("following"));
        })();
      },
    });
  };

  return {
    apply,

    move: (target: OccurrenceTarget, slot: ScheduleSlot): Promise<void> =>
      applyToOne(
        target,
        (scope) => ({ kind: "move_occurrence", key: target.key, slot, scope }),
        getIntl().formatMessage({
          id: "schedule.actions.movedOne",
          defaultMessage: "Only this one was changed",
        }),
      ),

    /** Skips an occurrence a repeat makes, or takes a placed one off the calendar. */
    remove: async (target: OccurrenceTarget): Promise<void> => {
      if (target.repeating) {
        await applyToOne(
          target,
          (scope) => ({ kind: "remove_occurrence", key: target.key, scope }),
          getIntl().formatMessage({
            id: "schedule.actions.skippedOne",
            defaultMessage: "Only this one was skipped",
          }),
        );
        return;
      }
      const done = await apply(target.pageId, { kind: "remove_occurrence", key: target.key });
      done?.tell(
        getIntl().formatMessage({
          id: "schedule.actions.unscheduled",
          defaultMessage: "Taken off the calendar",
        }),
      );
    },

    setDone: (target: Pick<OccurrenceTarget, "pageId" | "key">, done: boolean) =>
      apply(target.pageId, { kind: "set_occurrence_done", key: target.key, done }),

    /** Gives a Page its place, or one more when `another` is asked for. */
    place: (page: CalendarPage, slot: ScheduleSlot, another = false) =>
      apply(page.page_id, another ? { kind: "add_occurrence", slot } : { kind: "set", slot }, page),

    /** Writes the Date Property a calendar shows, such as a due date. */
    changeDate: (edit: Omit<DateEdit, "kind">) => history.changeDate({ kind: "date", ...edit }),

    /** Makes suggested times part of the plan, or drops them, as one step to take back. */
    answer: async (
      suggestions: readonly Pick<OccurrenceTarget, "pageId" | "key">[],
      accepted: boolean,
    ): Promise<void> => {
      const done = await history.change(
        suggestions.map(({ pageId, key }) => ({
          kind: "schedule",
          pageId,
          change: { kind: accepted ? "accept_proposal" : "remove_occurrence", key },
        })),
      );
      if (accepted) return;
      done?.tell(
        getIntl().formatMessage(
          {
            id: "schedule.actions.declined",
            defaultMessage:
              "{count, plural, one {Suggestion declined} other {Suggestions declined}}",
          },
          { count: suggestions.length },
        ),
      );
    },

    clear: async (pageId: string): Promise<void> => {
      const done = await apply(pageId, { kind: "clear" });
      done?.tell(
        getIntl().formatMessage({
          id: "schedule.actions.cleared",
          defaultMessage: "Schedule cleared",
        }),
      );
    },
  };
};

export type ScheduleActions = ReturnType<typeof createScheduleActions>;

/** The timeline of the surface people are on. Without one, changes keep the window's own. */
export const ScheduleHistoryContext = createContext<ScheduleHistory | null>(null);

export function useScheduleActions(): ScheduleActions {
  const client = useQueryClient();
  const history = useContext(ScheduleHistoryContext);
  return useMemo(
    () => createScheduleActions(history ?? windowScheduleHistory(client)),
    [client, history],
  );
}
