import {
  getIntl,
  type MessageDescriptor,
  defineMessage,
  defineMessages,
  type IntlShape,
} from "@/lib/i18n";
import type {
  Automation,
  AutomationAttention,
  AutomationFailure,
  AutomationMode,
  AutomationOccurrence,
  AutomationOccurrenceOutcome,
  AutomationProblemSummary,
} from "@/lib/types";
import {
  AUTOMATION_OUTCOME_LABELS,
  formatOccurrenceDetail,
  occurrenceIsLive,
  occurrenceIsUnread,
  occurrenceSessionId,
} from "./automation-history";
import {
  formatWorkbenchAutomationScheduleLabel,
  resolveWorkbenchAutomationScheduleConfig,
} from "@/components/workbench/workbench-automation-schedule";
import { formatAutomationScriptSchedule } from "@/lib/automation-display";

/** How each mode reads wherever an Automation shows it. */
export const AUTOMATION_MODE_LABELS: Readonly<Record<AutomationMode, MessageDescriptor>> = {
  dry_run: defineMessage({ id: "automations.automationModel.dryRun", defaultMessage: "Dry run" }),
  ask_first: defineMessage({
    id: "automations.automationModel.askFirst",
    defaultMessage: "Ask first",
  }),
  run: defineMessage({ id: "automations.automationModel.run", defaultMessage: "Run" }),
};

/** What a run is about: the Page it keeps up to date and the runbook it follows. */
export function formatStandingPages(
  { maintainedPageTitle, runbookTitle }: Pick<Automation, "maintainedPageTitle" | "runbookTitle">,
  intl: IntlShape,
): readonly string[] {
  return [
    maintainedPageTitle
      ? intl.formatMessage(
          {
            id: "automations.automationModel.maintains",
            defaultMessage: "Keeps {title} up to date",
          },
          { title: maintainedPageTitle },
        )
      : null,
    runbookTitle
      ? intl.formatMessage(
          { id: "automations.automationModel.follows", defaultMessage: "Follows {title}" },
          { title: runbookTitle },
        )
      : null,
  ].filter((text) => text !== null);
}

/** Which task states the Automations sidebar lists. */
export interface AutomationStatusFilter {
  readonly active: boolean;
  readonly paused: boolean;
}

export const ALL_AUTOMATION_STATUSES: AutomationStatusFilter = { active: true, paused: true };

/** One occurrence as a sidebar row beneath its Automation. */
export interface AutomationRunRowModel {
  readonly occurrenceId: string;
  /** The chat it reached; an occurrence that never started opens its Automation instead. */
  readonly sessionId: string | null;
  readonly outcome: AutomationOccurrenceOutcome;
  readonly title: string;
  /** When it fell due or was asked for, which tells runs of one Automation apart. */
  readonly at: number;
  readonly isRunning: boolean;
  readonly isUnread: boolean;
  /** Finished without asking for attention. */
  readonly isQuiet: boolean;
}

export interface AutomationRowModel {
  readonly automation: Automation;
  readonly title: string;
  readonly subtitle: string;
  readonly scheduleLabel: string;
  readonly isPaused: boolean;
  readonly isRunning: boolean;
  readonly hasUnreadRuns: boolean;
  /** Its configuration stops it from starting; the subtitle says why. */
  readonly cantRun: boolean;
  /** It failed and its Owner has an open Problem about it. */
  readonly problem: AutomationProblemSummary | null;
  /** Each due run waits in the Inbox for the user before it starts. */
  readonly asksFirst: boolean;
  /** A due run is waiting in the Inbox now. */
  readonly waitingInInbox: boolean;
  /** Cron tasks with runs open as a folder of their runs; Heartbeats open their chat. */
  readonly canExpand: boolean;
}

export function formatAutomationScheduleLabel(
  automation: Pick<Automation, "kind"> & {
    trigger:
      | { kind: "clock"; rrule: string }
      | { kind: "event" }
      | { kind: "script"; intervalMs: number };
  },
  intl = getIntl(),
): string {
  if (automation.trigger.kind === "event")
    return intl.formatMessage({
      id: "automations.automationModel.gitHubEvents",
      defaultMessage: "GitHub events",
    });
  if (automation.trigger.kind === "script")
    return formatAutomationScriptSchedule(automation.trigger.intervalMs, intl);
  const config = resolveWorkbenchAutomationScheduleConfig({
    rrule: automation.trigger.rrule,
    intervalStyle: automation.kind === "heartbeat" ? "heartbeat" : "default",
  });
  return formatWorkbenchAutomationScheduleLabel(config, intl);
}

/** When a clock falls due or a script next checks; event Automations have no next run. */
function automationNextRunAt(automation: Pick<Automation, "trigger">): number {
  const { trigger } = automation;
  if (trigger.kind === "clock") return trigger.nextRunAt ?? Number.POSITIVE_INFINITY;
  if (trigger.kind === "script") return trigger.nextCheckAt ?? Number.POSITIVE_INFINITY;
  return Number.POSITIVE_INFINITY;
}

/** The date part of a next run: Today, Tomorrow, or a short month and day. */
export function formatAutomationNextRunDate(
  nextRunAt: number,
  now: Date,
  timezone = Intl.DateTimeFormat().resolvedOptions().timeZone,
  intl = getIntl(),
): string {
  const nextRun = new Date(nextRunAt);
  const dateFormat = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: timezone,
  });
  const today = dateFormat.format(now);
  const nextDate = dateFormat.format(nextRun);
  if (nextDate === today)
    return intl.formatMessage({
      id: "automations.automationModel.today",
      defaultMessage: "Today",
    });
  const tomorrow = new Date(`${today}T12:00:00.000Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const tomorrowKey = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: "UTC",
  }).format(tomorrow);
  if (nextDate === tomorrowKey)
    return intl.formatMessage({
      id: "automations.automationModel.tomorrow",
      defaultMessage: "Tomorrow",
    });
  return new Intl.DateTimeFormat(intl.locale, {
    month: "short",
    day: "numeric",
    year: nextDate.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric",
    timeZone: timezone,
  }).format(nextRun);
}

export function formatAutomationSubtitle(
  automation: Automation,
  now: Date,
  intl = getIntl(),
): string {
  const scheduleLabel = formatAutomationScheduleLabel(automation, intl);
  if (automation.heldDecision)
    return intl.formatMessage(
      {
        id: "automations.automationModel.waitingInInboxValue",
        defaultMessage: "Waiting in Inbox · {value1}",
      },
      { value1: scheduleLabel },
    );
  if (automation.status === "PAUSED")
    return intl.formatMessage(
      { id: "automations.automationModel.pausedValue", defaultMessage: "Paused · {value1}" },
      { value1: scheduleLabel },
    );
  const { trigger } = automation;
  // Only a clock has a due date worth naming; a script checks on its interval.
  if (trigger.kind !== "clock" || trigger.nextRunAt === null || !Number.isFinite(trigger.nextRunAt))
    return scheduleLabel;
  return `${formatAutomationNextRunDate(trigger.nextRunAt, now, trigger.timezone, intl)} · ${scheduleLabel}`;
}

/** What the Automations page answers after a task's instructions. */
export function formatAutomationConfirmation(
  automation: Pick<Automation, "status" | "trigger" | "mode" | "heldDecision">,
  intl = getIntl(),
): string {
  const { trigger } = automation;
  if (automation.heldDecision)
    return intl.formatMessage({
      id: "automations.automationModel.aDecisionFromThisAutomation",
      defaultMessage: "A decision from this automation is waiting in the Inbox.",
    });
  if (automation.status !== "ACTIVE" || trigger.kind !== "clock" || trigger.nextRunAt === null) {
    return automation.status === "PAUSED"
      ? intl.formatMessage({
          id: "automations.automationModel.thisAutomationIsPaused",
          defaultMessage: "This automation is paused.",
        })
      : intl.formatMessage({
          id: "automations.automationModel.thisAutomationIsSaved",
          defaultMessage: "This automation is saved.",
        });
  }
  const nextRun = new Intl.DateTimeFormat(intl.locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
    timeZone: trigger.timezone,
  }).format(new Date(trigger.nextRunAt));
  if (automation.mode === "dry_run")
    return intl.formatMessage(
      {
        id: "automations.automationModel.nextDryRunValue",
        defaultMessage: "Next dry run: {value1}.",
      },
      { value1: nextRun },
    );
  return automation.mode === "ask_first"
    ? intl.formatMessage(
        {
          id: "automations.automationModel.nextDecisionValueItWill",
          defaultMessage: "Next decision: {value1}. It will wait in the Inbox.",
        },
        { value1: nextRun },
      )
    : intl.formatMessage(
        { id: "automations.automationModel.nextRunValue", defaultMessage: "Next run: {value1}." },
        { value1: nextRun },
      );
}

/** A reply names the task it is about, so the Agent can read or update that task. */
export function buildAutomationReplyPrompt(
  automation: Pick<Automation, "id" | "name">,
  message: string,
): string {
  return `${message.trim()}\n\n(About my automation “${automation.name}”, id \`${automation.id}\`.)`;
}

const DERIVED_NAME_MAX_LENGTH = 60;

/** A task created without a name takes the opening words of its instructions. */
export function deriveAutomationName(prompt: string): string {
  const firstLine = prompt
    .split(/\r?\n/u)
    .map((line) => line.trim().replaceAll(/\s+/gu, " "))
    .find((line) => line.length > 0);
  if (!firstLine) return "";
  if (firstLine.length <= DERIVED_NAME_MAX_LENGTH) return firstLine.replace(/[.。]$/u, "");
  const clipped = firstLine.slice(0, DERIVED_NAME_MAX_LENGTH);
  const wordBoundary = clipped.lastIndexOf(" ");
  const words =
    wordBoundary > DERIVED_NAME_MAX_LENGTH / 2 ? clipped.slice(0, wordBoundary) : clipped;
  return `${words.replace(/[\s,;:.-]+$/u, "")}…`;
}

/** What a sidebar run row says: its report when it has one, else what became of it. */
export function formatAutomationRunTitle(
  occurrence: AutomationOccurrence,
  intl: IntlShape = getIntl(),
): string {
  if (occurrence.outcome === "reported") {
    const summary = formatOccurrenceDetail(occurrence, { intl });
    if (summary) return summary;
  }
  if (occurrence.outcome === "waiting")
    return intl.formatMessage({
      id: "automations.automationModel.waitingInInbox",
      defaultMessage: "Waiting in Inbox",
    });
  return intl.formatMessage(AUTOMATION_OUTCOME_LABELS[occurrence.outcome]);
}

/** The unread runs whose chat is `sessionId`: one for a cron run, every unseen beat of a heartbeat. */
export function unreadRunIdsForSession(
  attention: readonly AutomationAttention[],
  sessionId: string,
): string[] {
  return attention.flatMap((item) =>
    item.unreadRuns.filter((run) => run.sessionId === sessionId).map((run) => run.runId),
  );
}

export function buildAutomationRunRows(
  occurrences: readonly AutomationOccurrence[],
  intl: IntlShape = getIntl(),
): AutomationRunRowModel[] {
  return occurrences.map((occurrence) => {
    const sessionId = occurrenceSessionId(occurrence);
    return {
      occurrenceId: occurrence.id,
      sessionId,
      outcome: occurrence.outcome,
      title: formatAutomationRunTitle(occurrence, intl),
      at: occurrence.occurredAt,
      isRunning: occurrenceIsLive(occurrence),
      isUnread: occurrenceIsUnread(occurrence),
      isQuiet: QUIET_OUTCOMES.has(occurrence.outcome),
    };
  });
}

/** Outcomes that asked for nothing, which read dimmed. */
const QUIET_OUTCOMES: ReadonlySet<AutomationOccurrenceOutcome> = new Set([
  "quiet",
  "stopped",
  "skipped",
  "withdrawn",
  "not_matched",
  "dry_run",
]);

/** The few words a sidebar row has for why its Automation can't start. */
const CANT_RUN_REASONS = defineMessages({
  model: { id: "automations.automationModel.cantRunModel", defaultMessage: "model off" },
  modelGone: {
    id: "automations.automationModel.cantRunModelGone",
    defaultMessage: "model unavailable",
  },
  agent: { id: "automations.automationModel.cantRunAgent", defaultMessage: "Agent unavailable" },
  folder: { id: "automations.automationModel.cantRunFolder", defaultMessage: "folder missing" },
  project: {
    id: "automations.automationModel.cantRunProject",
    defaultMessage: "Project unavailable",
  },
  runbook: { id: "automations.automationModel.cantRunRunbook", defaultMessage: "runbook deleted" },
  maintainedPage: {
    id: "automations.automationModel.cantRunMaintainedPage",
    defaultMessage: "maintained Page deleted",
  },
  chat: { id: "automations.automationModel.cantRunChat", defaultMessage: "chat unavailable" },
  owner: { id: "automations.automationModel.cantRunOwner", defaultMessage: "owner left" },
  other: { id: "automations.automationModel.cantRunOther", defaultMessage: "needs a fix" },
});

function cantRunReason(failure: AutomationFailure): MessageDescriptor {
  switch (failure.code) {
    case "model_off":
      return CANT_RUN_REASONS.model;
    case "model_unavailable":
      return CANT_RUN_REASONS.modelGone;
    case "agent_unavailable":
      return CANT_RUN_REASONS.agent;
    case "no_folder":
    case "folder_missing":
      return CANT_RUN_REASONS.folder;
    case "project_unavailable":
      return CANT_RUN_REASONS.project;
    case "runbook_missing":
      return CANT_RUN_REASONS.runbook;
    case "maintained_page_missing":
      return CANT_RUN_REASONS.maintainedPage;
    case "chat_unavailable":
    case "chat_agent_mismatch":
      return CANT_RUN_REASONS.chat;
    case "owner_unavailable":
      return CANT_RUN_REASONS.owner;
    default:
      return CANT_RUN_REASONS.other;
  }
}

/** `Can't run · model off`, for an active Automation whose next run would not start. */
export function formatAutomationCantRun(failure: AutomationFailure, intl: IntlShape = getIntl()) {
  return intl.formatMessage(
    { id: "automations.automationModel.cantRunValue", defaultMessage: "Can’t run · {reason}" },
    { reason: intl.formatMessage(cantRunReason(failure)) },
  );
}

function compareAutomations(left: Automation, right: Automation) {
  const leftPaused = left.status === "PAUSED";
  const rightPaused = right.status === "PAUSED";
  if (leftPaused !== rightPaused) return leftPaused ? 1 : -1;
  const leftNextRun = leftPaused ? Number.POSITIVE_INFINITY : automationNextRunAt(left);
  const rightNextRun = rightPaused ? Number.POSITIVE_INFINITY : automationNextRunAt(right);
  if (leftNextRun !== rightNextRun) return leftNextRun - rightNextRun;
  return left.name.localeCompare(right.name);
}

/**
 * Sidebar rows: active tasks by next run, then paused tasks, each filtered by status and by a
 * case-insensitive name query.
 */
export function buildAutomationRows({
  automations,
  attention,
  filter = ALL_AUTOMATION_STATUSES,
  query = "",
  now,
  intl = getIntl(),
}: {
  readonly automations: readonly Automation[];
  readonly attention: readonly AutomationAttention[];
  readonly filter?: AutomationStatusFilter;
  readonly query?: string;
  readonly now: Date;
  readonly intl?: IntlShape;
}): AutomationRowModel[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const attentionById = new Map(attention.map((item) => [item.automationId, item]));
  return automations
    .filter((automation) => automation.status !== "DELETED")
    .filter((automation) => (automation.status === "PAUSED" ? filter.paused : filter.active))
    .filter(
      (automation) =>
        normalizedQuery === "" || automation.name.toLocaleLowerCase().includes(normalizedQuery),
    )
    .toSorted(compareAutomations)
    .map((automation) => {
      const state = attentionById.get(automation.id);
      const cantRun = automation.status === "ACTIVE" ? automation.readiness : null;
      const isRunning = state?.running ?? false;
      return {
        automation,
        title:
          automation.name.trim() ||
          intl.formatMessage({
            id: "automations.automationModel.untitledAutomation",
            defaultMessage: "Untitled automation",
          }),
        subtitle: cantRun
          ? formatAutomationCantRun(cantRun, intl)
          : formatAutomationSubtitle(automation, now, intl),
        cantRun: cantRun !== null,
        scheduleLabel: formatAutomationScheduleLabel(automation, intl),
        isPaused: automation.status === "PAUSED",
        isRunning,
        hasUnreadRuns: (state?.unreadRuns.length ?? 0) > 0,
        problem: state?.problem ?? null,
        asksFirst: automation.mode === "ask_first",
        waitingInInbox: automation.heldDecision !== null,
        canExpand:
          automation.kind === "cron" &&
          (automation.lastRunAt !== null ||
            automation.heldDecision !== null ||
            isRunning ||
            state?.problem != null),
      };
    });
}
