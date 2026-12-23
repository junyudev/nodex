import { defineMessages, type IntlShape, type MessageDescriptor } from "@/lib/i18n";
import { buildPageDeepLink } from "@/lib/page-deeplink";
import type { Automation, AutomationAttention, AutomationOccurrence } from "@/lib/types";

/** What a Page is to an Automation: what its runs keep up to date, or the instructions they follow. */
export type PageAutomationRole = "maintained" | "runbook";

export interface PageAutomationTarget {
  readonly pageId: string;
  readonly title: string;
  /** The Project the Page belongs to, where a new Automation or chat starts. */
  readonly projectId: string | null;
}

export interface PageAutomation {
  readonly automation: Automation;
  readonly role: PageAutomationRole;
}

/** The Automations a Page is part of. One that both follows and maintains it is shown maintaining it. */
export function selectPageAutomations(
  automations: readonly Automation[],
  pageId: string,
): readonly PageAutomation[] {
  return automations.flatMap((automation): readonly PageAutomation[] => {
    if (automation.status === "DELETED") return [];
    if (automation.maintainedPageId === pageId) return [{ automation, role: "maintained" }];
    return automation.runbookPageId === pageId ? [{ automation, role: "runbook" }] : [];
  });
}

/**
 * Reported runs whose result is the Page itself. Runs that only follow the Page as a runbook report
 * on their own work Page, so they are read there.
 */
export function unreadMaintainedRunIds(
  related: readonly PageAutomation[],
  attention: readonly AutomationAttention[],
): readonly string[] {
  const maintaining = new Set(
    related.flatMap(({ automation, role }) => (role === "maintained" ? [automation.id] : [])),
  );
  return attention.flatMap((item) =>
    maintaining.has(item.automationId) ? item.unreadRuns.map((run) => run.runId) : [],
  );
}

/** What the Page's Automations button says at rest; a problem outranks an unread result. */
export function pageAutomationsSignal(
  related: readonly PageAutomation[],
  attention: readonly AutomationAttention[],
): "problem" | "unread" | null {
  const ids = new Set(related.map(({ automation }) => automation.id));
  const failing =
    attention.some((item) => ids.has(item.automationId) && item.problem !== null) ||
    related.some(({ automation }) => automation.status === "ACTIVE" && automation.readiness);
  if (failing) return "problem";
  return unreadMaintainedRunIds(related, attention).length > 0 ? "unread" : null;
}

/** The newest occurrence that says something; checks that matched nothing would hide the result. */
export function latestResult(
  occurrences: readonly AutomationOccurrence[],
): AutomationOccurrence | null {
  return occurrences.find(({ outcome }) => outcome !== "not_matched") ?? occurrences[0] ?? null;
}

export type PageAutomationSuggestionId = "schedule" | "refresh" | "weekly-summary";

export interface PageAutomationSuggestion {
  readonly id: PageAutomationSuggestionId;
  readonly name: MessageDescriptor;
  readonly description: MessageDescriptor;
  /** The person's own request, in their language, to an Agent that drafts the Automation. */
  readonly prompt: MessageDescriptor;
}

const NAMES = defineMessages({
  schedule: {
    id: "automations.pageAutomations.suggestSchedule",
    defaultMessage: "Suggest a schedule for me",
  },
  refresh: {
    id: "automations.pageAutomations.suggestRefresh",
    defaultMessage: "Refresh every weekday",
  },
  weeklySummary: {
    id: "automations.pageAutomations.suggestWeeklySummary",
    defaultMessage: "Weekly summary",
  },
});

const DESCRIPTIONS = defineMessages({
  schedule: {
    id: "automations.pageAutomations.suggestScheduleDescription",
    defaultMessage: "An Agent reads the Page and proposes one",
  },
  refresh: {
    id: "automations.pageAutomations.suggestRefreshDescription",
    defaultMessage: "Update what has gone stale, in place",
  },
  weeklySummary: {
    id: "automations.pageAutomations.suggestWeeklySummaryDescription",
    defaultMessage: "What its chats and pull requests got done",
  },
});

const PROMPTS = defineMessages({
  schedule: {
    id: "automations.pageAutomations.suggestSchedulePrompt",
    defaultMessage:
      "Suggest one automation that would keep {page} useful. Read the Page and what is linked to it first, then decide what each run should update, which sources it should check and when it should run. Propose it for me to review.",
  },
  refresh: {
    id: "automations.pageAutomations.suggestRefreshPrompt",
    defaultMessage:
      "Suggest an automation that keeps {page} up to date every weekday morning. Read the Page first and work out which parts go stale and where the current facts come from, so each run refreshes those parts in place and leaves the rest alone. Set it to run without asking me each time, and propose it for me to review.",
  },
  weeklySummary: {
    id: "automations.pageAutomations.suggestWeeklySummaryPrompt",
    defaultMessage:
      "Suggest an automation that adds a weekly summary to {page} every Friday afternoon: what its related chats and pull requests got done, what is still open, and links to each. Set it to run without asking me each time, and propose it for me to review.",
  },
});

export const PAGE_AUTOMATION_SUGGESTIONS: readonly PageAutomationSuggestion[] = [
  {
    id: "schedule",
    name: NAMES.schedule,
    description: DESCRIPTIONS.schedule,
    prompt: PROMPTS.schedule,
  },
  {
    id: "refresh",
    name: NAMES.refresh,
    description: DESCRIPTIONS.refresh,
    prompt: PROMPTS.refresh,
  },
  {
    id: "weekly-summary",
    name: NAMES.weeklySummary,
    description: DESCRIPTIONS.weeklySummary,
    prompt: PROMPTS.weeklySummary,
  },
];

const escapeLinkText = (text: string) => text.replaceAll(/[\\[\]]/gu, String.raw`\$&`);

export function buildPageAutomationSuggestionPrompt(
  suggestion: PageAutomationSuggestion,
  page: Pick<PageAutomationTarget, "pageId" | "title">,
  intl: IntlShape,
): string {
  const title =
    page.title.trim() ||
    intl.formatMessage({
      id: "automations.pageAutomations.untitledPage",
      defaultMessage: "Untitled",
    });
  return intl.formatMessage(suggestion.prompt, {
    page: `[${escapeLinkText(title)}](${buildPageDeepLink({ pageId: page.pageId })})`,
  });
}
