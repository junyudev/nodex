import { useIntl, type IntlShape } from "@/lib/i18n";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useEffect, useLayoutEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  conversationGoalToggleTarget,
  conversationGoalWorkedMs,
  type ConversationGoal,
} from "../../../../../shared/conversation-goal";
import {
  GoalChevronRightIcon,
  DeleteIcon,
  EditIcon,
  GoalPauseIcon,
  GoalResumeIcon,
  GoalTargetIcon,
  ActivitySpinnerIcon,
} from "@/components/shared/icons";
import {
  NodexDialog,
  NodexDialogAction,
  NodexDialogBody,
  NodexDialogContent,
  NodexDialogDescription,
  NodexDialogFooter,
  NodexDialogForm,
  NodexDialogHeader,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import { NodexTooltip } from "@/components/ui/tooltip";
import { toast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import type { ThreadStageActions } from "../../thread-stage-types";
import { formatCompactDurationUnit, formatWorkedForTimeLabel } from "../../thread-worked-for-time";
import {
  formatThreadGoalChecks,
  formatThreadGoalStatusLabel,
  formatThreadGoalTokenProgress,
  getThreadGoalMessage,
} from "../../thread-goal-copy";

type GoalRowPendingAction = "edit" | "status" | "clear" | null;

/** What the row says after the objective: budget progress, time spent, or the checks so far. */
function resolveThreadGoalMetaText(
  goal: ConversationGoal,
  nowMs: number,
  intl: IntlShape,
): string | null {
  if (
    goal.tokenBudget !== null &&
    goal.tokensUsed !== null &&
    (goal.status === "active" || goal.status === "budgetLimited")
  ) {
    return formatThreadGoalTokenProgress({ used: goal.tokensUsed, budget: goal.tokenBudget }, intl);
  }
  const workedMs = conversationGoalWorkedMs(goal, nowMs);
  if (workedMs !== null) {
    return formatWorkedForTimeLabel(workedMs, intl) ?? formatCompactDurationUnit("second", 0, intl);
  }
  return goal.checks ? formatThreadGoalChecks(goal.checks, intl) : null;
}

function useThreadGoalNowMs(ticking: boolean): number {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!ticking) return undefined;

    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);

    return () => {
      window.clearInterval(interval);
    };
  }, [ticking]);

  return nowMs;
}

function useIsObjectiveTruncated({ disabled }: { disabled: boolean }) {
  const [element, setElement] = useState<HTMLSpanElement | null>(null);
  const [isTruncated, setIsTruncated] = useState(false);

  useLayoutEffect(() => {
    if (disabled || !element) return undefined;

    const update = () => {
      const nextIsTruncated = element.scrollWidth > element.clientWidth;
      setIsTruncated((current) => (current === nextIsTruncated ? current : nextIsTruncated));
    };

    update();

    if (typeof ResizeObserver === "undefined") return undefined;

    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [disabled, element]);

  return {
    objectiveRef: setElement,
    isObjectiveTruncated: !disabled && element !== null && isTruncated,
  };
}

function ThreadGoalRowIconButton({
  ariaLabel,
  tooltip,
  disabled,
  loading = false,
  onClick,
  children,
  ariaExpanded,
}: {
  ariaLabel: string;
  tooltip: string;
  disabled?: boolean;
  loading?: boolean;
  onClick?: () => void;
  children: ReactNode;
  ariaExpanded?: boolean;
}) {
  return (
    <NodexTooltip side="top" tooltipContent={tooltip}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-expanded={ariaExpanded}
        disabled={disabled || loading}
        className="border-token-border no-drag cursor-interaction flex items-center gap-1 border whitespace-nowrap select-none focus:outline-none disabled:cursor-not-allowed disabled:opacity-40 rounded-full electron:rounded-md text-token-text-tertiary enabled:hover:bg-token-list-hover-background data-[state=open]:bg-token-list-hover-background border-transparent electron:p-1 electron:[&>svg]:icon-sm flex items-center justify-center p-0.5 [&>svg]:icon-2xs"
        onClick={onClick}
      >
        {loading ? <ActivitySpinnerIcon className="icon-2xs" /> : children}
      </button>
    </NodexTooltip>
  );
}

function ThreadGoalEditDialog({
  initialObjective,
  open,
  pending,
  onOpenChange,
  onSubmit,
}: {
  initialObjective: string;
  open: boolean;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (objective: string) => Promise<void>;
}) {
  const intl = useIntl();
  const [objective, setObjective] = useState(initialObjective);

  const [previousInput, setPreviousInput] = useState({ initialObjective, open });
  if (previousInput.initialObjective !== initialObjective || previousInput.open !== open) {
    setPreviousInput({ initialObjective, open });
    if (open) setObjective(initialObjective);
  }

  const trimmedObjective = objective.trim();
  const canSave =
    !pending && trimmedObjective.length > 0 && trimmedObjective !== initialObjective.trim();

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSave) return;
    await onSubmit(trimmedObjective);
  };

  return (
    <NodexDialog open={open} onOpenChange={onOpenChange}>
      <NodexDialogContent>
        <NodexDialogForm onSubmit={handleSubmit}>
          <NodexDialogHeader>
            <NodexDialogTitle className="flex items-center gap-2">
              <GoalTargetIcon className="icon-2xs text-token-input-placeholder-foreground/80" />
              <span>{getThreadGoalMessage("composer.threadGoal.editDialog.title", intl)}</span>
            </NodexDialogTitle>
            <NodexDialogDescription className="sr-only">
              {getThreadGoalMessage("composer.threadGoal.editDialog.ariaLabel", intl)}
            </NodexDialogDescription>
          </NodexDialogHeader>
          <NodexDialogBody>
            <textarea
              rows={3}
              className="min-h-[240px] w-full resize-none rounded-2xl border border-token-border bg-token-input-background px-3 py-2 text-token-input-foreground shadow-sm outline-none focus:ring-1 focus:ring-token-focus-border"
              autoFocus
              aria-label={getThreadGoalMessage("composer.threadGoal.editDialog.ariaLabel", intl)}
              value={objective}
              disabled={pending}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
              onInput={(event) => {
                setObjective(event.currentTarget.value);
              }}
            />
          </NodexDialogBody>
          <NodexDialogFooter>
            <NodexDialogAction disabled={pending} onClick={() => onOpenChange(false)}>
              {getThreadGoalMessage("composer.threadGoal.editDialog.cancel", intl)}
            </NodexDialogAction>
            <NodexDialogAction tone="primary" type="submit" disabled={!canSave}>
              {getThreadGoalMessage("composer.threadGoal.editDialog.save", intl)}
            </NodexDialogAction>
          </NodexDialogFooter>
        </NodexDialogForm>
      </NodexDialogContent>
    </NodexDialog>
  );
}

export function ThreadGoalStatusRow({
  goal,
  actions,
}: {
  goal: ConversationGoal;
  actions: Pick<
    ThreadStageActions,
    "onPauseGoal" | "onResumeGoal" | "onClearGoal" | "onReadGoalObjective" | "onSaveGoalObjective"
  >;
}) {
  const intl = useIntl();
  const [expandedObjective, setExpandedObjective] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<GoalRowPendingAction>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [editInitialObjective, setEditInitialObjective] = useState("");

  const isExpanded = expandedObjective === goal.objective;
  const { objectiveRef, isObjectiveTruncated } = useIsObjectiveTruncated({
    disabled: isExpanded,
  });
  const nowMs = useThreadGoalNowMs(goal.working);
  const toggleTarget = conversationGoalToggleTarget(goal);
  const toggleAction = toggleTarget === "paused" ? actions.onPauseGoal : actions.onResumeGoal;
  const clearGoal = goal.controls.clear ? actions.onClearGoal : undefined;
  const { onReadGoalObjective: readObjective, onSaveGoalObjective: saveObjective } = actions;
  const canEdit = goal.controls.edit && Boolean(readObjective && saveObjective);
  const metaText = resolveThreadGoalMetaText(goal, nowMs, intl);
  const canExpand = isObjectiveTruncated || isExpanded || goal.lastCheck !== null;

  const isBusy = pendingAction !== null;

  const runGoalAction = async (
    action: Exclude<GoalRowPendingAction, null>,
    run: () => Promise<void>,
    errorMessage: Parameters<typeof getThreadGoalMessage>[0],
  ) => {
    setPendingAction(action);
    return runWithCleanup(run, {
      onError: () => {
        toast.danger(getThreadGoalMessage(errorMessage, intl));
      },
      cleanup: () => {
        setPendingAction(null);
      },
    });
  };

  const handleOpenEdit = async () => {
    if (!readObjective) return;
    setPendingAction("edit");
    return runWithCleanup(
      async () => {
        setEditInitialObjective(await readObjective(goal.objective));
        setEditOpen(true);
      },
      {
        onError: () => {
          setEditInitialObjective(goal.objective);
          setEditOpen(true);
        },
        cleanup: () => {
          setPendingAction(null);
        },
      },
    );
  };

  const handleSaveEdit = async (objective: string) => {
    if (!saveObjective) return;
    return runGoalAction(
      "edit",
      async () => {
        await saveObjective(objective);
        setEditOpen(false);
      },
      "composer.threadGoal.editSaveError",
    );
  };

  const toggleTooltip =
    toggleTarget === "paused"
      ? getThreadGoalMessage("composer.threadGoal.pauseTooltip", intl)
      : getThreadGoalMessage("composer.threadGoal.resumeTooltip", intl);
  const toggleLabel =
    toggleTarget === "paused"
      ? getThreadGoalMessage("composer.threadGoal.pause", intl)
      : getThreadGoalMessage("composer.threadGoal.resume", intl);

  return (
    <div
      className="flex min-w-0 flex-col"
      data-thread-goal-status-row="true"
      data-thread-goal-status={goal.status}
    >
      <div className="relative min-w-0 overflow-clip text-token-foreground">
        <div className="flex items-center justify-between gap-2 px-3 py-row-y">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <GoalTargetIcon className="icon-2xs shrink-0 text-token-input-placeholder-foreground/70" />
            <div className="text-size-chat flex min-w-0 flex-1 items-center overflow-hidden leading-4">
              <span className="shrink-0 text-token-foreground">
                {formatThreadGoalStatusLabel(goal.status, intl)}
              </span>
              <span
                ref={objectiveRef}
                className="ml-1 min-w-0 truncate text-token-description-foreground"
              >
                {isExpanded ? null : goal.objective}
              </span>
              {metaText ? (
                <span className="ml-1.5 shrink-0 whitespace-nowrap text-token-description-foreground tabular-nums">
                  {!isExpanded && !isObjectiveTruncated ? " | " : null}
                  {metaText}
                </span>
              ) : null}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {canEdit ? (
              <ThreadGoalRowIconButton
                ariaLabel={getThreadGoalMessage("composer.threadGoal.edit", intl)}
                tooltip={getThreadGoalMessage("composer.threadGoal.editTooltip", intl)}
                disabled={isBusy}
                loading={pendingAction === "edit"}
                onClick={() => {
                  void handleOpenEdit();
                }}
              >
                <EditIcon className="icon-2xs" />
              </ThreadGoalRowIconButton>
            ) : null}
            {toggleTarget && toggleAction ? (
              <ThreadGoalRowIconButton
                ariaLabel={toggleLabel}
                tooltip={toggleTooltip}
                disabled={isBusy}
                loading={pendingAction === "status"}
                onClick={() => {
                  void runGoalAction(
                    "status",
                    toggleAction,
                    "composer.threadGoal.statusUpdateError",
                  );
                }}
              >
                {toggleTarget === "paused" ? (
                  <GoalPauseIcon className="icon-2xs" />
                ) : (
                  <GoalResumeIcon className="icon-2xs" />
                )}
              </ThreadGoalRowIconButton>
            ) : null}
            {clearGoal ? (
              <ThreadGoalRowIconButton
                ariaLabel={getThreadGoalMessage("composer.threadGoal.clear", intl)}
                tooltip={getThreadGoalMessage("composer.threadGoal.clearTooltip", intl)}
                disabled={isBusy}
                loading={pendingAction === "clear"}
                onClick={() => {
                  void runGoalAction("clear", clearGoal, "composer.threadGoal.clearError");
                }}
              >
                <DeleteIcon className="icon-2xs" />
              </ThreadGoalRowIconButton>
            ) : null}
            {canExpand ? (
              <ThreadGoalRowIconButton
                ariaLabel={
                  isExpanded
                    ? getThreadGoalMessage("composer.threadGoal.collapseObjective", intl)
                    : getThreadGoalMessage("composer.threadGoal.expandObjective", intl)
                }
                tooltip={
                  isExpanded
                    ? getThreadGoalMessage("composer.threadGoal.collapseObjectiveTooltip", intl)
                    : getThreadGoalMessage("composer.threadGoal.expandObjectiveTooltip", intl)
                }
                ariaExpanded={isExpanded}
                onClick={() => {
                  setExpandedObjective(isExpanded ? null : goal.objective);
                }}
              >
                <GoalChevronRightIcon
                  className={cn("icon-2xs transition-transform", isExpanded && "rotate-90")}
                />
              </ThreadGoalRowIconButton>
            ) : null}
          </div>
        </div>
        {isExpanded ? (
          <div className="text-size-chat max-h-30 overflow-y-auto px-3 pb-2 leading-5 break-words whitespace-pre-wrap text-token-description-foreground">
            {goal.objective}
            {goal.lastCheck ? (
              <p className="mt-1.5">
                <span className="text-token-foreground">
                  {getThreadGoalMessage("composer.threadGoal.lastCheck", intl)}
                </span>{" "}
                {goal.lastCheck}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
      {canEdit ? (
        <ThreadGoalEditDialog
          initialObjective={editInitialObjective || goal.objective}
          open={editOpen}
          pending={pendingAction === "edit"}
          onOpenChange={(open) => {
            if (!open && pendingAction === "edit") return;
            setEditOpen(open);
          }}
          onSubmit={handleSaveEdit}
        />
      ) : null}
    </div>
  );
}
