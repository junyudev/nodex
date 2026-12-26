import { AsyncQuestionTranscript } from "../composer/async-question-surface";
import { LocalConversationEndResources } from "../local-conversation-end-resources";
import { LocalConversationFollowUps } from "../local-conversation-follow-ups";
import {
  ThreadAutomaticApprovalReviewBlock,
  ThreadAgentActivityGroupBlock,
  ThreadMultiAgentActionBlock,
  ThreadDelegatedTaskBlock,
  ThreadRuntimeNoticeBlock,
  ThreadAssistantActionsBlock,
  ThreadAssistantBodyBlock,
  ThreadContextCompactionBlock,
  ThreadForkedFromConversationBlock,
  ThreadGeneratedImageGalleryBlock,
  ThreadImageViewBlock,
  ThreadMcpServerElicitationBlock,
  ThreadPlanCardBlock,
  ThreadPlanImplementationBlock,
  ThreadReasoningBlock,
  ThreadRecoveryBlock,
  ThreadSubagentActivityInlineGroupBlock,
  ThreadSystemBannerBlock,
  ThreadTurnDiffBlock,
  ThreadToolSurfaceBlock,
  ThreadUserInputResponseCard,
  ThreadUserBubbleBlock,
  ThreadWorktreeInitBlock,
  ThreadWorkedForBlock,
} from "./local-conversation-block-leaves";
import { ThreadRenderBoundary } from "../shared/thread-render-boundary";
import type { CodexConversationChildMembership } from "../../../../lib/types";
import type { ReviewOpenIntent } from "@/features/review/model/review-view-state";
import type {
  ThreadBlockModel,
  ThreadPlanSidePanelState,
  ThreadStageActions,
  UserTurnEdit,
} from "../../thread-stage-types";

interface ThreadBlockRendererProps {
  hostId?: string;
  block: ThreadBlockModel;
  isLatestTurn: boolean;
  isStreamingTurn: boolean;
  isSearchMatch?: boolean;
  isActiveSearchMatch?: boolean;
  projectWorkspacePath?: string | null;
  projectlessOutputDirectory?: string | null;
  childMemberships?: readonly CodexConversationChildMembership[];
  parentModel?: string | null;
  threadCwd?: string | null;
  onEditUserTurn?: (input: UserTurnEdit) => void | Promise<void>;
  onForkFromTurn?: (input: {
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
  allowInProgressTurnDiff?: boolean;
  turnDiffHoverPreviewDisabled?: boolean;
  compactUserMessageActions?: boolean;
  hideUserMessageActions?: boolean;
}

/** One message, tool call or card. When it fails, the rest of its Turn stays readable. */
export function ThreadBlockRenderer(props: ThreadBlockRendererProps) {
  return (
    <ThreadRenderBoundary partKey={props.block.id} streaming={props.isStreamingTurn}>
      <ThreadBlockContent {...props} />
    </ThreadRenderBoundary>
  );
}

function ThreadBlockContent({
  hostId,
  block,
  isLatestTurn,
  isStreamingTurn,
  isSearchMatch = false,
  isActiveSearchMatch = false,
  projectWorkspacePath,
  projectlessOutputDirectory,
  childMemberships,
  parentModel,
  threadCwd,
  onEditUserTurn,
  onForkFromTurn,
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
  allowInProgressTurnDiff = false,
  turnDiffHoverPreviewDisabled = false,
  compactUserMessageActions = false,
  hideUserMessageActions = false,
}: ThreadBlockRendererProps) {
  if (block.type === "agentActivityGroup") {
    return (
      <ThreadAgentActivityGroupBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
        projectWorkspacePath={projectWorkspacePath}
        projectlessOutputDirectory={projectlessOutputDirectory}
        threadCwd={threadCwd}
        onOpenTurnDiffReview={onOpenTurnDiffReview}
        onOpenTurnDiffFileInSidePanel={onOpenTurnDiffFileInSidePanel}
        onOpenThread={onOpenThread}
        onOpenSummaryAutomation={onOpenSummaryAutomation}
        onOpenMcpAppSidePanel={onOpenMcpAppSidePanel}
        turnDiffHoverPreviewDisabled={turnDiffHoverPreviewDisabled}
      />
    );
  }

  if (block.type === "workedFor") {
    return <ThreadWorkedForBlock block={block} />;
  }

  if (
    block.type === "exec" ||
    block.type === "fileChange" ||
    block.type === "mcpToolCall" ||
    block.type === "toolCall" ||
    block.type === "dynamicToolCall" ||
    block.type === "webSearch"
  ) {
    return (
      <ThreadToolSurfaceBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
        projectWorkspacePath={projectWorkspacePath}
        projectlessOutputDirectory={projectlessOutputDirectory}
        threadCwd={threadCwd}
        onOpenTurnDiffReview={onOpenTurnDiffReview}
        onOpenTurnDiffFileInSidePanel={onOpenTurnDiffFileInSidePanel}
        onOpenThread={onOpenThread}
        onOpenSummaryAutomation={onOpenSummaryAutomation}
        onOpenMcpAppSidePanel={onOpenMcpAppSidePanel}
        turnDiffHoverPreviewDisabled={turnDiffHoverPreviewDisabled}
      />
    );
  }

  if (block.type === "automaticApprovalReview") {
    return (
      <ThreadAutomaticApprovalReviewBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
      />
    );
  }

  if (block.type === "multiAgentAction") {
    return (
      <ThreadMultiAgentActionBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
        childMemberships={childMemberships}
        parentModel={parentModel}
        onOpenThread={onOpenThread}
      />
    );
  }

  if (block.type === "delegatedTask") {
    return (
      <ThreadDelegatedTaskBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
        childMemberships={childMemberships}
        onOpenThread={onOpenThread}
        onOpenSubagentsPanel={onOpenSubagentsPanel}
      />
    );
  }

  if (block.type === "runtimeNotice") {
    return (
      <ThreadRuntimeNoticeBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
        childMemberships={childMemberships}
        onOpenThread={onOpenThread}
        onOpenSubagentsPanel={onOpenSubagentsPanel}
      />
    );
  }

  if (block.type === "subagentActivityInlineGroup") {
    return (
      <ThreadSubagentActivityInlineGroupBlock
        hostId={hostId}
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
        onOpenThread={onOpenThread}
        onOpenSubagentsPanel={onOpenSubagentsPanel}
      />
    );
  }

  if (block.type === "turnDiff") {
    return (
      <ThreadTurnDiffBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
        projectWorkspacePath={projectWorkspacePath}
        projectlessOutputDirectory={projectlessOutputDirectory}
        threadCwd={threadCwd}
        onOpenTurnDiffReview={onOpenTurnDiffReview}
        onOpenTurnDiffFileInSidePanel={onOpenTurnDiffFileInSidePanel}
        allowInProgressTurnDiff={allowInProgressTurnDiff}
        turnDiffHoverPreviewDisabled={turnDiffHoverPreviewDisabled}
      />
    );
  }

  if (block.type === "userMessage") {
    return (
      <ThreadUserBubbleBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
        isSearchMatch={isSearchMatch}
        isActiveSearchMatch={isActiveSearchMatch}
        onEditUserTurn={onEditUserTurn}
        onForkFromTurn={onForkFromTurn}
        onOpenSideChat={onOpenSideChat}
        onOpenThread={onOpenThread}
        onOpenSummaryAutomation={onOpenSummaryAutomation}
        threadCwd={threadCwd}
        compactUserMessageActions={compactUserMessageActions}
        hideUserMessageActions={hideUserMessageActions}
      />
    );
  }

  if (block.type === "reasoning") {
    return (
      <ThreadReasoningBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
        threadCwd={threadCwd}
        onOpenPlanInSidePanel={onOpenPlanInSidePanel}
        onClosePlanSidePanel={onClosePlanSidePanel}
        planSidePanelState={planSidePanelState}
      />
    );
  }

  if (block.type === "proposedPlan") {
    return (
      <ThreadPlanCardBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
        threadCwd={threadCwd}
        onOpenPlanInSidePanel={onOpenPlanInSidePanel}
        onClosePlanSidePanel={onClosePlanSidePanel}
        planSidePanelState={planSidePanelState}
      />
    );
  }

  if (block.type === "steered") {
    return null;
  }

  if (block.type === "assistantMessage") {
    const assistantAfter =
      block.assistantAfterBlocks && block.assistantAfterBlocks.length > 0 ? (
        <div className="flex w-full flex-col gap-3" data-assistant-after-blocks={block.id}>
          {block.assistantAfterBlocks.map((assistantAfterBlock) => (
            <ThreadBlockRenderer
              key={assistantAfterBlock.id}
              hostId={hostId}
              block={assistantAfterBlock}
              isLatestTurn={isLatestTurn}
              isStreamingTurn={isStreamingTurn}
              projectWorkspacePath={projectWorkspacePath}
              childMemberships={childMemberships}
              parentModel={parentModel}
              threadCwd={threadCwd}
              onEditUserTurn={onEditUserTurn}
              onForkFromTurn={onForkFromTurn}
              onOpenTurnDiffReview={onOpenTurnDiffReview}
              onOpenTurnDiffFileInSidePanel={onOpenTurnDiffFileInSidePanel}
              onOpenSideChat={onOpenSideChat}
              onOpenThread={onOpenThread}
              onOpenSubagentsPanel={onOpenSubagentsPanel}
              onOpenMcpAppSidePanel={onOpenMcpAppSidePanel}
              onOpenPlanInSidePanel={onOpenPlanInSidePanel}
              onClosePlanSidePanel={onClosePlanSidePanel}
              planSidePanelState={planSidePanelState}
              allowInProgressTurnDiff={allowInProgressTurnDiff}
              turnDiffHoverPreviewDisabled={turnDiffHoverPreviewDisabled}
            />
          ))}
        </div>
      ) : null;
    const body = (
      <ThreadAssistantBodyBlock
        hostId={hostId}
        onOpenThread={onOpenThread}
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
        isSearchMatch={isSearchMatch}
        isActiveSearchMatch={isActiveSearchMatch}
        threadCwd={threadCwd}
        projectWorkspacePath={projectWorkspacePath}
        projectlessOutputDirectory={projectlessOutputDirectory}
        onForkFromTurn={onForkFromTurn}
        onOpenSideChat={onOpenSideChat}
        assistantAfter={assistantAfter}
      />
    );

    if (block.entry.asyncQuestion)
      return (
        <AsyncQuestionTranscript
          threadId={block.entry.threadId}
          questionId={block.entry.asyncQuestion.id}
        >
          {body}
        </AsyncQuestionTranscript>
      );

    // Completion adds actions and output without replacing the assistant document.
    return (
      <div
        className="flex flex-col"
        data-local-conversation-final-assistant={
          block.assistantMessageActions || assistantAfter ? "true" : undefined
        }
      >
        {body}
      </div>
    );
  }

  if (block.type === "assistantActions") {
    return (
      <ThreadAssistantActionsBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
        threadCwd={threadCwd}
        projectlessOutputDirectory={projectlessOutputDirectory}
        onForkFromTurn={onForkFromTurn}
        onOpenSideChat={onOpenSideChat}
      />
    );
  }

  if (block.type === "userInputResponse") {
    return (
      <ThreadUserInputResponseCard
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
      />
    );
  }

  if (block.type === "mcpServerElicitation") {
    return (
      <ThreadMcpServerElicitationBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
      />
    );
  }

  if (block.type === "imageView") {
    return (
      <ThreadImageViewBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
      />
    );
  }

  if (block.type === "turnOutputs") {
    return (
      <LocalConversationEndResources
        resources={block.resources}
        hostId={hostId ?? "local"}
        cwd={threadCwd}
        workspaceRoot={projectWorkspacePath}
      />
    );
  }

  if (block.type === "turnFollowUps") {
    return <LocalConversationFollowUps pageIds={block.pageIds} />;
  }

  if (block.type === "generatedImageGallery") {
    return (
      <ThreadGeneratedImageGalleryBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
      />
    );
  }

  if (block.type === "hook") return null;

  if (block.type === "planImplementation") {
    return (
      <ThreadPlanImplementationBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
      />
    );
  }

  if (block.type === "forkedFromConversation") {
    return (
      <ThreadForkedFromConversationBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
        onOpenThread={onOpenThread}
      />
    );
  }

  if (block.type === "contextCompaction") {
    return (
      <ThreadContextCompactionBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
      />
    );
  }

  if (block.type === "worktreeInit") {
    return (
      <ThreadWorktreeInitBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
      />
    );
  }

  if (block.type === "streamError" || block.type === "systemError") {
    return (
      <ThreadRecoveryBlock
        block={block}
        isLatestTurn={isLatestTurn}
        isStreamingTurn={isStreamingTurn}
      />
    );
  }

  return (
    <ThreadSystemBannerBlock
      block={block}
      isLatestTurn={isLatestTurn}
      isStreamingTurn={isStreamingTurn}
    />
  );
}
