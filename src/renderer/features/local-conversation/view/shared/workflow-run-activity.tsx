import { FormattedMessage, useIntl, type IntlShape } from "@/lib/i18n";
import { useEffect, useState, useSyncExternalStore } from "react";
import { toast } from "@/components/ui/toast";
import { NodexHoverCard } from "@/components/ui/hover-card";
import { StopIcon, WorkflowRunIcon } from "@/components/shared/icons";
import { cn } from "@/lib/utils";
import { workflowRunDisplayName } from "@/lib/workflow-run-name";
import type { AgentWorkflowRunSummary } from "@nodex/agent-runtime/contracts";
import type {
  CodexConversationChildMembership,
  CodexDelegatedTaskView,
} from "../../../../../shared/types";
import type { ConversationAgent } from "../../../../../shared/conversation-identity";
import { useConversationRuntimeOverride } from "../../conversation-runtime";
import {
  canStopDelegatedTask,
  isDelegatedTaskLive,
  resolveDelegatedTaskRowStatus,
} from "../../delegated-task-presentation";
import type { ThreadStageActions } from "../../thread-stage-types";
import {
  currentWorkflowPhaseIndex,
  formatWorkflowDuration,
  workflowRunDescription,
  workflowRunTotals,
  type WorkflowRunState,
  type WorkflowRunTotals,
} from "../../workflow-run-presentation";
import { AgentIdentity } from "./agent-identity";
import { WorkflowPhaseRail } from "./workflow-run-glyphs";

const noSubscription = () => () => {};

/** The present, ticking each second while `live`, so elapsed times keep moving. */
export function useWorkflowClock(live: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!live) return;
    const interval = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(interval);
  }, [live]);
  return now;
}

/** "8 of 14 agents", and the failures beside it, in the words every workflow surface uses. */
export function WorkflowAgentTally({
  totals,
  className,
}: {
  readonly totals: WorkflowRunTotals;
  readonly className?: string;
}) {
  const intl = useIntl();
  if (totals.total === 0)
    return (
      <span className={className}>
        <FormattedMessage id="conversation.workflowRun.starting" defaultMessage="Starting…" />
      </span>
    );
  return (
    <span className={cn("tabular-nums", className)}>
      {totals.settled === totals.total
        ? intl.formatMessage(
            {
              id: "conversation.workflowRun.agentCount",
              defaultMessage: "{total, plural, one {# agent} other {# agents}}",
            },
            { total: totals.total },
          )
        : intl.formatMessage(
            {
              id: "conversation.workflowRun.agentsDone",
              defaultMessage:
                "{settled, number} of {total, plural, one {# agent} other {# agents}}",
            },
            { settled: totals.settled, total: totals.total },
          )}
      {totals.failed > 0 ? (
        <span className="text-danger">
          {" · "}
          {intl.formatMessage(
            {
              id: "conversation.workflowRun.failedCount",
              defaultMessage: "{count, number} failed",
            },
            { count: totals.failed },
          )}
        </span>
      ) : null}
    </span>
  );
}

export function workflowRunStateLabel(state: WorkflowRunState, intl: IntlShape): string {
  switch (state) {
    case "running":
      return intl.formatMessage({
        id: "conversation.workflowRun.running",
        defaultMessage: "Running",
      });
    case "completed":
      return intl.formatMessage({ id: "conversation.workflowRun.done", defaultMessage: "Done" });
    case "failed":
      return intl.formatMessage({
        id: "conversation.workflowRun.failed",
        defaultMessage: "Failed",
      });
    case "stopped":
      return intl.formatMessage({
        id: "conversation.workflowRun.stopped",
        defaultMessage: "Stopped",
      });
  }
}

function rowState(status: CodexDelegatedTaskView["status"]): WorkflowRunState {
  if (isDelegatedTaskLive(status)) return "running";
  if (status === "failed") return "failed";
  if (status === "completed" || status === "idle") return "completed";
  return "stopped";
}

/**
 * A workflow the conversation launched, in the transcript: its name, where it is in its plan and
 * how many of its agents are done. The name opens the run beside the conversation.
 */
export function WorkflowRunActivity({
  task,
  parentThreadId,
  membership,
  onOpenThread,
}: {
  readonly task: CodexDelegatedTaskView;
  readonly parentThreadId: string;
  readonly membership?: CodexConversationChildMembership;
  readonly onOpenThread?: ThreadStageActions["onOpenThread"];
}) {
  const intl = useIntl();
  const port = useConversationRuntimeOverride()?.delegatedTasks;
  const stopRequested = useSyncExternalStore(
    port?.subscribe ?? noSubscription,
    () => port?.isStopping(task.taskId) === true,
  );
  const live = isDelegatedTaskLive(task.status);
  useEffect(() => {
    if (!live && stopRequested) port?.settle(task.taskId);
  }, [live, port, stopRequested, task.taskId]);
  const now = useWorkflowClock(live);
  const workflow = task.workflow ?? { phases: [] };
  const name = workflowRunDisplayName(workflow, task.title);
  const description = workflowRunDescription(workflow, name);
  const state = rowState(task.status);
  const stopping = resolveDelegatedTaskRowStatus(task, stopRequested) === "stopping";
  const current = currentWorkflowPhaseIndex(workflow.phases, live);
  const phaseTitle = current === null ? null : (workflow.phases[current]?.title ?? null);
  // A live run ticks from its start, as every surface times it; a finished one keeps the
  // duration its owner reported.
  const elapsedMs =
    live && task.startedAtMs != null
      ? Math.max(0, now - task.startedAtMs)
      : (workflow.durationMs ?? null);
  const childThreadId = task.childThreadId;
  const open =
    childThreadId && onOpenThread
      ? () =>
          void onOpenThread(childThreadId, {
            subagent: {
              agentRole: null,
              conversationId: childThreadId,
              diffStats: null,
              displayName: name,
              spawnModel: membership?.agent?.model ?? null,
              status: live ? "active" : "done",
              statusSummary: null,
            },
          })
      : undefined;
  const stop =
    port && live && !stopping && canStopDelegatedTask(task) && port.canStop(task.ownerRunId)
      ? () => {
          void port.stop(parentThreadId, task).catch((cause: unknown) => {
            toast.danger(
              cause instanceof Error
                ? cause.message
                : intl.formatMessage({
                    id: "conversation.workflowRun.stopFailed",
                    defaultMessage: "Couldn’t stop this workflow",
                  }),
            );
          });
        }
      : undefined;
  const status = stopping
    ? intl.formatMessage({ id: "conversation.workflowRun.stopping", defaultMessage: "Stopping…" })
    : live
      ? [phaseTitle, elapsedMs === null ? null : formatWorkflowDuration(elapsedMs, intl)]
          .filter(Boolean)
          .join(" · ") || workflowRunStateLabel(state, intl)
      : [
          workflowRunStateLabel(state, intl),
          elapsedMs === null ? null : formatWorkflowDuration(elapsedMs, intl),
        ]
          .filter(Boolean)
          .join(" · ");
  const agent: ConversationAgent = membership?.agent ?? {
    kind: task.agentKind,
    providerInstanceId: task.providerInstanceId,
    model: null,
    effort: null,
  };
  return (
    <WorkflowRunLine
      name={name}
      description={description}
      state={state}
      live={live}
      status={status}
      phases={workflow.phases}
      agent={agent}
      onOpen={open}
      onStop={stop}
      testId="workflow-run-activity"
    />
  );
}

/**
 * The run's own line in the transcript, shared by its launch and its report so the two always
 * read alike: the mark and name, how the run stands, then its plan as a rail with its agents.
 */
function WorkflowRunLine({
  name,
  description,
  state,
  live,
  status,
  phases,
  agent,
  onOpen,
  onStop,
  testId,
}: {
  readonly name: string;
  readonly description: string | null;
  readonly state: WorkflowRunState;
  readonly live: boolean;
  readonly status: string;
  readonly phases: AgentWorkflowRunSummary["phases"];
  readonly agent: ConversationAgent | null;
  readonly onOpen: (() => void) | undefined;
  readonly onStop?: (() => void) | undefined;
  readonly testId: string;
}) {
  const intl = useIntl();
  const totals = workflowRunTotals(phases);
  const nameClassName =
    "min-w-0 truncate rounded-sm text-start focus-visible:outline-2 focus-visible:outline-offset-0";
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={intl.formatMessage(
        {
          id: "conversation.workflowRun.activityLabel",
          defaultMessage: "Workflow {name}: {status}",
        },
        { name, status },
      )}
      className="flex min-w-0 flex-col gap-1.5 text-base leading-5 text-token-conversation-body select-none"
      data-testid={testId}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <WorkflowRunIcon className="size-4 shrink-0 text-token-text-tertiary" />
        <NodexHoverCard
          ariaLabel={intl.formatMessage(
            { id: "conversation.workflowRun.details", defaultMessage: "{name} details" },
            { name },
          )}
          placement="bottom-start"
          sideOffset={6}
          contentClassName="w-80 max-w-[calc(100vw-24px)]"
          contentBodyClassName="p-3"
          dismissOnReferencePress={onOpen !== undefined}
          hoverCardContent={
            <div className="flex min-w-0 flex-col gap-2 text-sm text-token-text-secondary">
              <div className="flex items-start gap-3">
                <span className="min-w-0 flex-1 font-medium break-words text-token-foreground">
                  {name}
                </span>
                <span className={cn("shrink-0", state === "failed" && "text-danger")}>
                  {workflowRunStateLabel(state, intl)}
                </span>
              </div>
              {description ? <p className="line-clamp-4 break-words">{description}</p> : null}
              <WorkflowAgentTally totals={totals} className="text-xs text-token-text-tertiary" />
              {agent || onStop ? (
                <span className="flex min-w-0 items-center justify-between gap-3 text-xs text-token-text-tertiary">
                  {agent ? <AgentIdentity agent={agent} detail="agent" /> : <span />}
                  {onStop ? (
                    <button
                      type="button"
                      className="inline-flex shrink-0 cursor-interaction items-center gap-1 rounded-sm px-1 hover:text-token-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
                      onClick={onStop}
                    >
                      <StopIcon className="icon-xxs" />
                      <FormattedMessage id="conversation.workflowRun.stop" defaultMessage="Stop" />
                    </button>
                  ) : null}
                </span>
              ) : null}
            </div>
          }
        >
          {onOpen ? (
            <button
              type="button"
              className={cn(nameClassName, "cursor-interaction hover:text-token-foreground")}
              onClick={onOpen}
            >
              {name}
            </button>
          ) : (
            <span tabIndex={0} className={nameClassName}>
              {name}
            </span>
          )}
        </NodexHoverCard>
        <span
          className={cn(
            "shrink-0 text-token-text-tertiary tabular-nums",
            state === "failed" && !live && "text-danger",
          )}
        >
          {status}
        </span>
      </span>
      {phases.length > 0 ? (
        <span className="flex min-w-0 items-center gap-2 pl-5.5 text-sm leading-4 text-token-text-tertiary">
          <WorkflowPhaseRail phases={phases} runLive={live} className="w-36 shrink-0" />
          <WorkflowAgentTally totals={totals} className="min-w-0 truncate" />
        </span>
      ) : null}
    </div>
  );
}

const REPORT_OUTCOME: Record<
  "completed" | "failed" | "cancelled" | "updated" | "unknown",
  WorkflowRunState
> = {
  completed: "completed",
  unknown: "completed",
  updated: "running",
  failed: "failed",
  cancelled: "stopped",
};

/**
 * A run reporting back reads like the row that launched it, with how it ended; its name opens
 * the run.
 */
export function WorkflowRunReport({
  workflow,
  outcome,
  childThreadId,
  onOpenThread,
}: {
  readonly workflow: AgentWorkflowRunSummary;
  readonly outcome: keyof typeof REPORT_OUTCOME;
  readonly childThreadId: string | null;
  readonly onOpenThread?: ThreadStageActions["onOpenThread"];
}) {
  const intl = useIntl();
  const name = workflowRunDisplayName(
    workflow,
    intl.formatMessage({ id: "conversation.workflowRun.fallbackName", defaultMessage: "Workflow" }),
  );
  const state = REPORT_OUTCOME[outcome];
  const ended = intl.formatMessage(
    {
      id: "conversation.workflowRun.reportOutcome",
      defaultMessage:
        "{state, select, failed {Failed} stopped {Stopped} running {Reported back} other {Finished}}",
    },
    { state },
  );
  const status = [
    ended,
    workflow.durationMs === undefined ? null : formatWorkflowDuration(workflow.durationMs, intl),
  ]
    .filter(Boolean)
    .join(" · ");
  const open =
    childThreadId && onOpenThread
      ? () =>
          void onOpenThread(childThreadId, {
            subagent: {
              agentRole: null,
              conversationId: childThreadId,
              diffStats: null,
              displayName: name,
              spawnModel: null,
              status: "done",
              statusSummary: null,
            },
          })
      : undefined;
  return (
    <WorkflowRunLine
      name={name}
      description={workflowRunDescription(workflow, name)}
      state={state}
      live={false}
      status={status}
      phases={workflow.phases}
      agent={null}
      onOpen={open}
      testId="workflow-run-report"
    />
  );
}
