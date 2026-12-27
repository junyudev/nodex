import { motion } from "motion/react";
import { useState, type ComponentType, type ReactNode, type Ref } from "react";
import {
  ActivitySpinnerIcon,
  DownArrowIcon,
  StepDoneIcon,
  StepFailedIcon,
  StepPendingIcon,
  StepRunningIcon,
  StepStoppedIcon,
  StepWaitingIcon,
} from "@/components/shared/icons";
import { defineMessages, useIntl, type IntlShape } from "@/lib/i18n";
import { useResolvedReducedMotion } from "@/lib/use-reduced-motion";
import { formatThreadDoing, threadPlanProgress, useThreadNow } from "@/lib/use-thread-now";
import { cn } from "@/lib/utils";
import type { CodexConversationChildMembership } from "../../../../../shared/types";
import {
  glanceTurnSteps,
  windowTurnSteps,
  type TurnStepMark,
  type TurnStepsModel,
} from "../../projection/turn-steps";
import type {
  ThreadComposerShellBackgroundAgentRowModel,
  ThreadStageActions,
} from "../../thread-stage-types";
import { SubagentAvatar } from "./subagent-avatar";

/** Why the current step is not moving, in the words beneath it. */
export interface TurnStepsHold {
  readonly label: string;
  /** The work goes on once the person answers. */
  readonly forPerson: boolean;
  /** The composer is asking for that answer, so nothing beside it needs to say so again. */
  readonly atComposer: boolean;
}

const MARK_LABELS = defineMessages({
  done: { id: "conversation.turnSteps.done", defaultMessage: "Done" },
  running: { id: "conversation.turnSteps.running", defaultMessage: "In progress" },
  waiting: { id: "conversation.turnSteps.waiting", defaultMessage: "Waiting" },
  stopped: { id: "conversation.turnSteps.stopped", defaultMessage: "Stopped" },
  pending: { id: "conversation.turnSteps.pending", defaultMessage: "Not started" },
  delegated: {
    id: "conversation.turnSteps.delegated",
    defaultMessage: "With a subagent",
  },
  failed: { id: "conversation.turnSteps.failed", defaultMessage: "Didn’t finish" },
});

const MARK_ICONS: Record<
  Exclude<TurnStepMark, "running" | "delegated">,
  ComponentType<{ className?: string }>
> = {
  done: StepDoneIcon,
  waiting: StepWaitingIcon,
  stopped: StepStoppedIcon,
  pending: StepPendingIcon,
  failed: StepFailedIcon,
};

function StepMark({
  mark,
  forPerson = false,
  taskThreadId = null,
}: {
  mark: TurnStepMark;
  forPerson?: boolean;
  /** Who does a delegated step. Its picture stands still, so only the Turn's own step turns. */
  taskThreadId?: string | null;
}) {
  const intl = useIntl();
  const reducedMotion = useResolvedReducedMotion();
  let icon: ReactNode;
  if (mark === "running")
    icon = (
      <ActivitySpinnerIcon
        icon={StepRunningIcon}
        animationDurationMs={1_600}
        className="size-3.5"
      />
    );
  else if (mark === "delegated")
    icon = taskThreadId === null ? null : <SubagentAvatar seed={taskThreadId} />;
  else {
    const Icon = MARK_ICONS[mark];
    icon = <Icon className="size-3.5" />;
  }
  return (
    <motion.span
      key={mark}
      role="img"
      aria-label={intl.formatMessage(MARK_LABELS[mark])}
      className={cn(
        "flex size-3.5 shrink-0 items-center justify-center",
        mark === "running" && "text-token-foreground",
        mark === "failed" && "text-token-error-foreground",
        mark === "waiting" && forPerson && "text-token-warning-foreground",
        ((mark === "waiting" && !forPerson) || mark === "stopped") && "text-token-text-secondary",
        (mark === "done" || mark === "pending") && "text-token-text-tertiary",
      )}
      initial={reducedMotion ? false : { opacity: 0, scale: 0.8 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.15, ease: "easeOut" }}
    >
      {icon}
    </motion.span>
  );
}

const DETAIL_CLASS = "text-size-chat-sm flex min-w-0 text-token-text-tertiary";

/** The delegated Agent doing a step, and what it is on: the step it lists itself, else its action. */
function StepAgentLine({
  threadId,
  name,
  failed,
  live,
  onOpenThread,
}: {
  threadId: string;
  name: string | null;
  failed: boolean;
  live: boolean;
  onOpenThread: ThreadStageActions["onOpenThread"] | undefined;
}) {
  const intl = useIntl();
  const follow = live && !failed;
  const now = useThreadNow(follow ? threadId : null, follow);
  const doing = failed
    ? intl.formatMessage(MARK_LABELS.failed)
    : follow
      ? (threadPlanProgress(now)?.step ??
        (now?.doing ? formatThreadDoing(now.doing, { step: null, liveSubagents: 0 }, intl) : null))
      : null;
  const line = [name, doing].filter(Boolean).join(" · ");
  if (line === "") return null;
  if (!onOpenThread) return <div className={DETAIL_CLASS}>{line}</div>;
  return (
    <button
      type="button"
      className={cn(
        DETAIL_CLASS,
        "max-w-full cursor-interaction rounded-sm text-left hover:text-token-foreground focus-visible:ring-1 focus-visible:ring-token-focus-border focus-visible:outline-none",
      )}
      onClick={() => {
        void onOpenThread(threadId);
      }}
    >
      <span className="min-w-0 truncate">{line}</span>
    </button>
  );
}

function HiddenStepsRow({ label, onShow }: { label: string; onShow: () => void }) {
  return (
    <li className="ps-6">
      <button
        type="button"
        className="text-size-chat-sm cursor-interaction rounded-sm text-token-text-tertiary hover:text-token-foreground focus-visible:ring-1 focus-visible:ring-token-focus-border focus-visible:outline-none"
        onClick={onShow}
      >
        {label}
      </button>
    </li>
  );
}

/** How finished work speaks of its steps in the row it folds into. */
export function formatFoldedTurnSteps(model: TurnStepsModel, intl: IntlShape): string {
  const total = model.steps.length;
  return model.doneCount === total
    ? intl.formatMessage(
        {
          id: "conversation.turnSteps.folded",
          defaultMessage: "{total, plural, one {# step} other {# steps}}",
        },
        { total },
      )
    : intl.formatMessage(
        {
          id: "conversation.turnSteps.foldedUnfinished",
          defaultMessage: "{done} of {total, plural, one {# step} other {# steps}}",
        },
        { done: intl.formatNumber(model.doneCount), total },
      );
}

const NO_AGENTS: readonly ThreadComposerShellBackgroundAgentRowModel[] = [];
const NO_MEMBERSHIPS: readonly CodexConversationChildMembership[] = [];

/** What a Turn is doing: its goal and its steps, with its own Agent's step told apart. */
export function TurnStepsCard({
  model,
  hold = null,
  agents = NO_AGENTS,
  childMemberships = NO_MEMBERSHIPS,
  onOpenThread,
  focusStepRef,
}: {
  model: TurnStepsModel;
  hold?: TurnStepsHold | null;
  agents?: readonly ThreadComposerShellBackgroundAgentRowModel[];
  childMemberships?: readonly CodexConversationChildMembership[];
  onOpenThread?: ThreadStageActions["onOpenThread"];
  focusStepRef?: Ref<HTMLLIElement>;
}) {
  const intl = useIntl();
  const [showAll, setShowAll] = useState(false);
  const total = model.steps.length;
  const { start, end } = showAll
    ? { start: 0, end: total }
    : windowTurnSteps(total, model.focusIndex);
  return (
    <section
      aria-label={intl.formatMessage({
        id: "conversation.turnSteps.label",
        defaultMessage: "Steps",
      })}
      data-turn-steps={model.placement}
      className="text-size-chat flex flex-col gap-2 rounded-xl px-3.5 py-3 ring-[0.5px] ring-inset ring-token-border"
    >
      {model.goal ? (
        <p className="m-0 break-words text-pretty text-token-foreground">{model.goal}</p>
      ) : null}
      <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
        {start > 0 ? (
          <HiddenStepsRow
            label={intl.formatMessage(
              {
                id: "conversation.turnSteps.earlier",
                defaultMessage: "{count, plural, one {# earlier step} other {# earlier steps}}",
              },
              { count: start },
            )}
            onShow={() => setShowAll(true)}
          />
        ) : null}
        {model.steps.slice(start, end).map((step, offset) => {
          const index = start + offset;
          const { mark, taskThreadId } = step;
          const byAgent = taskThreadId !== null && (mark === "delegated" || mark === "failed");
          return (
            <li
              key={index}
              ref={index === model.focusIndex ? focusStepRef : undefined}
              aria-current={index === model.currentIndex ? "step" : undefined}
              data-step-mark={mark}
              className="flex min-w-0 items-start gap-2.5"
            >
              <span className="flex h-[1lh] shrink-0 items-center">
                <StepMark mark={mark} forPerson={hold?.forPerson} taskThreadId={taskThreadId} />
              </span>
              <div className="flex min-w-0 flex-1 flex-col">
                <span
                  className={cn(
                    "break-words",
                    mark === "running" || mark === "waiting" || mark === "delegated"
                      ? "text-token-foreground"
                      : "text-token-text-secondary",
                  )}
                >
                  {step.text}
                </span>
                {mark === "waiting" && hold !== null ? (
                  <div className={DETAIL_CLASS}>{hold.label}</div>
                ) : null}
                {byAgent ? (
                  <StepAgentLine
                    threadId={taskThreadId}
                    name={
                      agents.find((row) => row.conversationId === taskThreadId)?.displayName ??
                      childMemberships.find(({ threadId }) => threadId === taskThreadId)
                        ?.displayName ??
                      null
                    }
                    failed={mark === "failed"}
                    live={model.placement === "live"}
                    onOpenThread={onOpenThread}
                  />
                ) : null}
              </div>
            </li>
          );
        })}
        {end < total ? (
          <HiddenStepsRow
            label={intl.formatMessage(
              {
                id: "conversation.turnSteps.more",
                defaultMessage: "{count, plural, one {# more step} other {# more steps}}",
              },
              { count: total - end },
            )}
            onShow={() => setShowAll(true)}
          />
        ) : null}
      </ol>
    </section>
  );
}

/** Which step of how many. */
function StepPosition({ index, total }: { index: number; total: number }) {
  const intl = useIntl();
  return (
    <span
      data-turn-steps-position="true"
      className="shrink-0 whitespace-nowrap text-token-text-secondary tabular-nums"
    >
      {intl.formatMessage(
        { id: "conversation.turnSteps.position", defaultMessage: "{number} / {total}" },
        { number: intl.formatNumber(index + 1), total: intl.formatNumber(total) },
      )}
    </span>
  );
}

/**
 * The steps on a small card beside other facts about the chat: the one the work is on and its
 * neighbours, a line each, so the card keeps its height while the work moves along. The marks share
 * a column with the facts' 16px icons.
 */
export function TurnStepsGlance({
  model,
  hold = null,
}: {
  model: TurnStepsModel;
  hold?: TurnStepsHold | null;
}) {
  const intl = useIntl();
  const total = model.steps.length;
  const { start, end } = glanceTurnSteps(total, model.focusIndex);
  return (
    <ol
      aria-label={intl.formatMessage({
        id: "conversation.turnSteps.label",
        defaultMessage: "Steps",
      })}
      className="m-0 flex list-none flex-col gap-0.5 p-0 text-sm leading-5"
    >
      {model.steps.slice(start, end).map((step, offset) => {
        const index = start + offset;
        const { mark } = step;
        return (
          <li
            key={index}
            aria-current={index === model.currentIndex ? "step" : undefined}
            data-step-mark={mark}
            className="flex min-w-0 items-start gap-1.5"
          >
            <span className="flex h-5 w-4 shrink-0 items-center justify-center">
              <StepMark mark={mark} forPerson={hold?.forPerson} taskThreadId={step.taskThreadId} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 gap-3">
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    mark === "running" || mark === "waiting" || mark === "delegated"
                      ? "text-token-foreground"
                      : "text-token-text-secondary",
                  )}
                >
                  {step.text}
                </span>
                {index === model.focusIndex && end - start < total ? (
                  <StepPosition index={index} total={total} />
                ) : null}
              </div>
              {mark === "waiting" && hold !== null ? (
                <div className="truncate text-xs leading-4 text-token-text-tertiary">
                  {hold.label}
                </div>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Where the work stands, for where the card is out of sight: its own step, or whom it awaits.
 * It takes the place of the footer's catch-up arrow, so it carries that arrow and its name.
 */
export function TurnStepsPillContent({
  model,
  hold = null,
  onReturn,
}: {
  model: TurnStepsModel;
  hold?: TurnStepsHold | null;
  onReturn: () => void;
}) {
  const intl = useIntl();
  const index = model.currentIndex;
  const step = index === null ? undefined : model.steps[index];
  if (step === undefined && model.awaitedAgents === 0) return null;
  let text: string;
  if (step === undefined)
    text = formatThreadDoing(
      { kind: "waiting" },
      { step: null, liveSubagents: model.awaitedAgents },
      intl,
    );
  else text = hold === null || hold.atComposer ? step.text : hold.label;
  return (
    <button
      type="button"
      data-turn-steps="pill"
      // The pill's padding around the step answers a click too, up to whatever stands beside it.
      className="group/return text-size-chat relative flex max-w-full min-w-0 cursor-interaction items-center gap-1.5 rounded-sm before:absolute before:-inset-y-1.5 before:-start-3 before:-end-1 focus-visible:ring-1 focus-visible:ring-token-focus-border focus-visible:outline-none [:last-child>&]:before:-end-3"
      onClick={onReturn}
    >
      <StepMark mark={step?.mark ?? "waiting"} forPerson={hold?.forPerson} />
      <span className="max-w-80 min-w-0 truncate text-token-foreground">{text}</span>
      {index === null ? null : <StepPosition index={index} total={model.steps.length} />}
      <span
        role="img"
        aria-label={intl.formatMessage({
          id: "conversation.footer.scrollToLatest",
          defaultMessage: "Scroll to latest message",
        })}
        className="flex shrink-0 text-token-text-secondary group-hover/return:text-token-foreground"
      >
        <DownArrowIcon className="size-3.5" />
      </span>
    </button>
  );
}
