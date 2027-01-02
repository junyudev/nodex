import { useEffect, useMemo, useState } from "react";
import { useIntl, type IntlShape } from "@/lib/i18n";
import { chatWaitPhrase, waitingForPhrase } from "@/lib/chat-wait";
import { useLingering, useTimeReached } from "@/lib/use-elapsed";
import { useSessionWaits } from "@/lib/use-session-waits";
import type { AgentRuntimeActivityStore } from "@/lib/agent-runtime-session-activity";
import type { SessionLiveIndicator } from "@/lib/session-execution";
import { formatThreadDoing, useThreadNow } from "@/lib/use-thread-now";
import type { CodexConversationTurn } from "../../../lib/types";
import { AGENT_APPROVAL_WAITING, type AgentPendingApproval } from "../agent-approval";
import { useOwnBackgroundWork } from "../agent-runtime-background-tasks";
import {
  agentRuntimeTurnStatus,
  agentRuntimeTurnStep,
} from "../agent-runtime-transcript-projection";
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

/** An Agent takes a moment to go on once a command it left running ends; the card stays for it. */
const BACKGROUND_WAKE_MS = 5_000;

/** What a reply leaves running is reported apart from its end, and may arrive just after it. */
const REPLY_END_SETTLE_MS = 400;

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
  const heldSessionId =
    list !== null && isLatestTurn && hasUnfinishedSteps(list) ? sessionId : null;
  const waits = useSessionWaits(heldSessionId);
  const background = useLingering(
    useOwnBackgroundWork(heldSessionId, turn?.threadId ?? null),
    BACKGROUND_WAKE_MS,
  );
  const wait = turnStatus === "completed" ? waits.live[0] : undefined;
  const awaitsPerson = pendingApproval !== undefined || awaitsAnswer;
  const awaitsOutside = wait !== undefined;
  const agentsAtWork = agents.filter((row) => row.status !== "done").length;
  const backgroundAtWork = background !== null;
  const justEnded =
    useLingering(turnStatus === "inProgress" ? true : null, REPLY_END_SETTLE_MS) !== null &&
    turnStatus === "completed";
  const settling =
    justEnded &&
    !awaitsOutside &&
    !backgroundAtWork &&
    agentsAtWork === 0 &&
    list?.steps.some((step) => step.status !== "completed") === true;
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
            turnStatus: settling ? "inProgress" : turnStatus,
            isLatestTurn,
            awaitsPerson,
            awaitsOutside,
            agentsAtWork,
            backgroundAtWork,
            brief,
          }),
    [
      agentsAtWork,
      awaitsOutside,
      awaitsPerson,
      backgroundAtWork,
      brief,
      isLatestTurn,
      list,
      settling,
      turnStatus,
    ],
  );
  if (!shown && model?.placement === "live") setShown(true);
  if (model === null || model.placement === "early") return null;
  return {
    model,
    hold: describeTurnStepsHold(
      model,
      {
        turnStatus,
        wait: wait === undefined ? null : chatWaitPhrase(wait, intl),
        background,
        agentsAtWork,
        needsApproval: pendingApproval !== undefined,
      },
      intl,
    ),
  };
}

/** Why a Turn's current step is not moving, in the words beneath it; null while it moves. */
function describeTurnStepsHold(
  model: TurnStepsModel,
  facts: {
    readonly turnStatus: CodexConversationTurn["status"];
    readonly wait: string | null;
    readonly background: string | null;
    readonly agentsAtWork: number;
    readonly needsApproval: boolean;
  },
  intl: IntlShape,
): TurnStepsHold | null {
  if (model.currentIndex === null || model.steps[model.currentIndex]?.mark !== "waiting")
    return null;
  if (facts.wait !== null) return { label: facts.wait, forPerson: false, atComposer: false };
  // A reply that ended waits for nobody else: the person's answer would have kept it going.
  if (facts.turnStatus === "completed")
    return {
      label:
        facts.background !== null && facts.agentsAtWork === 0
          ? waitingForPhrase(facts.background, intl)
          : formatThreadDoing(
              { kind: "waiting" },
              { step: null, liveSubagents: facts.agentsAtWork },
              intl,
            ),
      forPerson: false,
      atComposer: false,
    };
  return facts.needsApproval
    ? { label: intl.formatMessage(AGENT_APPROVAL_WAITING), forPerson: true, atComposer: false }
    : {
        label: intl.formatMessage({
          id: "conversation.turnSteps.waitingForAnswer",
          defaultMessage: "Waiting for your answer",
        }),
        forPerson: true,
        atComposer: true,
      };
}

/**
 * The steps a chat is on, by the same rules, for a card that speaks of the chat from elsewhere.
 * Undefined until they are read, and null when the chat has none to show, as once its work is done.
 */
export function useChatSteps({
  sessionId,
  threadId,
  status,
  wait,
  activityStore,
}: {
  readonly sessionId: string;
  /** The chat's own thread, not a side chat's or a subagent's. */
  readonly threadId: string;
  readonly status: SessionLiveIndicator | null;
  /** What the chat waits for while nothing runs, in words. */
  readonly wait: string | null;
  readonly activityStore?: AgentRuntimeActivityStore;
}): { readonly model: TurnStepsModel; readonly hold: TurnStepsHold | null } | null | undefined {
  const intl = useIntl();
  const now = useThreadNow(threadId, status !== null);
  const background = useOwnBackgroundWork(sessionId, threadId, activityStore);
  if (now === undefined) return undefined;
  if (!now?.steps) return null;
  const turnStatus = agentRuntimeTurnStatus(now.runStatus);
  const model = buildTurnSteps({
    list: { goal: null, steps: now.steps.map(agentRuntimeTurnStep) },
    turnStatus,
    isLatestTurn: true,
    awaitsPerson: status === "waiting" || status === "approval",
    awaitsOutside: wait !== null,
    // Work goes on without a Run and without a command of its own: an Agent it started does it.
    agentsAtWork: status === "background" && background === null ? 1 : 0,
    backgroundAtWork: background !== null,
    // Someone looking at the chat wants its steps however new they are.
    brief: false,
  });
  if (model.placement !== "live") return null;
  return {
    model,
    hold: describeTurnStepsHold(
      model,
      { turnStatus, wait, background, agentsAtWork: 0, needsApproval: status === "approval" },
      intl,
    ),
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
