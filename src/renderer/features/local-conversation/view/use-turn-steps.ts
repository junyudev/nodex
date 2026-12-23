import { useEffect, useMemo, useState } from "react";
import { useIntl } from "@/lib/i18n";
import { chatWaitPhrase } from "@/lib/chat-wait";
import { useTimeReached } from "@/lib/use-elapsed";
import { useSessionWaits } from "@/lib/use-session-waits";
import { formatThreadDoing } from "@/lib/use-thread-now";
import type { CodexConversationTurn } from "../../../lib/types";
import { agentApprovalWaitingStatus, type AgentPendingApproval } from "../agent-approval";
import { useConversationRuntimeOverride } from "../conversation-runtime";
import {
  answersNewRequest,
  buildTurnSteps,
  hasUnfinishedSteps,
  readTurnSteps,
  TURN_STEPS_CARD_DELAY_MS,
  type TurnStepsModel,
} from "../projection/turn-steps";
import { useOptionalLocalConversationThreadScrollController } from "./local-conversation-thread-scroll-controller";
import type { ThreadComposerShellBackgroundAgentRowModel } from "../thread-stage-types";
import type { TurnStepsHold } from "./shared/turn-steps";

const NO_AGENTS: readonly ThreadComposerShellBackgroundAgentRowModel[] = [];

/** A Turn's steps as every surface of its chat shows them, or null while there are none to show. */
export function useTurnSteps({
  turn,
  isLatestTurn,
  pendingApproval,
  awaitsAnswer,
  agents = NO_AGENTS,
}: {
  /** The whole Turn, not one slice of it; null where another slice shows the steps. */
  turn: CodexConversationTurn | null;
  isLatestTurn: boolean;
  pendingApproval: AgentPendingApproval | undefined;
  awaitsAnswer: boolean;
  agents?: readonly ThreadComposerShellBackgroundAgentRowModel[];
}): { readonly model: TurnStepsModel; readonly hold: TurnStepsHold | null } | null {
  const intl = useIntl();
  const sessionId = useConversationRuntimeOverride()?.sessionId ?? null;
  const list = useMemo(() => (turn === null ? null : readTurnSteps(turn.items)), [turn]);
  const turnStatus = turn?.status ?? "completed";
  // Read while the reply still runs, so the card knows how to settle the moment it ends.
  const waits = useSessionWaits(
    list !== null && isLatestTurn && hasUnfinishedSteps(list) ? sessionId : null,
  );
  const wait = turnStatus === "completed" ? waits.live[0] : undefined;
  const awaitsPerson = pendingApproval !== undefined || awaitsAnswer;
  const awaitsOutside = wait !== undefined;
  const agentsAtWork = agents.filter((row) => row.status !== "done").length;
  const startedAtMs = turn?.turnStartedAtMs ?? null;
  const workedLong = useTimeReached(
    startedAtMs === null ? null : startedAtMs + TURN_STEPS_CARD_DELAY_MS,
  );
  const durationMs = turn?.durationMs ?? null;
  // A card that has shown stays, whatever brought it up early.
  const [shown, setShown] = useState(false);
  const brief =
    !shown &&
    turn !== null &&
    (turnStatus === "inProgress"
      ? startedAtMs !== null && !workedLong
      : durationMs !== null && durationMs < TURN_STEPS_CARD_DELAY_MS) &&
    answersNewRequest(turn.items);
  const model = useMemo(
    () =>
      list === null
        ? null
        : buildTurnSteps({
            list,
            turnStatus,
            isLatestTurn,
            awaitsPerson,
            awaitsOutside,
            agentsAtWork,
            brief,
          }),
    [agentsAtWork, awaitsOutside, awaitsPerson, brief, isLatestTurn, list, turnStatus],
  );
  if (!shown && model?.placement === "live") setShown(true);
  if (model === null || model.placement === "early") return null;
  if (model.currentIndex === null || model.steps[model.currentIndex]?.mark !== "waiting")
    return { model, hold: null };
  if (wait !== undefined)
    return { model, hold: { label: chatWaitPhrase(wait), forPerson: false, atComposer: false } };
  // A reply that ended waits for nobody else: the person's answer would have kept it going.
  if (turnStatus === "completed")
    return {
      model,
      hold: {
        label: formatThreadDoing(
          { kind: "waiting" },
          { step: null, liveSubagents: agentsAtWork },
          intl,
        ),
        forPerson: false,
        atComposer: false,
      },
    };
  return {
    model,
    hold: pendingApproval
      ? {
          label: agentApprovalWaitingStatus(null, 0, intl).label,
          forPerson: true,
          atComposer: false,
        }
      : {
          label: intl.formatMessage({
            id: "conversation.turnSteps.waitingForAnswer",
            defaultMessage: "Waiting for your answer",
          }),
          forPerson: true,
          atComposer: true,
        },
  };
}

/** A card that just opened, or that the chat is still following, passes through the edge. */
const OUT_OF_VIEW_SETTLE_MS = 250;

/** Whether an element shows between the top of the chat and its composer. */
export function useInThreadView(element: HTMLElement | null): boolean {
  const scrollElement = useOptionalLocalConversationThreadScrollController()?.scrollElement ?? null;
  const [inView, setInView] = useState(true);
  useEffect(() => {
    if (element === null || scrollElement === null) return;
    if (typeof IntersectionObserver === "undefined") return;
    // The composer floats over the end of the scroll area and reserves its height there.
    const reserved =
      Number.parseFloat(scrollElement.style.getPropertyValue("--thread-scroll-padding-bottom")) ||
      0;
    let leaving: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        const latest = entries.at(-1);
        if (!latest) return;
        clearTimeout(leaving);
        if (latest.intersectionRatio >= 0.5) setInView(true);
        else leaving = setTimeout(() => setInView(false), OUT_OF_VIEW_SETTLE_MS);
      },
      { root: scrollElement, rootMargin: `0px 0px -${reserved}px 0px`, threshold: 0.5 },
    );
    observer.observe(element);
    return () => {
      clearTimeout(leaving);
      observer.disconnect();
    };
  }, [element, scrollElement]);
  return element === null || inView;
}
