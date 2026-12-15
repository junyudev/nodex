import {
  defineMessages,
  getIntl,
  messageTable,
  type IntlShape,
  type MessageDescriptor,
} from "@/lib/i18n";
import type {
  AutomationOccurrence,
  AutomationOccurrenceOutcome,
  AutomationTriggerKind,
} from "@/lib/types";
import { formatAutomationFailure } from "../../../shared/automation-failure";

/** How each way an occurrence began reads in its history. */
export const AUTOMATION_TRIGGER_LABELS: Record<AutomationTriggerKind, MessageDescriptor> =
  defineMessages({
    schedule: { id: "automations.automationHistory.triggerSchedule", defaultMessage: "Scheduled" },
    manual: { id: "automations.automationHistory.triggerManual", defaultMessage: "Run now" },
    inbox: { id: "automations.automationHistory.triggerInbox", defaultMessage: "From Inbox" },
    event: { id: "automations.automationHistory.triggerEvent", defaultMessage: "GitHub" },
    script: { id: "automations.automationHistory.triggerScript", defaultMessage: "Script" },
  });

const RECORD_LABEL_CHARS = 80;
const RECORD_ID_CHARS = 16;

const truncated = (text: string, maximum: number) => {
  const characters = Array.from(text);
  return characters.length > maximum ? `${characters.slice(0, maximum - 1).join("")}…` : text;
};

/** The record a script-triggered occurrence began with: its title, or else its id. */
export function occurrenceRecordLabel(occurrence: AutomationOccurrence): string | null {
  const { record } = occurrence;
  if (!record) return null;
  const title = record.title?.trim();
  return title ? truncated(title, RECORD_LABEL_CHARS) : truncated(record.id, RECORD_ID_CHARS);
}

/** What became of an occurrence, as one or two words. */
export const AUTOMATION_OUTCOME_LABELS: Record<AutomationOccurrenceOutcome, MessageDescriptor> =
  defineMessages({
    waiting: { id: "automations.automationHistory.outcomeWaiting", defaultMessage: "Waiting" },
    starting: { id: "automations.automationHistory.outcomeStarting", defaultMessage: "Starting" },
    running: { id: "automations.automationHistory.outcomeRunning", defaultMessage: "Running" },
    reported: { id: "automations.automationHistory.outcomeReported", defaultMessage: "Reported" },
    quiet: { id: "automations.automationHistory.outcomeQuiet", defaultMessage: "Quiet" },
    stopped: { id: "automations.automationHistory.outcomeStopped", defaultMessage: "Stopped" },
    did_not_start: {
      id: "automations.automationHistory.outcomeDidNotStart",
      defaultMessage: "Didn’t start",
    },
    failed: { id: "automations.automationHistory.outcomeFailed", defaultMessage: "Failed" },
    skipped: { id: "automations.automationHistory.outcomeSkipped", defaultMessage: "Skipped" },
    withdrawn: {
      id: "automations.automationHistory.outcomeWithdrawn",
      defaultMessage: "Withdrawn",
    },
    matched: { id: "automations.automationHistory.outcomeMatched", defaultMessage: "Matched" },
    not_matched: {
      id: "automations.automationHistory.outcomeNotMatched",
      defaultMessage: "Not matched",
    },
    dry_run: { id: "automations.automationHistory.outcomeDryRun", defaultMessage: "Dry run" },
  });

const DETAILS = messageTable(
  defineMessages({
    waitingInInbox: {
      id: "automations.automationHistory.waitingInInbox",
      defaultMessage: "Waiting for you in the Inbox",
    },
    preparing: {
      id: "automations.automationHistory.preparing",
      defaultMessage: "Preparing its chat…",
    },
    nothingToReport: {
      id: "automations.automationHistory.nothingToReport",
      defaultMessage: "Nothing to report",
    },
    stoppedByYou: {
      id: "automations.automationHistory.stoppedByYou",
      defaultMessage: "Stopped before it finished",
    },
    wouldHaveStarted: {
      id: "automations.automationHistory.wouldHaveStarted",
      defaultMessage: "Would have started a chat",
    },
    withdrawn: {
      id: "automations.automationHistory.withdrawnDetail",
      defaultMessage: "Withdrawn before it ran",
    },
    skipped: {
      id: "automations.automationHistory.skippedDetail",
      defaultMessage: "Skipped this time",
    },
    caughtUp: {
      id: "automations.automationHistory.caughtUp",
      defaultMessage: "Caught up: Nodex wasn’t running at {time}",
    },
    duration: {
      id: "automations.automationHistory.duration",
      defaultMessage: "{minutes, plural, =0 {under a minute} one {# minute} other {# minutes}}",
    },
    quietFold: {
      id: "automations.automationHistory.quietFold",
      defaultMessage: "{count, plural, other {# quiet runs}}",
    },
    notMatchedFold: {
      id: "automations.automationHistory.notMatchedFold",
      defaultMessage: "{count, plural, other {# events didn’t match}}",
    },
  }),
);

/** Outcomes that ask for nothing, so a streak of them folds into one row. */
const FOLDABLE: ReadonlySet<AutomationOccurrenceOutcome> = new Set(["quiet", "not_matched"]);
/** A streak shorter than this stays as separate rows. */
const FOLD_MIN = 3;

export type AutomationHistoryEntry =
  | { readonly kind: "occurrence"; readonly occurrence: AutomationOccurrence }
  | {
      readonly kind: "fold";
      readonly outcome: "quiet" | "not_matched";
      /** Newest first, as the history reads. */
      readonly occurrences: readonly AutomationOccurrence[];
    };

/**
 * History rows, newest first. Streaks of quiet runs or unmatched events collapse into one row,
 * except the newest occurrence, which always shows on its own so the latest result is visible.
 */
export function foldAutomationHistory(
  occurrences: readonly AutomationOccurrence[],
): AutomationHistoryEntry[] {
  const entries: AutomationHistoryEntry[] = [];
  let index = 0;
  while (index < occurrences.length) {
    const occurrence = occurrences[index]!;
    const outcome = occurrence.outcome;
    let end = index + 1;
    if (index > 0 && FOLDABLE.has(outcome)) {
      while (end < occurrences.length && occurrences[end]!.outcome === outcome) end += 1;
    }
    if (end - index >= FOLD_MIN) {
      entries.push({
        kind: "fold",
        outcome: outcome as "quiet" | "not_matched",
        occurrences: occurrences.slice(index, end),
      });
    } else {
      for (const item of occurrences.slice(index, end))
        entries.push({ kind: "occurrence", occurrence: item });
    }
    index = end;
  }
  return entries;
}

export type AutomationHistoryFilter = "all" | "reported" | "failed";

export const isFailedOutcome = (outcome: AutomationOccurrenceOutcome) =>
  outcome === "did_not_start" || outcome === "failed";

export function filterAutomationHistory(
  occurrences: readonly AutomationOccurrence[],
  filter: AutomationHistoryFilter,
): readonly AutomationOccurrence[] {
  if (filter === "all") return occurrences;
  return occurrences.filter((occurrence) =>
    filter === "failed" ? isFailedOutcome(occurrence.outcome) : occurrence.outcome === "reported",
  );
}

/** The chat to open for an occurrence: its first run that reached one. */
export const occurrenceSessionId = (occurrence: AutomationOccurrence): string | null =>
  occurrence.runs.find((run) => run.sessionId !== null)?.sessionId ?? null;

export const occurrenceIsUnread = (occurrence: AutomationOccurrence): boolean =>
  occurrence.runs.some((run) => run.state === "reported" && run.readAt === null);

export const occurrenceIsLive = (occurrence: AutomationOccurrence): boolean =>
  occurrence.outcome === "starting" || occurrence.outcome === "running";

/** A scheduled occurrence Nodex only noticed well after it fell due, because it wasn't running. */
const CAUGHT_UP_AFTER_MS = 10 * 60_000;
export const occurrenceCaughtUp = (occurrence: AutomationOccurrence): boolean =>
  occurrence.trigger === "schedule" &&
  occurrence.createdAt - occurrence.occurredAt > CAUGHT_UP_AFTER_MS;

function durationText(occurrence: AutomationOccurrence, intl: IntlShape): string | null {
  const started = occurrence.runs[0]?.createdAt ?? null;
  const settled = occurrence.settledAt;
  if (started === null || settled === null || settled < started) return null;
  return intl.formatMessage(DETAILS.duration, {
    minutes: Math.floor((settled - started) / 60_000),
  });
}

/**
 * The one line beside an occurrence's outcome: the script record it began with, then why it
 * failed, what it reported, or what it did. `timezone` is the Automation's own, for the time a
 * caught-up run fell due.
 */
export function formatOccurrenceDetail(
  occurrence: AutomationOccurrence,
  options: { readonly timezone?: string; readonly intl?: IntlShape } = {},
): string {
  const record = occurrenceRecordLabel(occurrence);
  const outcome = formatOutcomeDetail(occurrence, options);
  return record ? [record, outcome].filter(Boolean).join(" · ") : outcome;
}

function formatOutcomeDetail(
  occurrence: AutomationOccurrence,
  options: { readonly timezone?: string; readonly intl?: IntlShape },
): string {
  const intl = options.intl ?? getIntl();
  const failure = occurrence.failure;
  switch (occurrence.outcome) {
    case "did_not_start":
    case "failed":
      return failure
        ? formatAutomationFailure(intl, failure)
        : intl.formatMessage(AUTOMATION_OUTCOME_LABELS.failed);
    case "skipped":
      return failure ? formatAutomationFailure(intl, failure) : intl.formatMessage(DETAILS.skipped);
    case "reported": {
      const summary = occurrence.runs.find((run) => run.summary?.trim())?.summary ?? null;
      return summary ? firstLine(summary) : intl.formatMessage(AUTOMATION_OUTCOME_LABELS.reported);
    }
    case "quiet": {
      const parts = [
        occurrenceCaughtUp(occurrence)
          ? intl.formatMessage(DETAILS.caughtUp, {
              time: intl.formatTime(occurrence.occurredAt, {
                hour: "numeric",
                minute: "2-digit",
                timeZone: options.timezone,
              }),
            })
          : intl.formatMessage(DETAILS.nothingToReport),
        durationText(occurrence, intl),
      ];
      return parts.filter(Boolean).join(" · ");
    }
    case "waiting":
      return intl.formatMessage(DETAILS.waitingInInbox);
    case "starting":
      return intl.formatMessage(DETAILS.preparing);
    case "running":
      return durationText({ ...occurrence, settledAt: Date.now() }, intl) ?? "";
    case "stopped":
      return intl.formatMessage(DETAILS.stoppedByYou);
    case "withdrawn":
      return intl.formatMessage(DETAILS.withdrawn);
    case "matched":
    case "not_matched":
      return (
        occurrence.reason?.trim() ||
        intl.formatMessage(AUTOMATION_OUTCOME_LABELS[occurrence.outcome])
      );
    case "dry_run":
      return occurrence.reason?.trim() || intl.formatMessage(DETAILS.wouldHaveStarted);
  }
}

export function formatFoldLabel(
  entry: Extract<AutomationHistoryEntry, { kind: "fold" }>,
  intl: IntlShape = getIntl(),
): string {
  return intl.formatMessage(
    entry.outcome === "quiet" ? DETAILS.quietFold : DETAILS.notMatchedFold,
    {
      count: entry.occurrences.length,
    },
  );
}

function firstLine(text: string): string {
  return (
    text
      .split(/\r?\n/u)
      .map((line) => line.replace(/^[#>*\-\s]+/u, "").trim())
      .find(Boolean) ?? ""
  );
}
