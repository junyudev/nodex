import {
  FormattedMessage,
  defineMessage,
  defineMessages,
  getIntl,
  useIntl,
  type MessageDescriptor,
  type IntlShape,
} from "@/lib/i18n";
import { useEffect, useSyncExternalStore } from "react";
import { toast } from "@/components/ui/toast";
import {
  ChatIcon,
  DeniedCircleIcon,
  InfoIcon,
  StopIcon,
  TerminalActivityIcon,
  WaitsForIcon,
} from "@/components/shared/icons";
import { cn } from "@/lib/utils";
import type {
  CodexConversationChildMembership,
  CodexDelegatedTaskView,
  CodexRuntimeNotice,
} from "../../../../../shared/types";
import type { ConversationAgent } from "../../../../../shared/conversation-identity";
import type { RuntimeNoticeWithPresentation } from "../../agent-runtime-transcript-projection";
import { useConversationRuntimeOverride } from "../../conversation-runtime";
import {
  canStopDelegatedTask,
  delegatedTaskGroupStatusLabel,
  delegatedTaskRecoveryLabel,
  delegatedTaskStatusLabel,
  isDelegatedTaskLive,
  resolveDelegatedTaskRowStatus,
  runtimeNoticeDetailBody,
  runtimeNoticeTone,
  type DelegatedTaskRowStatus,
} from "../../delegated-task-presentation";
import type { ThreadStageActions } from "../../thread-stage-types";
import { SubagentAvatar, SubagentGlyphIcon } from "./subagent-avatar";
import { ThreadActivityDisclosure } from "./tools/tool-primitives";
import { SubagentActivityDetails, SubagentActivityInline } from "./subagent-activity-inline";
import { useRecoveryNow } from "./use-recovery-now";
import { WorkflowRunReport } from "./workflow-run-activity";

const noSubscription = () => () => {};
const actionClassName =
  "shrink-0 cursor-interaction rounded-sm px-1 text-xs text-token-text-tertiary hover:text-token-foreground focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-default disabled:opacity-60";

/** The Agent a child's owner reports, or else the harness its task names. */
function delegatedTaskAgent(
  task: CodexDelegatedTaskView,
  membership: CodexConversationChildMembership | undefined,
): ConversationAgent {
  return (
    membership?.agent ?? {
      kind: task.agentKind,
      providerInstanceId: task.providerInstanceId,
      model: membership?.thread?.model ?? null,
      effort: null,
    }
  );
}

/** Opens one subagent's own conversation in the Subagents tab beside its parent. */
function openSubagent(
  onOpenThread: ThreadStageActions["onOpenThread"],
  child: {
    readonly threadId: string;
    readonly name: string;
    readonly model: string | null;
    readonly status: "active" | "waiting" | "done";
    readonly summary: string | null;
  },
) {
  return onOpenThread(child.threadId, {
    subagent: {
      agentRole: null,
      conversationId: child.threadId,
      diffStats: null,
      displayName: child.name,
      spawnModel: child.model,
      status: child.status,
      statusSummary: child.summary,
    },
  });
}

function DelegatedTaskDetails({
  task,
  status,
  membership,
  onStop,
}: {
  task: CodexDelegatedTaskView;
  status: DelegatedTaskRowStatus;
  membership: CodexConversationChildMembership | undefined;
  onStop: (() => void) | undefined;
}) {
  const intl = useIntl();
  const now = useRecoveryNow(task.recovery);
  const details = task.childThreadId
    ? [task.summary?.trim() || task.prompt.trim()].filter(Boolean)
    : [...new Set([task.prompt.trim(), task.summary?.trim()].filter(Boolean))];
  return (
    <SubagentActivityDetails
      name={task.title}
      status={
        status === "retrying" && task.recovery
          ? delegatedTaskRecoveryLabel(task.recovery, now, intl)
          : delegatedTaskStatusLabel(status, intl)
      }
      statusTone={status === "failed" ? "danger" : "neutral"}
      description={
        details.length > 0 ? (
          <div className="flex max-h-56 flex-col gap-2 overflow-y-auto overscroll-contain">
            {details.map((detail) => (
              <p
                key={detail}
                className={cn(
                  "break-words whitespace-pre-wrap",
                  task.childThreadId && "line-clamp-4",
                )}
              >
                {detail}
              </p>
            ))}
          </div>
        ) : undefined
      }
      agent={delegatedTaskAgent(task, membership)}
      path={task.agentPath ?? membership?.agentPath}
      // A card describes its own turn, never a later turn of the same subagent.
      startedAtMs={task.startedAtMs ?? null}
      action={
        onStop ? (
          <button
            type="button"
            aria-label={intl.formatMessage(
              { id: "conversation.delegatedTaskRow.stopTask", defaultMessage: "Stop {title}" },
              { title: task.title },
            )}
            className={cn(actionClassName, "inline-flex items-center gap-1")}
            onClick={onStop}
          >
            <StopIcon className="icon-xxs" />
            <FormattedMessage id="conversation.delegatedTaskRow.stop" defaultMessage="Stop" />
          </button>
        ) : undefined
      }
    />
  );
}

/** Runtime tasks share the native activity's quiet visual grammar, with current task states. */
export function DelegatedTaskGroup({
  tasks,
  parentThreadId,
  childMemberships,
  onOpenThread,
  onOpenSubagentsPanel,
}: {
  tasks: readonly CodexDelegatedTaskView[];
  parentThreadId: string;
  childMemberships?: readonly CodexConversationChildMembership[];
  onOpenThread?: ThreadStageActions["onOpenThread"];
  onOpenSubagentsPanel?: ThreadStageActions["onOpenSubagentsPanel"];
}) {
  const intl = useIntl();
  const port = useConversationRuntimeOverride()?.delegatedTasks;
  // A primitive snapshot records every addressed Stop request without allocating per read.
  const stopping = useSyncExternalStore(port?.subscribe ?? noSubscription, () =>
    tasks.map((task) => (port?.isStopping(task.taskId) ? "1" : "0")).join(""),
  );
  useEffect(() => {
    tasks.forEach((task, index) => {
      if (!isDelegatedTaskLive(task.status) && stopping[index] === "1") port?.settle(task.taskId);
    });
  }, [port, stopping, tasks]);
  const statuses = tasks.map((task, index) =>
    resolveDelegatedTaskRowStatus(task, stopping[index] === "1"),
  );
  const memberships = new Map(
    childMemberships?.map((membership) => [membership.threadId, membership]),
  );
  const items = tasks.map((task, index) => {
    const membership = memberships.get(task.childThreadId ?? task.taskId);
    const status = statuses[index] ?? task.status;
    const childThreadId = task.childThreadId;
    const onOpen =
      childThreadId && onOpenThread
        ? () => {
            void openSubagent(onOpenThread, {
              threadId: childThreadId,
              name: task.title,
              model: membership?.agent?.model ?? membership?.thread?.model ?? null,
              status:
                task.status === "waiting"
                  ? "waiting"
                  : isDelegatedTaskLive(task.status)
                    ? "active"
                    : "done",
              summary: task.summary,
            });
          }
        : undefined;
    const onStop =
      // Each task stops only for whoever may stop the Run that started it.
      port && canStopDelegatedTask(task) && port.canStop(task.ownerRunId) && status !== "stopping"
        ? () => {
            void port.stop(parentThreadId, task).catch((cause: unknown) => {
              toast.danger(
                cause instanceof Error
                  ? cause.message
                  : getIntl().formatMessage({
                      id: "conversation.delegatedTaskRow.stopFailed",
                      defaultMessage: "Could not stop this subagent",
                    }),
              );
            });
          }
        : undefined;
    return {
      id: task.taskId,
      name: task.title,
      seed: task.childThreadId,
      onOpen,
      details: (
        <DelegatedTaskDetails task={task} status={status} membership={membership} onStop={onStop} />
      ),
    };
  });
  return (
    <SubagentActivityInline
      items={items}
      statusLabel={delegatedTaskGroupStatusLabel(statuses, intl)}
      statusTone={statuses.includes("failed") ? "danger" : "neutral"}
      onOpenAll={onOpenSubagentsPanel}
      testId="delegated-task-group"
    />
  );
}

function RuntimeNoticeIcon({ notice }: { notice: CodexRuntimeNotice | undefined }) {
  const className = "icon-xs shrink-0";
  if (notice?.kind === "stopped") return <StopIcon className={className} />;
  if (notice?.kind === "declined") return <DeniedCircleIcon className={className} />;
  if (notice?.kind === "report" && notice.source === "subagent") {
    return notice.childThreadId ? (
      <SubagentAvatar seed={notice.childThreadId} className={className} />
    ) : (
      <SubagentGlyphIcon className={className} />
    );
  }
  if (notice?.kind === "report" && notice.source === "command")
    return <TerminalActivityIcon className={className} />;
  if (notice?.kind === "report" && notice.source === "wait")
    return <WaitsForIcon className={className} />;
  if (notice?.kind === "report" && notice.source === "thread")
    return <ChatIcon className={className} />;
  return <InfoIcon className={className} />;
}

type SubagentReport = Extract<CodexRuntimeNotice, { kind: "report" }>;

const REPORT_STATUS: Record<
  SubagentReport["outcome"],
  { sentence: MessageDescriptor; status: MessageDescriptor }
> = {
  completed: {
    sentence: defineMessage({
      id: "conversation.delegatedTaskRow.finished",
      defaultMessage: "finished",
    }),
    status: defineMessage({ id: "conversation.delegatedTaskRow.done", defaultMessage: "Done" }),
  },
  updated: {
    sentence: defineMessage({
      id: "conversation.delegatedTaskRow.reportedBack",
      defaultMessage: "reported back",
    }),
    status: defineMessage({
      id: "conversation.delegatedTaskRow.running",
      defaultMessage: "Running",
    }),
  },
  unknown: {
    sentence: defineMessage({
      id: "conversation.delegatedTaskRow.finished",
      defaultMessage: "finished",
    }),
    status: defineMessage({ id: "conversation.delegatedTaskRow.done", defaultMessage: "Done" }),
  },
  failed: {
    sentence: defineMessage({
      id: "conversation.delegatedTaskRow.sentenceFailed",
      defaultMessage: "failed",
    }),
    status: defineMessage({ id: "conversation.delegatedTaskRow.failed", defaultMessage: "Failed" }),
  },
  cancelled: {
    sentence: defineMessage({
      id: "conversation.delegatedTaskRow.sentenceStopped",
      defaultMessage: "stopped",
    }),
    status: defineMessage({
      id: "conversation.delegatedTaskRow.stopped",
      defaultMessage: "Stopped",
    }),
  },
};

/** The reported subagents, in report order, when the parent still knows each of them. */
function reportedSubagents(
  notice: SubagentReport,
  memberships: readonly CodexConversationChildMembership[],
): readonly CodexConversationChildMembership[] | null {
  // A report can name several turns of one subagent; each subagent appears once.
  const reported =
    notice.taskIds.length > 0
      ? notice.taskIds.map((taskId) =>
          memberships.find((child) => (child.taskIds ?? [child.taskId]).includes(taskId)),
        )
      : notice.childThreadId
        ? [memberships.find((child) => child.threadId === notice.childThreadId)]
        : [];
  const known = reported.filter(
    (child): child is CodexConversationChildMembership => child !== undefined,
  );
  return known.length > 0 && known.length === reported.length ? [...new Set(known)] : null;
}

/**
 * Subagents reporting back read like the row that started them: the same avatars and names, the
 * same details on hover, and each name opens its own conversation.
 */
function SubagentReportRow({
  notice,
  reported,
  onOpenThread,
  onOpenSubagentsPanel,
}: {
  notice: SubagentReport;
  reported: readonly CodexConversationChildMembership[];
  onOpenThread?: ThreadStageActions["onOpenThread"];
  onOpenSubagentsPanel?: ThreadStageActions["onOpenSubagentsPanel"];
}) {
  const intl = useIntl();
  const report = REPORT_STATUS[notice.outcome];
  const sentence = intl.formatMessage(report.sentence);
  const status = intl.formatMessage(report.status);
  const tone = notice.outcome === "failed" ? "danger" : "neutral";
  const items = reported.map((child) => {
    const name =
      child.displayName?.trim() ||
      intl.formatMessage({
        id: "conversation.delegatedTaskRow.subagent",
        defaultMessage: "Subagent",
      });
    // A provider's task observation has no conversation of its own to open.
    const conversation = child.task ? null : child.threadId;
    return {
      id: child.taskId ?? child.threadId,
      name,
      seed: conversation,
      onOpen:
        conversation && onOpenThread
          ? () =>
              void openSubagent(onOpenThread, {
                threadId: conversation,
                name,
                model: child.agent?.model ?? child.thread?.model ?? null,
                status: "done",
                summary: null,
              })
          : undefined,
      details: (
        <SubagentActivityDetails
          name={name}
          status={status}
          statusTone={tone}
          agent={child.agent}
          path={child.agentPath}
          startedAtMs={child.createdAtMs}
        />
      ),
    };
  });
  return (
    <SubagentActivityInline
      items={items}
      statusLabel={sentence}
      statusTone={tone}
      onOpenAll={onOpenSubagentsPanel}
      testId="subagent-report"
    />
  );
}

/**
 * Execution events with no provider item: reported background work (which also opens an
 * automatic Run), a Run's stop marker, and Runtime information.
 */
const EMPTY_CHILD_MEMBERSHIPS: readonly CodexConversationChildMembership[] = [];

const runtimeMessages = defineMessages({
  workspace: { id: "conversation.runtimeNotice.workspace", defaultMessage: "Preparing workspace" },
  worktree: { id: "conversation.runtimeNotice.worktree", defaultMessage: "Preparing worktree" },
  setup: { id: "conversation.runtimeNotice.setup", defaultMessage: "Starting setup script" },
  ready: { id: "conversation.runtimeNotice.ready", defaultMessage: "Workspace ready" },
  failed: {
    id: "conversation.runtimeNotice.failed",
    defaultMessage: "Workspace preparation failed",
  },
  interrupted: {
    id: "conversation.runtimeNotice.interrupted",
    defaultMessage: "Workspace preparation interrupted",
  },
  signedOut: { id: "conversation.runtimeNotice.signedOut", defaultMessage: "Provider signed out" },
  question: {
    id: "conversation.runtimeNotice.question",
    defaultMessage: "Delegated task has a question",
  },
  usageLimit: {
    id: "conversation.runtimeNotice.usageLimit",
    defaultMessage: "Delegated task is waiting for its usage limit",
  },
});
function runtimeNoticeMessage(
  message: string,
  notice: RuntimeNoticeWithPresentation | undefined,
  intl: IntlShape,
): string {
  if (notice?.kind === "stopped") {
    return intl.formatMessage({
      id: "conversation.runtimeNotice.stopped",
      defaultMessage: "Stopped",
    });
  }
  const presentation = notice?.presentation;
  if (!presentation) return message;
  if (presentation.kind === "runtime") {
    const label = intl.formatMessage(runtimeMessages[presentation.code]);
    return presentation.detail
      ? intl.formatMessage(
          { id: "conversation.runtimeNotice.detail", defaultMessage: "{label}: {detail}" },
          { label, detail: presentation.detail },
        )
      : label;
  }
  const action =
    presentation.action ||
    intl.formatMessage({ id: "conversation.runtimeNotice.request", defaultMessage: "request" });
  if (presentation.autoDeclined) {
    return intl.formatMessage(
      {
        id: "conversation.runtimeNotice.autoDeclined",
        defaultMessage: "Declined {action} — no one answered",
      },
      { action },
    );
  }
  return presentation.feedback
    ? intl.formatMessage(
        {
          id: "conversation.runtimeNotice.declinedWithFeedback",
          defaultMessage: "Declined {action} — {feedback}",
        },
        { action, feedback: presentation.feedback },
      )
    : intl.formatMessage(
        { id: "conversation.runtimeNotice.declined", defaultMessage: "Declined {action}" },
        { action },
      );
}

export function RuntimeNoticeRow({
  message,
  notice,
  childMemberships = EMPTY_CHILD_MEMBERSHIPS,
  onOpenThread,
  onOpenSubagentsPanel,
}: {
  message: string;
  notice: CodexRuntimeNotice | undefined;
  childMemberships?: readonly CodexConversationChildMembership[];
  onOpenThread?: ThreadStageActions["onOpenThread"];
  onOpenSubagentsPanel?: ThreadStageActions["onOpenSubagentsPanel"];
}) {
  const intl = useIntl();
  if (notice?.kind === "report" && notice.workflow) {
    return (
      <div data-runtime-notice="report">
        <WorkflowRunReport
          workflow={notice.workflow}
          outcome={notice.outcome}
          childThreadId={notice.childThreadId}
          onOpenThread={onOpenThread}
        />
      </div>
    );
  }
  const reported =
    notice?.kind === "report" && notice.source === "subagent"
      ? reportedSubagents(notice, childMemberships)
      : null;
  if (notice?.kind === "report" && reported) {
    return (
      <div data-runtime-notice="report">
        <SubagentReportRow
          notice={notice}
          reported={reported}
          onOpenThread={onOpenThread}
          onOpenSubagentsPanel={onOpenSubagentsPanel}
        />
      </div>
    );
  }
  const displayedMessage = runtimeNoticeMessage(message, notice, intl);
  const danger = runtimeNoticeTone(notice) === "danger";
  // A report that carries what the Agent received opens to it, like any other activity row.
  const detailBody =
    notice?.kind === "report" && notice.detail
      ? runtimeNoticeDetailBody(notice.detail, displayedMessage)
      : "";
  if (notice?.kind === "report" && detailBody) {
    return (
      <div data-runtime-notice="report" data-runtime-notice-source={notice.source}>
        <ThreadActivityDisclosure
          status={danger ? "failed" : "completed"}
          icon={<RuntimeNoticeIcon notice={notice} />}
          summary={displayedMessage}
          summaryClassName={danger ? "text-token-charts-red" : "text-token-conversation-body"}
          bodyClassName="pt-1"
          testId="runtime-notice-detail"
        >
          <p className="max-h-64 max-w-[80ch] overflow-y-auto text-size-chat leading-relaxed whitespace-pre-wrap text-token-description-foreground">
            {detailBody}
          </p>
        </ThreadActivityDisclosure>
      </div>
    );
  }
  const childThreadId = notice?.kind === "report" ? notice.childThreadId : null;
  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-1.5 text-size-chat",
        danger ? "text-token-charts-red" : "text-token-conversation-body",
      )}
      data-runtime-notice={notice?.kind ?? "info"}
    >
      <RuntimeNoticeIcon notice={notice} />
      <span className="min-w-0 truncate">{displayedMessage}</span>
      {childThreadId && onOpenThread ? (
        <button
          type="button"
          className={actionClassName}
          aria-label={intl.formatMessage(
            { id: "conversation.delegatedTaskRow.openMessage", defaultMessage: "Open {message}" },
            { message: displayedMessage },
          )}
          onClick={() => void onOpenThread(childThreadId)}
        >
          <FormattedMessage id="conversation.delegatedTaskRow.open" defaultMessage="Open" />
        </button>
      ) : null}
    </div>
  );
}
