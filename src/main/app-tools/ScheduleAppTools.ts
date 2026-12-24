import * as Effect from "effect/Effect";
import { writtenSlot } from "../../shared/date-value";
import type { NodexAgentTurnContext } from "../../shared/nodex-agent-authority";
import { withPageUrl } from "../../shared/nodex-app-tools/reference-urls";
import {
  MAX_CALENDAR_DAYS,
  readCalendarSchema,
  schedulePagesSchema,
  type SchedulePagesInput,
} from "../../shared/nodex-app-tools/schedule-schema";
import {
  dayNumber,
  scheduleValue,
  type Calendar,
  type CalendarPage,
  type CalendarScope,
  type CalendarSources,
  type PageSchedule,
  type PageScheduleChange,
  type UnscheduledPages,
} from "../../shared/page-schedule";
import { CodexTurnAuthority } from "../codex-application/CodexTurnAuthority";
import { toCoreAgentTurnProvenance } from "../core-client/core-agent-execution-authorization";
import { CoreModuleResponseError } from "../core-client/core-client";
import { CoreAuthority } from "../core-runtime/CoreAuthority";
import { CoreModules } from "../core-runtime/CoreModules";
import { captureAppToolAuthority, type AppToolCaller } from "./AppToolCaller";
import type { AppToolInvocation } from "./AppToolInvocationInbox";
import { make as makeAppToolOperation } from "./AppToolOperation";
import { parseAppToolArguments, toolFailure, toolSuccess } from "./app-tool-result";

type Item = SchedulePagesInput["pages"][number];

/** What one Page's request asks of its schedule, or why it makes no sense. */
export const scheduleChanges = (
  mode: SchedulePagesInput["mode"],
  { times = [], occurrenceKey, note, repeat, reminders }: Item,
): readonly PageScheduleChange[] | string => {
  const [first, ...rest] = times.map(writtenSlot);
  if (mode === "clear") {
    if (first) return "clear takes no times";
    return [occurrenceKey ? { kind: "remove_occurrence", key: occurrenceKey } : { kind: "clear" }];
  }
  if (!first) return `${mode} needs times`;
  if (mode === "suggest") {
    if (occurrenceKey || repeat || reminders)
      return "suggest takes times and a note; the person decides the rest";
    return [{ kind: "propose", slots: [first, ...rest], ...(note ? { note } : {}) }];
  }
  if (occurrenceKey) {
    if (rest.length > 0 || repeat) return "An occurrence moves to one time and does not repeat";
    return [{ kind: "move_occurrence", key: occurrenceKey, slot: first }];
  }
  if (repeat && rest.length > 0) return "repeat takes one time";
  return [
    {
      kind: "set",
      slot: first,
      ...(repeat ? { repeat: { ...repeat, interval: repeat.interval ?? 1 } } : {}),
    },
    ...rest.map((slot): PageScheduleChange => ({ kind: "add_occurrence", slot })),
    ...(reminders ? [{ kind: "set_reminders" as const, reminders }] : []),
  ];
};

const pageFacts = (page: CalendarPage) =>
  withPageUrl({
    pageId: page.page_id,
    title: page.title,
    ...(page.page_key ? { pageKey: page.page_key } : {}),
    ...(page.database_name ? { database: page.database_name } : {}),
    ...(page.status ? { status: page.status } : {}),
    ...(page.priority ? { priority: page.priority } : {}),
    ...(page.estimate ? { estimate: page.estimate } : {}),
    ...(page.due_date ? { dueDate: page.due_date } : {}),
    ...(page.assignee ? { assignee: page.assignee } : {}),
    ...(page.auto_start ? { startsAutomatically: true } : {}),
  });

const calendarFacts = (calendar: Calendar, sources: CalendarSources) => {
  const names = new Map(sources.subscriptions.map((item) => [item.subscription_id, item.name]));
  return {
    entries: calendar.entries.map(({ page_id, slot, placement }) => ({
      pageId: page_id,
      when: scheduleValue(slot),
      ...(placement.kind === "property"
        ? { dateProperty: placement.property_id }
        : {
            occurrenceKey: placement.key,
            ...(placement.repeating ? { repeating: true } : {}),
            ...(placement.done ? { done: true } : {}),
            ...(placement.proposal
              ? {
                  suggested: true,
                  ...(placement.proposal.note ? { note: placement.proposal.note } : {}),
                }
              : {}),
          }),
    })),
    events: calendar.events.map((event) => ({
      title: event.title,
      when: scheduleValue(event.slot),
      calendar: names.get(event.subscription_id) ?? null,
      ...(event.location ? { location: event.location } : {}),
    })),
    truncated: calendar.truncated,
  };
};

const unscheduledFacts = ({ items, total }: UnscheduledPages) => ({
  unscheduled: items.map(({ page, missed }) => ({
    ...pageFacts(page),
    ...(missed ? { missed: scheduleValue(missed.slot) } : {}),
  })),
  unscheduledTotal: total,
});

const scheduleFacts = ({ occurrences, repeat, reminders }: PageSchedule) => ({
  times: occurrences
    .filter(({ done }) => !done)
    .map(({ key, slot, proposal }) => ({
      when: scheduleValue(slot),
      occurrenceKey: key,
      ...(proposal ? { suggested: true } : {}),
    })),
  ...(repeat ? { repeat } : {}),
  ...(reminders.length > 0 ? { reminders } : {}),
});

const failed = (error: { readonly cause?: unknown }) =>
  error.cause instanceof CoreModuleResponseError
    ? toolFailure(error.cause.coreError.code, error.cause.coreError.message)
    : toolFailure("calendar_unavailable", "The calendar could not be reached");

/** Reads the calendar a person sees, and plans on it in the name of the calling Agent. */
export const makeWithCapture = (
  captureCaller: (caller: AppToolCaller) => Effect.Effect<NodexAgentTurnContext | null>,
) =>
  Effect.gen(function* () {
    const admitOperation = yield* makeAppToolOperation;
    const identity = yield* CoreAuthority;
    const core = yield* CoreModules;
    const hostZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

    const read = Effect.fn("ScheduleAppTools.read")(function* (input: AppToolInvocation) {
      const parsed = parseAppToolArguments(readCalendarSchema, input.arguments);
      if (!parsed.success) return parsed.result;
      const { firstDay, lastDay, viewId, everyone = false, unscheduled = false } = parsed.data;
      const days = dayNumber(lastDay) - dayNumber(firstDay) + 1;
      if (!(days >= 1 && days <= MAX_CALENDAR_DAYS))
        return toolFailure("invalid_period", `Read 1 to ${MAX_CALENDAR_DAYS} days at a time`);
      const zone = parsed.data.timeZone ?? hostZone();
      const scope: CalendarScope = viewId
        ? { kind: "view", view_id: viewId }
        : { kind: "library", assigned_to_me: !everyone };
      return yield* Effect.all(
        [
          core.library.read({
            kind: "calendar",
            scope,
            first_day: firstDay,
            last_day: lastDay,
            zone,
          }),
          core.library.read({ kind: "calendar_sources" }),
          unscheduled
            ? core.library.read({ kind: "unscheduled_pages", scope, zone })
            : Effect.succeed(null),
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Effect.map(([planned, sources, waiting]) => {
          if (!input.caller.isActive()) return toolFailure("call_withdrawn");
          if (
            planned.value.kind !== "calendar" ||
            sources.value.kind !== "calendar_sources" ||
            (waiting !== null && waiting.value.kind !== "unscheduled_pages")
          )
            return toolFailure("calendar_unavailable");
          const calendar = planned.value.value;
          return toolSuccess({
            timeZone: calendar.zone,
            now: new Date().toISOString(),
            firstDay: calendar.first_day,
            lastDay: calendar.last_day,
            pages: calendar.pages.map(pageFacts),
            ...calendarFacts(calendar, sources.value.value),
            ...(waiting?.value.kind === "unscheduled_pages"
              ? unscheduledFacts(waiting.value.value)
              : {}),
          });
        }),
        Effect.catch((error) => Effect.succeed(failed(error))),
      );
    });

    const schedule = Effect.fn("ScheduleAppTools.schedule")(function* (
      input: AppToolInvocation,
      authority: NodexAgentTurnContext,
    ) {
      const parsed = parseAppToolArguments(schedulePagesSchema, input.arguments);
      if (!parsed.success) return parsed.result;
      const { mode, pages, timeZone } = parsed.data;
      const edits: { page_id: string; change: PageScheduleChange }[] = [];
      for (const [index, page] of pages.entries()) {
        const changes = scheduleChanges(mode, page);
        if (typeof changes === "string")
          return toolFailure("invalid_arguments", changes, { path: ["pages", index] });
        edits.push(...changes.map((change) => ({ page_id: page.pageId, change })));
      }
      const { profileId } = identity.identity;
      const operation = yield* admitOperation(input, authority, profileId, parsed.data);
      if (!operation.success) return operation.result;
      const { operationId } = operation;
      return yield* core.library
        .apply({
          operationId,
          intent: {
            kind: "change_page_schedules",
            zone: timeZone ?? hostZone(),
            edits,
            provenance: toCoreAgentTurnProvenance(profileId, authority),
          },
        })
        .pipe(
          Effect.map(({ outcome }) =>
            toolSuccess({
              operationId,
              pages: (outcome.page_schedules ?? []).map((commit) =>
                withPageUrl({
                  pageId: commit.page_id,
                  ...(commit.schedule ? scheduleFacts(commit.schedule) : { times: [] }),
                }),
              ),
            }),
          ),
          Effect.catch((error) => Effect.succeed(failed(error))),
        );
    });

    return Effect.fn("ScheduleAppTools.execute")(function* (input: AppToolInvocation) {
      const authority = yield* captureCaller(input.caller);
      if (!input.caller.isActive()) return toolFailure("call_withdrawn");
      if (!authority) return toolFailure("authority_unavailable");
      return yield* input.name === "read_calendar" ? read(input) : schedule(input, authority);
    });
  });

export const make = Effect.gen(function* () {
  const turns = yield* CodexTurnAuthority;
  return yield* makeWithCapture((caller) => captureAppToolAuthority(caller, turns));
});
