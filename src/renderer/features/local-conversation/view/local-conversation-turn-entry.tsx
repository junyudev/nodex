import { getIntl, useIntl } from "@/lib/i18n";
import { useAgentApprovals } from "../use-agent-approvals";
import { PendingApprovalRow } from "./shared/pending-approval-row";
import { toast } from "@/components/ui/toast";
import { useCodexConversationValue } from "../local-conversation-store";
import { memo, useLayoutEffect, useMemo, useState, type RefCallback } from "react";
import type { CodexConversationChildMembership } from "../../../lib/types";
import type { ReviewOpenIntent } from "@/features/review/model/review-view-state";
import { selectTurnRenderModel } from "../projection/build-turn-render-model";
import {
  isNormalizedConversationTurnEntry,
  type ConversationTurnListEntry,
  type VisibleConversationTurnEntry,
} from "../selectors";
import {
  CodexTranscriptTurnEntityContext,
  CodexTranscriptTurnStatusContext,
  useAreTurnStepsContinued,
  useCodexTranscriptTurn,
} from "../normalized-transcript-hooks";
import { isCodexTimelineTurnEntry } from "../projection/normalized-timeline-entries";
import { LocalConversationTimelinePromotion } from "./local-conversation-timeline-promotion";
import { LocalConversationTimelineImage } from "./local-conversation-timeline-image";
import { LocalConversationTimelineCreatedThreads } from "./local-conversation-timeline-created-threads";
import { LocalConversationTimelineSubagent } from "./local-conversation-timeline-subagent";
import type {
  ThreadComposerShellBackgroundAgentRowModel,
  ThreadPlanSidePanelState,
  ThreadStageActions,
  UserTurnEdit,
} from "../thread-stage-types";
import { ThreadTurn } from "./local-conversation-thread-turn";
import { LocalConversationAboveComposerPortal } from "./local-conversation-above-composer-portal";
import { useMcpServerStatuses } from "../../../lib/use-mcp-queries";
import { useCodexMcpApps } from "../use-codex-mcp-apps";
import { ThreadTimestampSeparator } from "./shared/thread-timestamp-separator";
import { areStepsUnderWay } from "../projection/turn-steps";
import { formatFoldedTurnSteps, TurnStepsCard, TurnStepsPillContent } from "./shared/turn-steps";
import { useOptionalLocalConversationThreadScrollController } from "./local-conversation-thread-scroll-controller";
import { useInThreadView, useTurnSteps } from "./use-turn-steps";
import { useTurnEndResources } from "../use-turn-end-resources";
import { LocalConversationEndResources } from "./local-conversation-end-resources";
import { useShowSubagentActivity } from "./subagent-activity-visibility";

interface LocalConversationTurnEntryProps {
  conversationId: string;
  childMemberships?: readonly CodexConversationChildMembership[];
  parentModel?: string | null;
  backgroundAgentRows?: readonly ThreadComposerShellBackgroundAgentRowModel[];
  entry: ConversationTurnListEntry;
  cwd: string | null;
  persistedCollapsed?: boolean;
  onSetCollapsed?: (collapsed: boolean) => void;
  canEditTurnUserPrefix: boolean;
  userTurnEditRefusal?: string;
  canForkTurn: boolean;
  projectWorkspacePath?: string | null;
  projectlessOutputDirectory?: string | null;
  threadCwd?: string | null;
  onEditUserTurn?: (input: UserTurnEdit) => void | Promise<void>;
  onForkTurnMessage?: (input: {
    threadId: string;
    turnId: string;
    message: string;
    isLatestTurn: boolean;
  }) => void | Promise<void>;
  onOpenTurnDiffReview?: (intent: ReviewOpenIntent) => void | Promise<void>;
  onOpenTurnDiffFileInSidePanel?: ThreadStageActions["onOpenTurnDiffFileInSidePanel"];
  onOpenSideChat?: ThreadStageActions["onOpenSideChat"];
  onOpenThread?: ThreadStageActions["onOpenThread"];
  onOpenSubagentsPanel?: ThreadStageActions["onOpenSubagentsPanel"];
  onOpenSummaryAutomation?: ThreadStageActions["onOpenSummaryAutomation"];
  onOpenMcpAppSidePanel?: ThreadStageActions["onOpenMcpAppSidePanel"];
  onOpenPlanInSidePanel?: ThreadStageActions["onOpenPlanInSidePanel"];
  onClosePlanSidePanel?: ThreadStageActions["onClosePlanSidePanel"];
  planSidePanelState?: ThreadPlanSidePanelState | null;
  turnDiffHoverPreviewDisabled?: boolean;
  onRendered?: (turnId: string) => void;
  onContentCommitted?: (turnKey: string) => void;
  latestTurnFollowContentRef?: RefCallback<HTMLDivElement>;
}

function LocalConversationTurnEntryComponent({
  conversationId,
  childMemberships,
  parentModel,
  backgroundAgentRows,
  entry,
  persistedCollapsed,
  onSetCollapsed,
  canEditTurnUserPrefix,
  userTurnEditRefusal,
  canForkTurn,
  projectWorkspacePath,
  projectlessOutputDirectory,
  threadCwd,
  onEditUserTurn,
  onForkTurnMessage,
  onOpenTurnDiffReview,
  onOpenTurnDiffFileInSidePanel,
  onOpenSideChat,
  onOpenThread,
  onOpenSubagentsPanel,
  onOpenSummaryAutomation,
  onOpenMcpAppSidePanel,
  onOpenPlanInSidePanel,
  onClosePlanSidePanel,
  planSidePanelState,
  turnDiffHoverPreviewDisabled = false,
  onRendered,
  onContentCommitted,
  latestTurnFollowContentRef,
}: LocalConversationTurnEntryProps) {
  const entityKey = isNormalizedConversationTurnEntry(entry) ? entry.historyEntityKey : null;
  const turn = useCodexTranscriptTurn(
    entityKey,
    isNormalizedConversationTurnEntry(entry) ? null : entry.turn,
    isCodexTimelineTurnEntry(entry) ? entry.timelineSlice : undefined,
  );
  const approvals = useAgentApprovals();
  const approvalRunId = turn?.turnId;
  const pendingApprovals = approvals.pending.filter(
    (approval) =>
      approval.runId === approvalRunId || (approval.runId === null && entry.isMostRecentTurn),
  );
  const includeApprovals =
    !isCodexTimelineTurnEntry(entry) || entry.timelineSlice.includeTurnExtras;
  const materializedEntry = useMemo<VisibleConversationTurnEntry | null>(() => {
    if (!turn) return null;
    const outgoingSteers = entry.outgoingSteerItems;
    let items =
      approvals.suppressedItemIds.size > 0
        ? turn.items.filter((item) => !approvals.suppressedItemIds.has(item.itemId))
        : turn.items;
    if (outgoingSteers?.length) items = [...items, ...outgoingSteers];
    return {
      ...entry,
      turn:
        items === turn.items ? turn : { ...turn, items, itemIds: items.map((item) => item.itemId) },
    };
  }, [entry, turn, approvals.suppressedItemIds]);
  const isTimelineEntry = isCodexTimelineTurnEntry(entry);
  const allowUserActions = !isTimelineEntry || entry.timelineUserActions;
  const includeTurnExtras = !isTimelineEntry || entry.timelineSlice.includeTurnExtras;
  const resourceTurn = useCodexTranscriptTurn(
    isTimelineEntry && includeTurnExtras ? entityKey : null,
    turn,
  );
  const goalTimeUsedSeconds = useCodexConversationValue(conversationId, (conversation) => {
    if (!includeTurnExtras || entry.turnId == null || !conversation) return undefined;
    if (conversation.goal?.achievedTurnId === entry.turnId)
      return conversation.goal.timeUsedSeconds ?? undefined;
    return conversation.canonicalState?.completedThreadGoalTurnId === entry.turnId
      ? conversation.completedThreadGoal?.timeUsedSeconds
      : undefined;
  });
  const hostId = useCodexConversationValue(
    conversationId,
    (conversation) => conversation?.canonicalState?.hostId ?? "local",
  );
  const { resources, endResourcePaths } = useTurnEndResources({
    turn: resourceTurn,
    hostId,
    cwd: threadCwd,
    projectlessOutputDirectory,
    includeResources: includeTurnExtras,
  });
  onRendered?.(entry.turnKey);
  const { data: mcpApps } = useCodexMcpApps();
  const { data: mcpServerStatuses } = useMcpServerStatuses();
  const showSubagentActivity = useShowSubagentActivity();
  const turnModel = useMemo(
    () =>
      materializedEntry
        ? selectTurnRenderModel({
            entry: materializedEntry,
            goalTimeUsedSeconds,
            hostId,
            canEditTurnUserPrefix: allowUserActions && canEditTurnUserPrefix,
            ...(allowUserActions && userTurnEditRefusal ? { userTurnEditRefusal } : {}),
            canForkTurn: allowUserActions && canForkTurn,
            canOpenSubagents: Boolean(onOpenThread),
            showSubagentActivity,
            backgroundAgents:
              isTimelineEntry && entry.timelineDedicatedSubagentThreadIds
                ? backgroundAgentRows?.filter(
                    (row) =>
                      !entry.timelineDedicatedSubagentThreadIds?.includes(row.conversationId),
                  )
                : backgroundAgentRows,
            cwd: threadCwd,
            projectlessOutputDirectory,
            mcpApps,
            mcpServerStatuses: mcpServerStatuses ?? null,
            endResourcePaths,
            endResources: isTimelineEntry ? undefined : resources,
            workSegment: isTimelineEntry ? entry.timelineSlice.work : undefined,
          })
        : null,
    [
      goalTimeUsedSeconds,
      hostId,
      allowUserActions,
      canEditTurnUserPrefix,
      userTurnEditRefusal,
      canForkTurn,
      onOpenThread,
      showSubagentActivity,
      backgroundAgentRows,
      materializedEntry,
      mcpApps,
      mcpServerStatuses,
      projectlessOutputDirectory,
      threadCwd,
      endResourcePaths,
      resources,
      isTimelineEntry,
      entry,
    ],
  );

  const intl = useIntl();
  const scrollController = useOptionalLocalConversationThreadScrollController();
  const [focusStep, setFocusStep] = useState<HTMLLIElement | null>(null);
  const focusStepInView = useInThreadView(focusStep);
  const stepsContinued = useAreTurnStepsContinued(entry.turnId);
  const steps = useTurnSteps({
    turn: includeTurnExtras && !stepsContinued ? resourceTurn : null,
    isLatestTurn: entry.isMostRecentTurn,
    pendingApproval: pendingApprovals[0],
    awaitsAnswer: turnModel?.isBlocked === true,
    agents: backgroundAgentRows,
  });

  useLayoutEffect(() => {
    if (!turn) return;
    onContentCommitted?.(entry.turnKey);
  }, [entry.turnKey, onContentCommitted, turn]);

  if (!turn || !turnModel) return null;
  return (
    <CodexTranscriptTurnEntityContext.Provider value={entityKey}>
      <CodexTranscriptTurnStatusContext.Provider
        value={isCodexTimelineTurnEntry(entry) ? entry.timelineSlice.presentationStatus : undefined}
      >
        <LocalConversationAboveComposerPortal
          blocks={turnModel.aboveComposerBlocks ?? []}
          steps={
            steps === null || focusStepInView || !areStepsUnderWay(steps.model) ? null : (
              <TurnStepsPillContent
                model={steps.model}
                hold={steps.hold}
                onReturn={() => scrollController?.catchUpToLatestTurn()}
              />
            )
          }
          conversationId={conversationId}
          isLatestTurn={entry.isMostRecentTurn}
          isStreamingTurn={turn.status === "inProgress"}
          projectWorkspacePath={projectWorkspacePath}
          projectlessOutputDirectory={projectlessOutputDirectory}
          threadCwd={threadCwd}
          onOpenTurnDiffReview={onOpenTurnDiffReview}
          onOpenTurnDiffFileInSidePanel={onOpenTurnDiffFileInSidePanel}
          onOpenSideChat={onOpenSideChat}
          onOpenThread={onOpenThread}
          onOpenSummaryAutomation={onOpenSummaryAutomation}
          onOpenMcpAppSidePanel={onOpenMcpAppSidePanel}
          onOpenPlanInSidePanel={onOpenPlanInSidePanel}
          onClosePlanSidePanel={onClosePlanSidePanel}
          planSidePanelState={planSidePanelState}
          turnDiffHoverPreviewDisabled={turnDiffHoverPreviewDisabled}
        />
        {entry.timestampSeparatorAtMs == null ? null : (
          <ThreadTimestampSeparator sentAtMs={entry.timestampSeparatorAtMs} />
        )}
        <div data-content-search-turn-key={entry.turnKey} data-virtualized-turn-content="true">
          <ThreadTurn
            turn={turnModel}
            agentBodyEnd={
              includeApprovals && pendingApprovals.length > 0 ? (
                <div className="flex flex-col gap-2">
                  {pendingApprovals.map((approval) => (
                    <PendingApprovalRow
                      key={approval.requestId}
                      approval={approval}
                      responding={approvals.responding.has(approval.requestId)}
                      disabled={approvals.held.has(approval.requestId)}
                      onRespond={(requestId, response) => {
                        void approvals.runtime
                          ?.respond(requestId, response)
                          .catch((error: unknown) => {
                            toast.danger(
                              error instanceof Error
                                ? error.message
                                : getIntl().formatMessage({
                                    id: "conversation.turnEntry.answerApprovalFailed",
                                    defaultMessage: "Could not answer approval",
                                  }),
                            );
                          });
                      }}
                    />
                  ))}
                </div>
              ) : null
            }
            steps={
              steps === null
                ? null
                : {
                    placement: steps.model.placement,
                    unfolded: persistedCollapsed === false,
                    foldedLabel: formatFoldedTurnSteps(steps.model, intl),
                    card: (
                      <TurnStepsCard
                        model={steps.model}
                        hold={steps.hold}
                        agents={backgroundAgentRows}
                        childMemberships={childMemberships}
                        onOpenThread={onOpenThread}
                        focusStepRef={setFocusStep}
                      />
                    ),
                  }
            }
            hostId={hostId}
            mcpApps={mcpApps}
            agentBodyCollapsed={persistedCollapsed ?? turnModel.defaultAgentBodyCollapsed}
            onAgentBodyCollapsedChange={(turnKey, collapsed) => {
              if (turnKey !== entry.turnKey) return;
              onSetCollapsed?.(collapsed);
            }}
            projectWorkspacePath={projectWorkspacePath}
            projectlessOutputDirectory={projectlessOutputDirectory}
            childMemberships={childMemberships}
            parentModel={parentModel}
            threadCwd={threadCwd}
            onEditUserTurn={onEditUserTurn}
            onForkFromTurn={onForkTurnMessage}
            onOpenTurnDiffReview={onOpenTurnDiffReview}
            onOpenTurnDiffFileInSidePanel={onOpenTurnDiffFileInSidePanel}
            onOpenSideChat={onOpenSideChat}
            onOpenThread={onOpenThread}
            onOpenSubagentsPanel={onOpenSubagentsPanel}
            onOpenSummaryAutomation={onOpenSummaryAutomation}
            onOpenMcpAppSidePanel={onOpenMcpAppSidePanel}
            onOpenPlanInSidePanel={onOpenPlanInSidePanel}
            onClosePlanSidePanel={onClosePlanSidePanel}
            planSidePanelState={planSidePanelState}
            turnDiffHoverPreviewDisabled={turnDiffHoverPreviewDisabled}
            latestTurnFollowContentRef={latestTurnFollowContentRef}
          />
        </div>
      </CodexTranscriptTurnStatusContext.Provider>
    </CodexTranscriptTurnEntityContext.Provider>
  );
}

/** Inline presentations subscribe to their native item before any Turn materialization. */
function LocalConversationEndResourcesEntry(props: LocalConversationTurnEntryProps) {
  const { entry } = props;
  const turn = useCodexTranscriptTurn(
    isNormalizedConversationTurnEntry(entry) ? entry.historyEntityKey : null,
    isNormalizedConversationTurnEntry(entry) ? null : entry.turn,
  );
  const hostId = useCodexConversationValue(
    props.conversationId,
    (conversation) => conversation?.canonicalState?.hostId ?? "local",
  );
  const { resources } = useTurnEndResources({
    turn,
    hostId,
    cwd: props.threadCwd,
    projectlessOutputDirectory: props.projectlessOutputDirectory,
    includeResources: true,
  });
  props.onRendered?.(entry.turnKey);
  return (
    <div data-content-search-skip="true" data-virtualized-turn-content="true">
      <LocalConversationEndResources
        resources={resources}
        hostId={hostId}
        cwd={props.threadCwd}
        workspaceRoot={props.projectlessOutputDirectory}
      />
    </div>
  );
}

function LocalConversationTurnEntrySurface(props: LocalConversationTurnEntryProps) {
  const { entry } = props;
  if (isCodexTimelineTurnEntry(entry) && entry.timelineWholeItem?.type === "createdThreads") {
    props.onRendered?.(entry.turnKey);
    return (
      <LocalConversationTimelineCreatedThreads entry={entry} onOpenThread={props.onOpenThread} />
    );
  }
  if (isCodexTimelineTurnEntry(entry) && entry.timelineWholeItem?.type === "subagentActivity") {
    props.onRendered?.(entry.turnKey);
    return (
      <LocalConversationTimelineSubagent
        entry={entry}
        backgroundAgentRows={props.backgroundAgentRows}
        onOpenThread={props.onOpenThread}
        onOpenSubagentsPanel={props.onOpenSubagentsPanel}
      />
    );
  }
  if (isCodexTimelineTurnEntry(entry) && entry.timelineEndResources)
    return <LocalConversationEndResourcesEntry {...props} />;
  if (isCodexTimelineTurnEntry(entry) && entry.timelineWholeItem?.type === "generatedImage") {
    props.onRendered?.(entry.turnKey);
    return <LocalConversationTimelineImage entry={entry} />;
  }
  if (
    isCodexTimelineTurnEntry(entry) &&
    entry.timelinePresentation &&
    entry.timelinePresentation.type !== "wholeItem"
  ) {
    props.onRendered?.(entry.turnKey);
    return <LocalConversationTimelinePromotion entry={entry} cwd={props.threadCwd ?? props.cwd} />;
  }
  return <LocalConversationTurnEntryComponent {...props} />;
}

export const LocalConversationTurnEntry = memo(
  LocalConversationTurnEntrySurface,
  (left, right) =>
    left.conversationId === right.conversationId &&
    left.childMemberships === right.childMemberships &&
    left.parentModel === right.parentModel &&
    left.backgroundAgentRows === right.backgroundAgentRows &&
    (isNormalizedConversationTurnEntry(left.entry)
      ? left.entry === right.entry
      : !isNormalizedConversationTurnEntry(right.entry) && left.entry.turn === right.entry.turn) &&
    left.entry.outgoingSteerItems === right.entry.outgoingSteerItems &&
    left.entry.requests === right.entry.requests &&
    left.entry.turnKey === right.entry.turnKey &&
    left.entry.turnSearchKey === right.entry.turnSearchKey &&
    left.entry.timestampSeparatorAtMs === right.entry.timestampSeparatorAtMs &&
    left.entry.isMostRecentTurn === right.entry.isMostRecentTurn &&
    left.cwd === right.cwd &&
    left.persistedCollapsed === right.persistedCollapsed &&
    left.onSetCollapsed === right.onSetCollapsed &&
    left.canEditTurnUserPrefix === right.canEditTurnUserPrefix &&
    left.userTurnEditRefusal === right.userTurnEditRefusal &&
    left.canForkTurn === right.canForkTurn &&
    left.projectWorkspacePath === right.projectWorkspacePath &&
    left.projectlessOutputDirectory === right.projectlessOutputDirectory &&
    left.threadCwd === right.threadCwd &&
    left.onEditUserTurn === right.onEditUserTurn &&
    left.onForkTurnMessage === right.onForkTurnMessage &&
    left.onOpenTurnDiffReview === right.onOpenTurnDiffReview &&
    left.onOpenTurnDiffFileInSidePanel === right.onOpenTurnDiffFileInSidePanel &&
    left.onOpenSideChat === right.onOpenSideChat &&
    left.onOpenThread === right.onOpenThread &&
    left.onOpenSubagentsPanel === right.onOpenSubagentsPanel &&
    left.onOpenMcpAppSidePanel === right.onOpenMcpAppSidePanel &&
    left.onOpenPlanInSidePanel === right.onOpenPlanInSidePanel &&
    left.onClosePlanSidePanel === right.onClosePlanSidePanel &&
    left.planSidePanelState === right.planSidePanelState &&
    left.turnDiffHoverPreviewDisabled === right.turnDiffHoverPreviewDisabled &&
    left.onRendered === right.onRendered &&
    left.onContentCommitted === right.onContentCommitted &&
    left.latestTurnFollowContentRef === right.latestTurnFollowContentRef,
);
