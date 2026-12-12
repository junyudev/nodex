import { useIntl } from "@/lib/i18n";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { InboxItem } from "../../../shared/inbox";
import { createBoundedOperationId } from "../../../shared/operation-identity";
import { PermissionFullAccessWarningIcon } from "@/components/shared/icons";
import { NodexButton } from "@/components/ui/button";
import { NodexTooltip } from "@/components/ui/tooltip";
import { toastFailure } from "@/lib/failure-toast";
import { retryInboxProblem } from "@/lib/inbox-runtime";
import { runAutomationNow } from "@/lib/automations-runtime";
import { useAutomationsQuery } from "@/lib/use-automations-query";
import { useAutomationsNavigation } from "@/features/automations/automations-navigation";
import { useAutomationFailureFix } from "@/features/automations/use-automation-failure-fix";
import {
  formatAutomationCouldNotRun,
  formatAutomationFailure,
  readAutomationProblemEvidence,
  type AutomationProblemEvidence,
} from "../../../shared/automation-failure";
import { invalidateInbox } from "./use-inbox";

/** Problems expose one fix and keep their evidence until the operation succeeds. */
export function InboxProblemRow({
  item,
  project = null,
  onOpenGitHubSettings,
  onOpenPage,
}: {
  readonly item: InboxItem;
  /** Names the Problem's Project, where rows from every Project share the stream. */
  readonly project?: ReactNode;
  readonly onOpenGitHubSettings: () => void;
  readonly onOpenPage: (pageId: string) => void;
}) {
  const intl = useIntl();
  const [pending, setPending] = useState(false);
  const client = useQueryClient();
  const problem = item.problem;
  if (!problem) return null;
  const automationProblem =
    problem.kind === "automation_failing" ? readAutomationProblemEvidence(problem.evidence) : null;
  if (automationProblem)
    return (
      <AutomationProblemRow
        pageId={item.pageId}
        evidence={automationProblem}
        consecutiveFailures={problem.consecutive_failures}
        project={project}
      />
    );
  const fix = problem.fix;
  const act = async () => {
    if (fix === "reconnect") {
      onOpenGitHubSettings();
      return;
    }
    if (fix === "open_card") {
      if (problem.page_id) onOpenPage(problem.page_id);
      return;
    }
    if (fix === "open_automation") return;
    setPending(true);
    await runWithCleanup(
      async () => {
        await retryInboxProblem({
          operationId: createBoundedOperationId("inbox.retry-problem"),
          problemId: problem.id,
        });
        await invalidateInbox(client);
      },
      {
        onError: (cause) =>
          toastFailure(
            intl.formatMessage({
              id: "inbox.inboxProblemRow.couldnTRetry",
              defaultMessage: "Couldn’t retry",
            }),
            cause,
          ),
        cleanup: () => setPending(false),
      },
    );
  };
  return (
    <div data-inbox-page-id={item.pageId} className="flex min-h-9 items-center gap-2 py-1 text-sm">
      <PermissionFullAccessWarningIcon className="size-4 shrink-0 text-warning" />
      <span className="min-w-0 flex-1 truncate text-token-foreground">{problem.summary}</span>
      {project}
      <NodexButton size="xs" variant="ghost" disabled={pending} onClick={() => void act()}>
        {fix === "reconnect"
          ? intl.formatMessage({
              id: "inbox.inboxProblemRow.reconnect",
              defaultMessage: "Reconnect",
            })
          : fix === "open_card"
            ? intl.formatMessage({
                id: "inbox.inboxProblemRow.openCard",
                defaultMessage: "Open card",
              })
            : intl.formatMessage({ id: "inbox.inboxProblemRow.retry", defaultMessage: "Retry" })}
      </NodexButton>
    </div>
  );
}

/**
 * A failing Automation: its name, why its last run failed and how often in a row, with the one
 * action that fixes it. The Problem closes itself once the Automation runs or is changed.
 */
function AutomationProblemRow({
  pageId,
  evidence,
  consecutiveFailures,
  project,
}: {
  readonly pageId: string;
  readonly evidence: AutomationProblemEvidence;
  readonly consecutiveFailures: number;
  readonly project: ReactNode;
}) {
  const intl = useIntl();
  const client = useQueryClient();
  const navigation = useAutomationsNavigation();
  const automation =
    useAutomationsQuery().data?.find((candidate) => candidate.id === evidence.automationId) ?? null;
  const runAgain = () =>
    void runAutomationNow({ id: evidence.automationId })
      .then(() => invalidateInbox(client))
      .catch((cause: unknown) =>
        toastFailure(
          intl.formatMessage({
            id: "inbox.inboxProblemRow.couldNotRunAutomation",
            defaultMessage: "Couldn’t run it",
          }),
          cause,
        ),
      );
  const action = useAutomationFailureFix({
    automation,
    failure: evidence.failure,
    onRunAgain: automation?.readiness ? null : runAgain,
  });
  const openAutomation = navigation ? () => navigation.openTask(evidence.automationId) : null;
  const name =
    automation?.name ||
    evidence.automationName ||
    intl.formatMessage({
      id: "inbox.inboxProblemRow.anAutomation",
      defaultMessage: "An automation",
    });
  const reason = formatAutomationFailure(intl, evidence.failure);
  return (
    <div data-inbox-page-id={pageId} className="flex min-h-9 items-center gap-2 py-1 text-sm">
      <PermissionFullAccessWarningIcon className="size-4 shrink-0 text-warning" />
      <NodexTooltip tooltipContent={reason} side="bottom">
        <button
          type="button"
          disabled={!openAutomation}
          className="flex min-w-0 flex-1 cursor-interaction items-baseline gap-1.5 text-left disabled:cursor-default"
          onClick={openAutomation ?? undefined}
        >
          <span className="shrink-0 text-token-foreground">
            {formatAutomationCouldNotRun(intl, name)}
          </span>
          <span className="min-w-0 truncate text-token-text-secondary">{reason}</span>
        </button>
      </NodexTooltip>
      {consecutiveFailures > 1 ? (
        <span className="shrink-0 text-xs text-token-description-foreground tabular-nums">
          {intl.formatMessage(
            {
              id: "inbox.inboxProblemRow.timesInARow",
              defaultMessage: "{count, plural, other {# times in a row}}",
            },
            { count: consecutiveFailures },
          )}
        </span>
      ) : null}
      {project}
      {action ? (
        <NodexButton size="xs" variant="ghost" onClick={action.perform}>
          {action.label}
        </NodexButton>
      ) : openAutomation ? (
        <NodexButton size="xs" variant="ghost" onClick={openAutomation}>
          {intl.formatMessage({
            id: "inbox.inboxProblemRow.openAutomation",
            defaultMessage: "Open automation",
          })}
        </NodexButton>
      ) : null}
    </div>
  );
}
