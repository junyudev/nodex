import { readItemClientId } from "../../../conversation-launch/outgoing-message-owner";
import { HeldMessageNotice, useHeldMessage } from "../../../conversation-launch/held-message";
import {
  OutgoingMessageStatus,
  useSlowOutgoingMessage,
} from "../../../conversation-launch/outgoing-message-status";
import { FormattedMessage, defineMessage, useIntl, type IntlShape } from "@/lib/i18n";
import { UserMessagePageReferences } from "../shared/user-message-page-references";
import { MessageModsStatus, settledMessageMods, showsMessageMods } from "../shared/message-mods";
import { ThreadTextSelectionAttachments } from "../thread-text-selection-attachments";
import { ResponseAnnotationContext } from "../response-annotation-context";
import { AssistantMessageActionsRow } from "../shared/assistant-message-actions";
import { LocalConversationCreatedThreadCards } from "../local-conversation-created-thread-cards";
import { readAssistantCreatedThreadResults } from "../../projection/assistant-created-thread-results";
import { useCreatedThreadSourceAeon } from "../../created-thread-host-hooks";
import { HookStatsIndicator } from "../shared/hook-stats-indicator";
import { TurnUsageHoverCard } from "../shared/usage-card";
import { useCallback, useContext, useEffect, type ReactNode } from "react";
import { motion } from "motion/react";
import { SendIcon } from "@/components/shared/icons/generic-icons";
import {
  ForkIcon,
  GoalTargetIcon,
  HooksIcon,
  QueuePendingInfoIcon,
} from "@/components/shared/icons";
import { MarkdownRenderer } from "../shared/markdown/markdown-renderer";
import { CodexTranscriptTurnEntityContext } from "../../normalized-transcript-hooks";
import { useConversationVisualizationContext } from "../inline-visualization-context";
import { AutomaticApprovalReviewSurface } from "../shared/automatic-approval-review-surface";
import { MultiAgentActionSurface } from "../shared/multi-agent-action-surface";
import { DelegatedTaskGroup, RuntimeNoticeRow } from "../shared/delegated-task-row";
import { WorkflowRunActivity } from "../shared/workflow-run-activity";
import { AnswerModerationNotice } from "../shared/answer-moderation-notice";
import { codexAnswerModerationWithholdsText } from "../../../../../shared/codex-answer-moderation";
import {
  AgentHandoffDivider,
  ContextClearedDivider,
  TranscriptDivider,
} from "../shared/transcript-divider";
import { ContextCompactionSurface } from "../shared/context-compaction-surface";
import { ImageViewSurface } from "../shared/image-view-surface";
import { NO_STEP_IMAGES, StepImageStrip } from "../shared/step-images";
import { NO_UNAVAILABLE_IMAGES } from "../shared/unavailable-image";
import { ImportedMarkdownImagesProvider } from "../shared/imported-markdown-images";
import { GeneratedImageGallery } from "../shared/generated-image-gallery";
import { CompletedRequestActivitySurface } from "../shared/completed-request-activity-surface";
import { PlanMessage } from "../shared/plan-message";
import { ThoughtDisclosure, ThoughtLivePreview, ThoughtRow } from "../shared/thought-surface";
import {
  SubagentActivityDetails,
  SubagentActivityInline,
} from "../shared/subagent-activity-inline";
import { TurnDiffSurface } from "../shared/turn-diff-surface";
import {
  CopyMessageActionButton,
  EditMessageIcon,
  MessageTimestamp,
  ThreadActionIconButton,
  ThreadMessageActionRow,
  USER_COPY_FEEDBACK_MS,
} from "../shared/thread-message-actions";
import { getToolComponent, type ToolComponentProps } from "../shared/tools/get-tool-component";
import { GenericToolCall } from "../shared/tools/generic-tool-call";
import { NativeSessionHandoffToolCall } from "../shared/tools/native-session-handoff-tool-call";
import { NativeAutomationToolCall } from "../shared/tools/native-automation-tool-call";
import { isNativeAutomationUpdate } from "../../projection/tool-metadata/native-automation-update";
import { CommandToolCall } from "../shared/tools/command-tool-call";
import { FileChangeToolCall } from "../shared/tools/file-change-tool-call";
import { WebSearchToolCall } from "../shared/tools/web-search-tool-call";
import { McpToolCall } from "../shared/tools/mcp-tool-call";
import { DynamicToolCall } from "../shared/tools/dynamic-tool-call";
import { LazyToolOutput } from "../shared/tools/lazy-tool-output";
import { DynamicToolCallSummary } from "../shared/tools/dynamic-tool-call";
import { WorktreeInitActivityList } from "../shared/tools/worktree-init-activity-list";
import {
  JsonBlock,
  ThreadActivityDisclosureHeader,
  ThreadActivityDisclosureRegion,
  ThreadActivityShell,
  ThreadActivitySteps,
  useThreadActivityDisclosureState,
} from "../shared/tools/tool-primitives";
import {
  ToolActivityIcon,
  resolveToolActivityEntryIcon,
  resolveToolActivityIconKey,
  resolveToolActivitySprite,
} from "../shared/tools/tool-call-icons";
import {
  ActivityGroupHeaderLabel,
  useActivityOpeningLabel,
  type ActivityHeaderModel,
} from "../shared/tools/activity-group-header-label";
import { MessageText } from "@/components/message/message-document";
import {
  CODEX_THREAD_ACCORDION_TRANSITION,
  CODEX_THREAD_DIVIDER_ENTER_ANIMATE,
  CODEX_THREAD_DIVIDER_ENTER_INITIAL,
} from "../shared/thread-motion";
import { ConversationRecoverySurface } from "../shared/conversation-recovery-surface";
import { useConversationRecoveryActions } from "../conversation-recovery-actions";
import { AnsweredUserInputBlock } from "../composer/request-cards/answered-user-input-block";
import { AutomationAttribution, ConversationAttribution } from "../shared/conversation-attribution";
import {
  UserAttachmentStrip,
  UserMessageImageGallery,
  UserMessageImageReference,
} from "../shared/user-message-attachments";
import { NfmImagePlaceholderContext } from "@/components/board/nfm-renderer";
import type { ImagePlaceholderReference } from "../../../../../shared/message-agent-input";
import { useWorkedForLabelText } from "../shared/use-worked-for-label";
import type { CodexWorktreeInitActivity } from "../../../../lib/codex-worktree-init-activity";
import type {
  CodexConversationChildMembership,
  CodexConversationItem,
  CodexUserAttachment,
} from "../../../../lib/types";
import type { ReviewOpenIntent } from "@/features/review/model/review-view-state";
import { resolveCodexThreadDetailLevel } from "../../../../lib/codex-thread-settings";
import {
  isAssistantStreamingDebugEnabled,
  logAssistantStreamingDebugState,
} from "../../../../lib/assistant-streaming-debug";
import { useCodexThreadSettings } from "../../../../lib/use-codex-thread-settings";
import { cn } from "../../../../lib/utils";
import { DEFAULT_CODEX_HOST_ID } from "../../../../../shared/codex-host";
import { resolveCompletedMcpServerElicitationView } from "../../projection/mcp-server-elicitation-view";
import { buildHookFeedbackSettingsHref } from "../../projection/hook-feedback-settings";
import { resolveHookFeedbackSettingsTarget } from "../../../../lib/codex-hooks-route";
import { formatThreadAgentActivityCompletedSummaryPart } from "../../projection/agent-activity-v2-summary";
import {
  asFollowingClause,
  summarizeRepeatedNodexCalls,
} from "../../../../../shared/tool-activity/nodex-tool-activity";
import type {
  ThreadBlockModel,
  ThreadAgentActivityCompletedSummaryPart,
  ThreadPlanSidePanelState,
  ThreadStageActions,
  ThreadSubagentActivityInlineRowModel,
  ThreadTranscriptBlockModel,
  ThreadWorkedForBlockModel,
  UserTurnEdit,
} from "../../thread-stage-types";
import { THREAD_VISUAL_TOKENS } from "./local-conversation-visual-tokens";
import { outgoingMessageEntranceRef } from "../../../conversation-launch/outgoing-message-entrance";
import { useResolvedReducedMotion } from "@/lib/use-reduced-motion";
import { formatThoughtLabel, sumThoughtDurations } from "../../thread-thought-label";
import { useHookFeedbackSettingsNavigation } from "../hook-feedback-settings-navigation";
import { useLocalConversationUserTurnEditDraft } from "../local-conversation-thread-view-state";
import { openUserTurnEditDraft, userTurnEditDraftImages } from "../user-turn-edit-draft";
import { UserMessageEditForm } from "../shared/user-message-edit-form";
import {
  useCodexTranscriptBlock,
  useCodexTranscriptDelegatedTaskEntries,
  useCodexTranscriptReasoningHeading,
} from "../../normalized-transcript-hooks";
import { THOUGHT_STATUS_FALLBACK_MESSAGE } from "../../../../../shared/thought-presentation";

export interface ThreadLeafBlockProps {
  hostId?: string;
  block: ThreadTranscriptBlockModel;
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
  assistantAfter?: ReactNode;
  compactUserMessageActions?: boolean;
  hideUserMessageActions?: boolean;
}

export interface ThreadSpecialBlockProps {
  block: ThreadBlockModel;
  isLatestTurn: boolean;
  isStreamingTurn: boolean;
  projectWorkspacePath?: string | null;
  projectlessOutputDirectory?: string | null;
  childMemberships?: readonly CodexConversationChildMembership[];
  parentModel?: string | null;
  threadCwd?: string | null;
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
}

function UserMessageGoalStatus() {
  const intl = useIntl();
  return (
    <div className="ms-1 mr-1 flex items-center gap-2">
      <GoalTargetIcon className="icon-2xs shrink-0 text-token-description-foreground" />
      <span className="text-token-description-foreground text-xs">
        {intl.formatMessage({
          id: "conversation.blockLeaves.sentAsGoal",
          defaultMessage: "Sent as goal",
        })}
      </span>
    </div>
  );
}

function UserMessageHookStatus({
  href,
  onOpen,
  blocked = false,
}: {
  href: string;
  onOpen?: () => void;
  blocked?: boolean;
}) {
  const intl = useIntl();
  return (
    <a
      href={href}
      className="text-size-chat-sm inline-flex cursor-interaction items-center gap-1 rounded-md px-1 py-0.5 !text-token-description-foreground hover:!text-token-foreground"
      onClick={(event) => {
        if (!onOpen) return;
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          return;
        event.preventDefault();
        onOpen();
      }}
    >
      {blocked ? (
        <QueuePendingInfoIcon aria-hidden className="icon-2xs shrink-0" />
      ) : (
        <HooksIcon aria-hidden className="icon-2xs shrink-0" />
      )}
      <span>
        {blocked
          ? intl.formatMessage({
              id: "conversation.blockLeaves.hookBlocked",
              defaultMessage: "Hook blocked this message",
            })
          : intl.formatMessage({
              id: "conversation.blockLeaves.hookFeedback",
              defaultMessage: "Hook feedback",
            })}
      </span>
    </a>
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null) return null;
  return value as Record<string, unknown>;
}

function humanizeBlockType(type: ThreadBlockModel["type"], intl: IntlShape): string {
  switch (type) {
    case "streamError":
      return intl.formatMessage({
        id: "conversation.blockLeaves.streamError",
        defaultMessage: "Stream error",
      });
    case "systemError":
      return intl.formatMessage({
        id: "conversation.blockLeaves.systemError",
        defaultMessage: "System error",
      });
    case "remoteTaskCreated":
      return intl.formatMessage({
        id: "conversation.blockLeaves.remoteTaskCreated",
        defaultMessage: "Remote task created",
      });
    case "personalityChanged":
      return intl.formatMessage({
        id: "conversation.blockLeaves.personalityChanged",
        defaultMessage: "Personality changed",
      });
    case "forkedFromConversation":
      return intl.formatMessage({
        id: "conversation.blockLeaves.forkedConversation",
        defaultMessage: "Forked conversation",
      });
    case "modelChanged":
      return intl.formatMessage({
        id: "conversation.blockLeaves.modelChanged",
        defaultMessage: "Model changed",
      });
    case "modelRerouted":
      return intl.formatMessage({
        id: "conversation.blockLeaves.modelRerouted",
        defaultMessage: "Model rerouted",
      });
    case "contextCompaction":
      return intl.formatMessage({
        id: "conversation.blockLeaves.contextCompaction",
        defaultMessage: "Context compaction",
      });
    case "worktreeInit":
      return intl.formatMessage({
        id: "conversation.blockLeaves.worktreeInitialization",
        defaultMessage: "Worktree initialization",
      });
    case "automaticApprovalReview":
      return intl.formatMessage({
        id: "conversation.blockLeaves.approvalReview",
        defaultMessage: "Approval review",
      });
    case "autoReviewInterruptionWarning":
      return intl.formatMessage({
        id: "conversation.blockLeaves.autoReviewInterrupted",
        defaultMessage: "Auto-review interrupted",
      });
    case "hook":
      return intl.formatMessage({ id: "conversation.blockLeaves.hook", defaultMessage: "Hook" });
    case "planImplementation":
      return intl.formatMessage({
        id: "conversation.blockLeaves.planImplementation",
        defaultMessage: "Plan implementation",
      });
    case "mcpServerElicitation":
      return intl.formatMessage({
        id: "conversation.blockLeaves.mcpElicitation",
        defaultMessage: "MCP elicitation",
      });
    case "mcpToolCall":
      return intl.formatMessage({
        id: "conversation.blockLeaves.mcpToolCall",
        defaultMessage: "MCP tool call",
      });
    case "multiAgentAction":
      return intl.formatMessage({
        id: "conversation.blockLeaves.multiAgentAction",
        defaultMessage: "Multi-agent action",
      });
    case "delegatedTask":
      return intl.formatMessage({
        id: "conversation.blockLeaves.subagent",
        defaultMessage: "Subagent",
      });
    case "runtimeNotice":
      return intl.formatMessage({
        id: "conversation.blockLeaves.notice",
        defaultMessage: "Notice",
      });
    case "webSearch":
      return intl.formatMessage({
        id: "conversation.blockLeaves.webSearch",
        defaultMessage: "Web search",
      });
    case "userInputResponse":
      return intl.formatMessage({
        id: "conversation.blockLeaves.userInputResponse",
        defaultMessage: "User input response",
      });
    default:
      return intl.formatMessage({
        id: "conversation.blockLeaves.systemEvent",
        defaultMessage: "System event",
      });
  }
}

function renderCollapsedActivityEntry({
  entry,
  isLatestTurn,
  isStreamingTurn,
  projectWorkspacePath,
  projectlessOutputDirectory,
  threadCwd,
  onOpenTurnDiffReview,
  onOpenTurnDiffFileInSidePanel,
  onOpenThread,
  onOpenSummaryAutomation,
  onOpenMcpAppSidePanel,
  turnDiffHoverPreviewDisabled,
}: {
  entry: Extract<ThreadBlockModel, { type: "agentActivityGroup" }>["entries"][number];
  isLatestTurn: boolean;
  isStreamingTurn: boolean;
  projectWorkspacePath?: string | null;
  projectlessOutputDirectory?: string | null;
  threadCwd?: string | null;
  onOpenTurnDiffReview?: (intent: ReviewOpenIntent) => void | Promise<void>;
  onOpenTurnDiffFileInSidePanel?: ThreadStageActions["onOpenTurnDiffFileInSidePanel"];
  onOpenThread?: ThreadStageActions["onOpenThread"];
  onOpenSummaryAutomation?: ThreadStageActions["onOpenSummaryAutomation"];
  onOpenMcpAppSidePanel?: ThreadStageActions["onOpenMcpAppSidePanel"];
  turnDiffHoverPreviewDisabled?: boolean;
}) {
  const sharedProps = {
    isLatestTurn,
    isStreamingTurn,
    projectWorkspacePath,
    projectlessOutputDirectory,
    threadCwd,
    onOpenTurnDiffReview,
    onOpenTurnDiffFileInSidePanel,
    onOpenThread,
    onOpenSummaryAutomation,
    onOpenMcpAppSidePanel,
    turnDiffHoverPreviewDisabled,
  };

  if (entry.type === "automaticApprovalReview")
    return (
      <ThreadAutomaticApprovalReviewBlock
        block={entry as ThreadTranscriptBlockModel}
        {...sharedProps}
      />
    );
  if (entry.type === "streamError" || entry.type === "systemError")
    return <ThreadRecoveryBlock block={entry as ThreadTranscriptBlockModel} {...sharedProps} />;
  if (entry.type === "contextCompaction")
    return (
      <ThreadContextCompactionBlock block={entry as ThreadTranscriptBlockModel} {...sharedProps} />
    );
  if (entry.type === "reasoning")
    return <ThreadThoughtRowBlock block={entry as ThreadTranscriptBlockModel} {...sharedProps} />;
  if (entry.type === "imageView")
    return <ThreadImageViewBlock block={entry as ThreadTranscriptBlockModel} {...sharedProps} />;
  if (
    entry.type === "exec" ||
    entry.type === "fileChange" ||
    entry.type === "mcpToolCall" ||
    entry.type === "toolCall" ||
    entry.type === "dynamicToolCall" ||
    entry.type === "webSearch"
  ) {
    return <ThreadToolSurfaceBlock block={entry as ThreadTranscriptBlockModel} {...sharedProps} />;
  }

  return null;
}

function formatCompletedActivityPart(
  part: ThreadAgentActivityCompletedSummaryPart,
  index: number,
): string | null {
  return formatThreadAgentActivityCompletedSummaryPart(part, {
    isLeading: index === 0,
  });
}

function CompletedActivitySummaryText({
  parts,
}: {
  parts: readonly ThreadAgentActivityCompletedSummaryPart[];
}) {
  const intl = useIntl();
  const repeatedClauses = summarizeRepeatedNodexCalls(
    intl,
    parts.flatMap((part) =>
      part.kind === "dynamicToolCall" && part.item.entry.dynamicToolCall
        ? [{ ...part.item.entry.dynamicToolCall, completed: true }]
        : [],
    ),
  );
  const labels = parts.flatMap((part, index): Array<{ key: string; content: ReactNode }> => {
    if (part.kind === "dynamicToolCall") {
      const call = part.item.entry.dynamicToolCall;
      if (!call) return [];
      const repeatedClause = repeatedClauses.get(call.callId);
      if (repeatedClause === null) return [];
      if (repeatedClause !== undefined)
        return [
          {
            key: part.key,
            content: index === 0 ? repeatedClause : asFollowingClause(repeatedClause),
          },
        ];
      return [
        {
          key: part.key,
          content: (
            <DynamicToolCallSummary
              call={{ ...call, completed: true }}
              isLeadingSummaryPart={index === 0}
              variant="summary-text"
            />
          ),
        },
      ];
    }
    const label = formatCompletedActivityPart(part, index);
    return label == null ? [] : [{ key: `${part.kind}:${index}`, content: label }];
  });
  if (labels.length === 0)
    return intl.formatMessage({ id: "conversation.blockLeaves.worked", defaultMessage: "Worked" });

  return labels.map(({ key, content }, index) => (
    <span key={key}>
      {index === 0 ? null : ", "}
      {content}
    </span>
  ));
}

/** A thought that names itself fills a gap; the generic thinking label does not. */
function resolveNamedThought(heading: string | null, intl: IntlShape): string | null {
  const named = heading?.trim();
  if (!named) return null;
  return named === intl.formatMessage(THOUGHT_STATUS_FALLBACK_MESSAGE) ? null : named;
}

function useAgentActivityGroupHeaderModel(
  block: Extract<ThreadBlockModel, { type: "agentActivityGroup" }>,
): ActivityHeaderModel {
  const intl = useIntl();
  const latestEntry = block.entries.at(-1) ?? null;
  const isThoughtOnly = block.entries.every((entry) => entry.type === "reasoning");
  const currentThought =
    block.header.kind === "thinking" && latestEntry?.type === "reasoning"
      ? (latestEntry as ThreadTranscriptBlockModel)
      : null;
  const thoughtHeading = useCodexTranscriptReasoningHeading(currentThought);
  const header = block.header;

  if (header.kind === "summary") {
    const iconItem = block.completedHeader.iconItem;
    const descriptor =
      iconItem == null ? null : resolveToolActivityEntryIcon(iconItem, block.mcpApps ?? []);
    return {
      kind: "settled",
      label:
        isThoughtOnly && block.completedHeader.parts.length === 0 ? (
          formatThoughtLabel(
            sumThoughtDurations(block.entries.map((entry) => entry.entry.thought?.durationMs)),
            intl,
          )
        ) : (
          <CompletedActivitySummaryText parts={block.completedHeader.parts} />
        ),
      labelKey: "summary",
      icons: descriptor
        ? { original: <ToolActivityIcon descriptor={descriptor} />, alternate: null }
        : null,
      iconKey: descriptor ? resolveToolActivityIconKey(descriptor) : "none",
      animateIcon: false,
    };
  }

  if (header.kind === "active") {
    const descriptor = resolveToolActivityEntryIcon(header.item, block.mcpApps ?? []);
    const alternate = descriptor ? resolveToolActivitySprite(header.item, descriptor) : null;
    const call = header.item.type === "dynamicToolCall" ? header.item.entry.dynamicToolCall : null;
    return {
      kind: "working",
      label: call ? (
        <DynamicToolCallSummary call={{ ...call, completed: false }} variant="summary-text" />
      ) : (
        header.label
      ),
      labelKey: header.labelKey,
      icons: descriptor
        ? { original: <ToolActivityIcon descriptor={descriptor} />, alternate }
        : NO_ACTIVITY_ICONS,
      iconKey: descriptor ? resolveToolActivityIconKey(descriptor) : "none",
      animateIcon: header.inProgress && alternate != null,
    };
  }

  const namedThought = resolveNamedThought(thoughtHeading ?? header.message, intl);
  if (isThoughtOnly) {
    // A group of thoughts alone reads like the turn's thinking line it replaced.
    const label = namedThought ?? intl.formatMessage(THOUGHT_STATUS_FALLBACK_MESSAGE);
    return {
      kind: "working",
      label,
      labelKey: `thought:${label}`,
      icons: NO_ACTIVITY_ICONS,
      iconKey: "none",
      animateIcon: false,
    };
  }
  if (namedThought != null) {
    return {
      kind: "working",
      label: namedThought,
      labelKey: `thought:${namedThought}`,
      icons: null,
      iconKey: "working",
      animateIcon: false,
    };
  }
  return {
    kind: "between-tools",
    label: intl.formatMessage({
      id: "conversation.blockLeaves.groupWorking",
      defaultMessage: "Working",
    }),
    labelKey: "between-tools",
    icons: null,
    iconKey: "working",
    animateIcon: false,
  };
}

const NO_ACTIVITY_ICONS = { original: null, alternate: null } as const;

export function ThreadAgentActivityGroupBlock({
  block,
  isLatestTurn,
  isStreamingTurn,
  projectWorkspacePath,
  projectlessOutputDirectory,
  threadCwd,
  onOpenTurnDiffReview,
  onOpenTurnDiffFileInSidePanel,
  onOpenThread,
  onOpenSummaryAutomation,
  onOpenMcpAppSidePanel,
  turnDiffHoverPreviewDisabled,
}: ThreadSpecialBlockProps) {
  if (block.type !== "agentActivityGroup") return null;
  return (
    <AgentActivityGroup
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

/**
 * A run of tool work as one line: live, it names the running tool; settled, it summarizes what
 * was done. Opened, the steps hang from a hairline under the header icon at their natural height.
 */
function AgentActivityGroup({
  block,
  isLatestTurn,
  isStreamingTurn,
  projectWorkspacePath,
  projectlessOutputDirectory,
  threadCwd,
  onOpenTurnDiffReview,
  onOpenTurnDiffFileInSidePanel,
  onOpenThread,
  onOpenSummaryAutomation,
  onOpenMcpAppSidePanel,
  turnDiffHoverPreviewDisabled,
}: ThreadSpecialBlockProps & {
  block: Extract<ThreadBlockModel, { type: "agentActivityGroup" }>;
}) {
  const header = useAgentActivityGroupHeaderModel(block);
  const { bindRevealOwner, disclosure, expanded } = useThreadActivityDisclosureState({
    canExpand: block.canExpand,
    isRunning: false,
    revealForSearch: true,
  });
  const { settings } = useCodexThreadSettings();
  const detailLevel = resolveCodexThreadDetailLevel(settings.detailLevel);
  // Folded, the group shows every step's pictures; opened, each shown step shows its own, and the
  // group keeps those of steps it does not show, so no picture leaves view.
  const shownIds = new Set(block.bodyEntries.map((entry) => entry.id));
  const headerImages = expanded
    ? block.entries.flatMap((entry) =>
        !shownIds.has(entry.id) || isToolRowOmitted(entry.entry, detailLevel)
          ? (entry.entry.stepImages ?? [])
          : [],
      )
    : block.stepImages;
  const latestThought = block.entries.findLast((entry) => entry.type === "reasoning") ?? null;
  const openingLabel = useActivityOpeningLabel();
  const label = (
    <ActivityGroupHeaderLabel
      header={header}
      interactive={disclosure !== undefined}
      openingLabel={openingLabel?.label}
      onOpeningLabelExit={openingLabel?.onExit}
    />
  );

  return (
    <ThreadActivityShell
      ref={bindRevealOwner}
      testId="agent-activity-group"
      header={
        <ThreadActivityDisclosureHeader
          disclosure={disclosure}
          media={<StepImageStrip images={headerImages} />}
          toggleTestId="agent-activity-group-toggle"
        >
          {label}
        </ThreadActivityDisclosureHeader>
      }
      body={
        <>
          {expanded || latestThought == null ? null : (
            <ThreadThoughtLivePreview
              block={latestThought as ThreadTranscriptBlockModel}
              active={block.header.kind === "thinking" && block.entries.at(-1) === latestThought}
              isLatestTurn={isLatestTurn}
              isStreamingTurn={isStreamingTurn}
              projectWorkspacePath={projectWorkspacePath}
              threadCwd={threadCwd}
            />
          )}
          {block.canExpand ? (
            <ThreadActivityDisclosureRegion
              expanded={expanded}
              className="-ms-2 ps-2"
              testId="agent-activity-group-body"
            >
              <ThreadActivitySteps>
                {block.bodyEntries.map((entry) => (
                  <div key={entry.id} className="min-w-0 empty:hidden">
                    {renderCollapsedActivityEntry({
                      entry,
                      isLatestTurn,
                      isStreamingTurn,
                      projectWorkspacePath,
                      projectlessOutputDirectory,
                      threadCwd,
                      onOpenTurnDiffReview,
                      onOpenTurnDiffFileInSidePanel,
                      onOpenThread,
                      onOpenSummaryAutomation,
                      onOpenMcpAppSidePanel,
                      turnDiffHoverPreviewDisabled,
                    })}
                  </div>
                ))}
              </ThreadActivitySteps>
            </ThreadActivityDisclosureRegion>
          ) : null}
        </>
      }
    />
  );
}

/** Prose-only detail leaves ordinary MCP calls out of an opened group; their group speaks for them. */
function isToolRowOmitted(item: CodexConversationItem, detailLevel: string): boolean {
  return (
    item.semanticKind === "mcpToolCall" &&
    detailLevel === "STEPS_PROSE" &&
    !isNativeAutomationUpdate(item)
  );
}

/** Keep each renderer's component identity static while sharing the tool routing policy. */
function ToolSurface(props: ToolComponentProps) {
  const component = getToolComponent(props.item);
  if (component === GenericToolCall) return <GenericToolCall {...props} />;
  if (component === NativeSessionHandoffToolCall)
    return <NativeSessionHandoffToolCall {...props} />;
  if (component === NativeAutomationToolCall) return <NativeAutomationToolCall {...props} />;
  if (component === CommandToolCall) return <CommandToolCall {...props} />;
  if (component === FileChangeToolCall) return <FileChangeToolCall {...props} />;
  if (component === WebSearchToolCall) return <WebSearchToolCall {...props} />;
  if (component === McpToolCall) return <McpToolCall {...props} />;
  if (component === DynamicToolCall) return <DynamicToolCall {...props} />;
  return null;
}

export function ThreadToolSurfaceBlock({
  block: inputBlock,
  isStreamingTurn,
  projectWorkspacePath,
  threadCwd,
  onOpenTurnDiffFileInSidePanel,
  onOpenThread,
  onOpenSummaryAutomation,
  onOpenMcpAppSidePanel,
}: ThreadLeafBlockProps) {
  const block = useCodexTranscriptBlock(inputBlock);
  const { settings } = useCodexThreadSettings();
  const item = block.entry;
  const threadDetailLevel = resolveCodexThreadDetailLevel(settings.detailLevel);
  if (isToolRowOmitted(item, threadDetailLevel)) return null;

  if (!getToolComponent(item)) return null;

  return (
    <div data-content-search-item-id={item.rawItemId ?? item.itemId}>
      <ToolSurface
        item={item}
        projectWorkspacePath={projectWorkspacePath ?? undefined}
        threadCwd={threadCwd ?? undefined}
        isTurnCancelled={block.isTurnCancelled === true}
        isStreamingTurn={isStreamingTurn}
        automaticApprovalReviews={block.automaticApprovalReviews ?? []}
        showDiffDetails={threadDetailLevel !== "STEPS_PROSE"}
        onOpenFileInSidePanel={onOpenTurnDiffFileInSidePanel}
        onOpenSummaryAutomation={onOpenSummaryAutomation}
        onOpenThread={onOpenThread}
        onOpenMcpAppSidePanel={onOpenMcpAppSidePanel}
      />
      {item.toolOutputReference ? (
        <LazyToolOutput
          key={`${item.toolOutputReference.sessionId}:${item.toolOutputReference.nativeMessageId}:${item.toolOutputReference.toolUseId}`}
          reference={item.toolOutputReference}
        />
      ) : null}
    </div>
  );
}

export function ThreadTurnDiffBlock({
  block,
  isLatestTurn,
  isStreamingTurn,
  projectWorkspacePath,
  projectlessOutputDirectory,
  threadCwd,
  onOpenTurnDiffReview,
  onOpenTurnDiffFileInSidePanel,
  allowInProgressTurnDiff = false,
  turnDiffHoverPreviewDisabled = false,
}: ThreadLeafBlockProps) {
  const { settings } = useCodexThreadSettings();
  const threadDetailLevel = resolveCodexThreadDetailLevel(settings.detailLevel);
  if (isStreamingTurn && !allowInProgressTurnDiff) return null;
  if (threadDetailLevel === "STEPS_PROSE") return null;

  return (
    <TurnDiffSurface
      item={block.entry}
      isInProgress={isStreamingTurn}
      projectWorkspacePath={projectWorkspacePath ?? undefined}
      threadCwd={threadCwd ?? undefined}
      projectlessOutputDirectory={projectlessOutputDirectory}
      reviewSource={isLatestTurn ? "last-turn" : "selected-turn"}
      onOpenReview={onOpenTurnDiffReview}
      onOpenFileInSidePanel={onOpenTurnDiffFileInSidePanel}
      disableHoverPreview={turnDiffHoverPreviewDisabled}
      deferOffscreenRendering
    />
  );
}

export function ThreadAutomaticApprovalReviewBlock({ block }: ThreadLeafBlockProps) {
  if (block.type !== "automaticApprovalReview") return null;
  return <AutomaticApprovalReviewSurface item={block.entry} />;
}

export function ThreadMultiAgentActionBlock({
  block,
  childMemberships,
  onOpenThread,
  parentModel,
}: ThreadLeafBlockProps) {
  if (block.type !== "multiAgentAction") return null;
  return (
    <MultiAgentActionSurface
      childMemberships={childMemberships}
      items={[block.entry]}
      parentModel={parentModel}
      onOpenThread={onOpenThread}
    />
  );
}

export function ThreadDelegatedTaskBlock({
  block,
  childMemberships,
  onOpenThread,
  onOpenSubagentsPanel,
}: ThreadLeafBlockProps) {
  const entries = useCodexTranscriptDelegatedTaskEntries(
    block.delegatedTaskEntries ?? [block.entry],
  );
  if (block.type !== "delegatedTask") return null;
  const tasks = entries.flatMap((entry) => (entry.delegatedTask ? [entry.delegatedTask] : []));
  const workflow = tasks.length === 1 && tasks[0]?.workflow ? tasks[0] : null;
  if (workflow)
    return (
      <WorkflowRunActivity
        task={workflow}
        parentThreadId={block.entry.threadId}
        membership={childMemberships?.find(
          (child) => child.threadId === (workflow.childThreadId ?? workflow.taskId),
        )}
        onOpenThread={onOpenThread}
      />
    );
  return (
    <DelegatedTaskGroup
      tasks={tasks}
      parentThreadId={block.entry.threadId}
      childMemberships={childMemberships}
      onOpenThread={onOpenThread}
      onOpenSubagentsPanel={onOpenSubagentsPanel}
    />
  );
}

export function ThreadRuntimeNoticeBlock({
  block,
  childMemberships,
  onOpenThread,
  onOpenSubagentsPanel,
}: ThreadLeafBlockProps) {
  if (block.type !== "runtimeNotice") return null;
  const notice = block.entry.runtimeNotice;
  if (notice?.kind === "agentHandoff") return <AgentHandoffDivider notice={notice} />;
  if (notice?.kind === "contextCleared") return <ContextClearedDivider />;
  if (!block.entry.markdownText?.trim()) return null;
  return (
    <RuntimeNoticeRow
      message={block.entry.markdownText}
      notice={block.entry.runtimeNotice}
      childMemberships={childMemberships}
      onOpenThread={onOpenThread}
      onOpenSubagentsPanel={onOpenSubagentsPanel}
    />
  );
}

const EMPTY_SUBAGENT_ACTIVITY_ROWS: readonly ThreadSubagentActivityInlineRowModel[] = [];

function resolveSubagentActivityStatusLabel(
  rows: readonly ThreadSubagentActivityInlineRowModel[],
): string {
  if (rows.some((row) => row.activityStatus === "interrupted")) return "interrupted";
  if (rows.some((row) => row.activityStatus === "updated")) return "updated";
  if (
    rows.length > 0 &&
    rows.every((row) => row.activityStatus === "done" || row.status === "done")
  )
    return "finished";
  return "started working";
}

export function ThreadSubagentActivityInlineGroupBlock({
  block,
  onOpenThread,
  onOpenSubagentsPanel,
  hostId,
}: ThreadLeafBlockProps) {
  const intl = useIntl();
  const rows =
    block.type === "subagentActivityInlineGroup"
      ? (block.subagentActivityRows ?? EMPTY_SUBAGENT_ACTIVITY_ROWS)
      : EMPTY_SUBAGENT_ACTIVITY_ROWS;
  if (block.type !== "subagentActivityInlineGroup") return null;
  if (block.entry.subagentActivity?.isMessage)
    return (
      <div className="flex items-center gap-1.5 text-size-chat text-token-text-secondary select-none">
        <SendIcon className="icon-xs shrink-0" aria-hidden="true" />
        <span>
          {intl.formatMessage(
            {
              id: "conversation.blockLeaves.messageToSubagent",
              defaultMessage: "Sent message to {name}",
            },
            {
              name:
                block.entry.subagentActivity.displayName ??
                intl.formatMessage({
                  id: "conversation.blockLeaves.parent",
                  defaultMessage: "parent",
                }),
            },
          )}
        </span>
      </div>
    );
  return (
    <SubagentActivityInlineRows
      rows={rows}
      statusLabel={block.subagentActivityStatusLabel}
      onOpenThread={onOpenThread}
      onOpenSubagentsPanel={onOpenSubagentsPanel}
      sourceRoot={hostId ? { hostId, threadId: block.entry.threadId } : undefined}
    />
  );
}

export function SubagentActivityInlineRows({
  rows,
  statusLabel: suppliedStatusLabel,
  onOpenThread,
  onOpenSubagentsPanel,
  sourceRoot,
}: {
  readonly rows: readonly ThreadSubagentActivityInlineRowModel[];
  readonly statusLabel?: string;
  readonly onOpenThread?: ThreadStageActions["onOpenThread"];
  readonly onOpenSubagentsPanel?: ThreadStageActions["onOpenSubagentsPanel"];
  readonly sourceRoot?: { readonly hostId: string; readonly threadId: string };
}) {
  const intl = useIntl();
  const statusLabel = suppliedStatusLabel ?? resolveSubagentActivityStatusLabel(rows);
  const sentenceStatus = intl.formatMessage(
    {
      id: "conversation.blockLeaves.subagentActivityStatus",
      defaultMessage:
        "{status, select, interrupted {{count, plural, one {was interrupted} other {were interrupted}}} updated {updated} finished {finished} started {started working} other {{fallback}}}",
    },
    {
      status: statusLabel === "started working" ? "started" : statusLabel,
      count: rows.length,
      fallback: statusLabel,
    },
  );
  const items = rows.map((row) => ({
    id: row.conversationId,
    name: row.displayName,
    seed: row.identityThreadId,
    details: (
      <SubagentActivityDetails
        name={row.displayName}
        status={
          row.status === "done" && row.activityStatus === "interrupted"
            ? intl.formatMessage({
                id: "conversation.blockLeaves.subagentInterrupted",
                defaultMessage: "Interrupted",
              })
            : row.status === "active"
              ? intl.formatMessage({
                  id: "conversation.blockLeaves.subagentWorking",
                  defaultMessage: "Working",
                })
              : row.status === "waiting"
                ? intl.formatMessage({
                    id: "conversation.blockLeaves.subagentWaiting",
                    defaultMessage: "Waiting",
                  })
                : intl.formatMessage({
                    id: "conversation.blockLeaves.subagentDone",
                    defaultMessage: "Done",
                  })
        }
        description={
          row.statusSummary ? (
            <p className="line-clamp-4 break-words">{row.statusSummary}</p>
          ) : undefined
        }
        // A native child runs on its parent's Codex harness.
        agent={
          row.spawnModel
            ? { kind: "codex", providerInstanceId: null, model: row.spawnModel, effort: null }
            : null
        }
        role={row.agentRole}
      />
    ),
    onOpen:
      onOpenThread && row.canOpen
        ? () => {
            void onOpenThread(row.conversationId, {
              ...(sourceRoot ? { hostId: sourceRoot.hostId, sourceRoot } : {}),
              subagent: {
                agentRole: row.agentRole,
                conversationId: row.conversationId,
                diffStats: row.diffStats,
                displayName: row.displayName,
                showInlineActivity: true,
                spawnModel: row.spawnModel,
                status: row.status,
                statusSummary: row.statusSummary,
                ...(row.canInteract === true ? { canInteract: true } : {}),
              },
            });
          }
        : undefined,
  }));
  return (
    <SubagentActivityInline
      items={items}
      statusLabel={sentenceStatus}
      onOpenAll={onOpenSubagentsPanel}
    />
  );
}

/**
 * Attribute messages sent by another source and question replies another Agent gave. A message
 * waits in the queue above the Composer; once it is in the transcript it has been delivered, so
 * it reads as an ordinary message however it arrived.
 */
function UserMessageDeliveryMarkers({
  entry,
  onOpenThread,
  onOpenSummaryAutomation,
}: {
  entry: ThreadLeafBlockProps["block"]["entry"];
  onOpenThread?: ThreadLeafBlockProps["onOpenThread"];
  onOpenSummaryAutomation?: ThreadLeafBlockProps["onOpenSummaryAutomation"];
}) {
  const origin = entry.userMessageOrigin;
  const answeredBy = entry.questionReplies ? entry.respondedBy : undefined;
  const attribution = answeredBy ? (
    <ConversationAttribution
      label={defineMessage({
        id: "conversation.blockLeaves.answeredBy",
        defaultMessage: "Answered by",
      })}
      threadId={answeredBy.senderThreadId}
      onOpenThread={onOpenThread}
    />
  ) : origin?.kind === "agent" ? (
    <ConversationAttribution
      label={defineMessage({
        id: "conversation.blockLeaves.sentBy",
        defaultMessage: "Sent by",
      })}
      threadId={origin.senderThreadId}
      onOpenThread={onOpenThread}
    />
  ) : origin?.kind === "automation" ? (
    <AutomationAttribution
      automationId={origin.automationId}
      onOpenAutomation={onOpenSummaryAutomation}
    />
  ) : origin?.kind === "nodex" ? (
    <span>
      <FormattedMessage id="conversation.blockLeaves.sentByNodex" defaultMessage="Sent by Nodex" />
    </span>
  ) : null;
  if (!attribution) return null;
  return (
    <div
      className="me-1 flex min-w-0 items-center justify-end gap-2 text-xs text-token-text-tertiary"
      data-user-message-origin={answeredBy ? "answering-agent" : origin?.kind}
      data-user-message-intent={entry.userInputIntent}
    >
      {attribution}
    </div>
  );
}

export function UserMessageBubble({
  block,
  isStreamingTurn,
  isSearchMatch = false,
  isActiveSearchMatch = false,
  onEditUserTurn,
  onOpenThread,
  onOpenSummaryAutomation,
  projectWorkspacePath,
  threadCwd,
  compactUserMessageActions = false,
  hideUserMessageActions = false,
}: ThreadLeafBlockProps) {
  const intl = useIntl();
  const content = block.entry.markdownText ?? "";
  const userActions = block.userMessageActions;
  const canEdit = userActions?.canEdit ?? false;
  const isNotSent = block.entry.deliveryStatus === "not-sent";
  // A message on its way looks sent, unless a busy computer keeps it from leaving for long.
  const deliveryLabel =
    block.entry.deliveryStatus === "unknown"
      ? intl.formatMessage({
          id: "conversation.blockLeaves.deliveryUnconfirmed",
          defaultMessage: "Delivery unconfirmed",
        })
      : null;
  // Launch failures never ran a submit hook and must not point users at hook settings.
  const isHookBlocked = isNotSent && block.entry.status !== "failed";
  const isGoalMessage = block.entry.goal === true;
  const isHookFeedback = block.entry.hookFeedback === true;
  const hookSettingsNavigation = useHookFeedbackSettingsNavigation();
  const hookSources = isNotSent
    ? userActions?.hookStats?.blockedSources
    : block.hookFeedbackSources;
  const hookFeedbackSettingsTarget = resolveHookFeedbackSettingsTarget({
    hostId: hookSettingsNavigation?.hostId ?? DEFAULT_CODEX_HOST_ID,
    cwd: threadCwd,
    sources: hookSources,
  });
  const hookFeedbackSettingsHref = buildHookFeedbackSettingsHref({
    hostId: hookFeedbackSettingsTarget.hostId,
    cwd: threadCwd,
    sources: hookSources,
  });
  const hasMessageContent = content.trim().length > 0;
  const clientUserMessageId = readItemClientId(block.entry);
  const slowOutgoing = useSlowOutgoingMessage(
    block.entry.deliveryStatus === "pending" || block.entry.steeringStatus === "pending"
      ? clientUserMessageId
      : null,
  );
  const heldMessage = useHeldMessage(isNotSent ? clientUserMessageId : null);
  const held = heldMessage?.failure?.held;
  const sentMods = block.entry.messageMods;
  // Stop leaves a message with the rewrites it was waiting for.
  const messageMods = sentMods && !isStreamingTurn ? settledMessageMods(sentMods) : sentMods;
  const showsMods = showsMessageMods(messageMods);
  const shouldRenderFooter =
    deliveryLabel !== null ||
    showsMods ||
    slowOutgoing !== null ||
    isNotSent ||
    isGoalMessage ||
    isHookFeedback ||
    ((hasMessageContent || canEdit) && !compactUserMessageActions && !hideUserMessageActions);
  const [editDraft, setEditDraft] = useLocalConversationUserTurnEditDraft(
    block.entry.threadId,
    block.turnId,
  );
  // A draft outlives a moment when the message cannot be edited, such as a Turn running.
  const isEditing = canEdit && editDraft !== null;
  // The opening prompt can reuse its render identity for a different native input.
  // Leave unknown prefixes ineligible rather than anchoring their changing search ordinal.
  const userMessageAnchorIdentity =
    typeof clientUserMessageId === "string"
      ? ["client", clientUserMessageId]
      : block.entry.rawItemId
        ? ["native", block.entry.rawItemId]
        : null;
  const reducedMotion = useResolvedReducedMotion();
  // A message just sent enters from the composer; a steer joins the running reply in place.
  const entranceRef = outgoingMessageEntranceRef(
    typeof clientUserMessageId === "string" ? clientUserMessageId : null,
    block.entry.steeringStatus == null ? "rise" : "fade",
    reducedMotion,
  );

  const submitEdit = useCallback(
    async (edit: Pick<UserTurnEdit, "message" | "images" | "recordings" | "pastedTexts">) => {
      if (!onEditUserTurn || block.turnId === null) return;
      await onEditUserTurn({ threadId: block.entry.threadId, turnId: block.turnId, ...edit });
      setEditDraft(null);
    },
    [block.entry.threadId, block.turnId, onEditUserTurn, setEditDraft],
  );
  const attachments = block.entry.userAttachments ?? NO_USER_ATTACHMENTS;
  const messageBubble = hasMessageContent ? (
    <div
      data-user-message-bubble="true"
      data-client-user-message-id={
        typeof clientUserMessageId === "string" ? clientUserMessageId : undefined
      }
      data-thread-selected-text-target="true"
      className={THREAD_VISUAL_TOKENS.userBubble}
    >
      {block.entry.questionReplies ? (
        <div className="flex flex-col gap-3">
          {block.entry.questionReplies.map((reply) => (
            <div key={reply.questionItemId} className="flex flex-col gap-1">
              <div className="truncate text-sm text-token-text-secondary">{reply.question}</div>
              <MessageText
                text={reply.answer}
                cwd={threadCwd}
                projectWorkspacePath={projectWorkspacePath}
              />
            </div>
          ))}
        </div>
      ) : (
        <MessageText text={content} cwd={threadCwd} projectWorkspacePath={projectWorkspacePath} />
      )}
    </div>
  ) : null;

  return (
    <div
      ref={entranceRef}
      className={cn(
        "flex flex-col items-end gap-2",
        isSearchMatch && THREAD_VISUAL_TOKENS.searchUnitMatched,
        isActiveSearchMatch && THREAD_VISUAL_TOKENS.searchUnitActive,
      )}
      data-conversation-item-key={
        userMessageAnchorIdentity
          ? JSON.stringify([block.entry.threadId, block.turnId, ...userMessageAnchorIdentity])
          : ""
      }
      data-content-search-unit-key={block.searchUnitKey}
    >
      <UserMessagePageReferences references={block.entry.pageReferences ?? []} />
      {block.entry.textSelections ? (
        <div className="flex gap-2">
          <ThreadTextSelectionAttachments context={block.entry.textSelections} />
        </div>
      ) : null}
      <UserMessageImageGallery
        attachments={isEditing ? userTurnEditDraftImages(editDraft) : attachments}
        text={content}
        rewriting={isEditing}
      >
        <NfmImagePlaceholderContext value={renderUserImageReference}>
          <UserAttachmentStrip
            // While the message is rewritten, what can change sits in the form.
            attachments={
              isEditing
                ? attachments.filter((attachment) => attachment.type === "file")
                : attachments
            }
            unavailableImages={block.entry.unavailableImages ?? []}
            preserveMessageIdentity={typeof clientUserMessageId === "string"}
          />
          <div className="group flex w-full flex-col items-end justify-end gap-1">
            <UserMessageDeliveryMarkers
              entry={block.entry}
              onOpenThread={onOpenThread}
              onOpenSummaryAutomation={onOpenSummaryAutomation}
            />
            {isEditing ? (
              <UserMessageEditForm
                draft={editDraft}
                scopeKey={`${block.entry.threadId}:${block.turnId}`}
                onDraftChange={setEditDraft}
                onCancel={() => setEditDraft(null)}
                onSubmit={submitEdit}
              />
            ) : compactUserMessageActions && hasMessageContent && !hideUserMessageActions ? (
              <div className="flex w-full items-center justify-end gap-1">
                <div
                  className={cn(
                    "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100",
                    userActions?.alwaysVisible && "opacity-100",
                  )}
                >
                  <CopyMessageActionButton text={content} feedbackMs={USER_COPY_FEEDBACK_MS} />
                </div>
                {messageBubble}
              </div>
            ) : (
              messageBubble
            )}
            {shouldRenderFooter ? (
              <div className="flex max-w-full min-w-0 flex-row-reverse items-center gap-1">
                {showsMods ? <MessageModsStatus mods={messageMods} /> : null}
                {slowOutgoing ? (
                  <OutgoingMessageStatus message={slowOutgoing} className="mr-1" />
                ) : null}
                {deliveryLabel ? (
                  <span className="mr-1 text-xs text-token-description-foreground" role="status">
                    {deliveryLabel}
                  </span>
                ) : null}
                {!isNotSent && isGoalMessage ? <UserMessageGoalStatus /> : null}
                {heldMessage && held ? (
                  <HeldMessageNotice message={heldMessage} held={held} />
                ) : isNotSent && !isHookBlocked ? (
                  <span className="mr-1 text-xs text-danger" role="status">
                    {intl.formatMessage({
                      id: "conversation.blockLeaves.notSent",
                      defaultMessage: "Not sent",
                    })}
                  </span>
                ) : null}
                {isHookBlocked || (!isNotSent && !isGoalMessage && isHookFeedback) ? (
                  <UserMessageHookStatus
                    blocked={isHookBlocked}
                    href={hookFeedbackSettingsHref}
                    onOpen={
                      hookSettingsNavigation?.onOpenHooksSettings
                        ? () =>
                            hookSettingsNavigation.onOpenHooksSettings?.(hookFeedbackSettingsTarget)
                        : undefined
                    }
                  />
                ) : null}
                {isEditing ||
                (!hasMessageContent && !canEdit) ||
                compactUserMessageActions ||
                hideUserMessageActions ? null : (
                  <ThreadMessageActionRow
                    align="end"
                    className={userActions?.alwaysVisible ? "opacity-100" : undefined}
                  >
                    <MessageTimestamp
                      sentAtMs={userActions?.sentAtMs ?? null}
                      variant="user"
                      modelSelection={userActions?.runtimeModelSelection}
                    />
                    <div className="flex items-center gap-0.5">
                      {isNotSent && userActions?.hookStats ? (
                        <HookStatsIndicator stats={userActions.hookStats} />
                      ) : null}
                      {hasMessageContent ? (
                        <CopyMessageActionButton
                          text={content}
                          feedbackMs={USER_COPY_FEEDBACK_MS}
                        />
                      ) : null}
                      {canEdit ? (
                        <ThreadActionIconButton
                          label={intl.formatMessage({
                            id: "conversation.blockLeaves.editMessage",
                            defaultMessage: "Edit message",
                          })}
                          tooltip={intl.formatMessage({
                            id: "conversation.blockLeaves.edit",
                            defaultMessage: "Edit",
                          })}
                          onClick={() => setEditDraft(openUserTurnEditDraft(content, attachments))}
                        >
                          <EditMessageIcon />
                        </ThreadActionIconButton>
                      ) : userActions?.editUnavailableReason ? (
                        // Unavailable rather than absent: the person sent it and learns why.
                        <ThreadActionIconButton
                          label={intl.formatMessage({
                            id: "conversation.blockLeaves.editMessage",
                            defaultMessage: "Edit message",
                          })}
                          tooltip={userActions.editUnavailableReason}
                          aria-disabled="true"
                          aria-description={userActions.editUnavailableReason}
                          className="cursor-default opacity-40"
                        >
                          <EditMessageIcon />
                        </ThreadActionIconButton>
                      ) : null}
                    </div>
                  </ThreadMessageActionRow>
                )}
              </div>
            ) : null}
            {isNotSent
              ? userActions?.hookStats?.blockedMessages.map((message, index) => (
                  <div
                    key={`${index}:${message}`}
                    className="flex max-w-[77%] items-start gap-2 rounded-lg border border-[var(--color-text-warning)]/30 px-3 py-2 text-sm text-token-foreground"
                  >
                    <HooksIcon
                      aria-hidden
                      className="mt-0.5 icon-2xs shrink-0 text-[var(--color-text-warning)]"
                    />
                    <span className="min-w-0 break-words whitespace-pre-wrap">{message}</span>
                  </div>
                ))
              : null}
          </div>
        </NfmImagePlaceholderContext>
      </UserMessageImageGallery>
    </div>
  );
}

const NO_USER_ATTACHMENTS: CodexUserAttachment[] = [];
const renderUserImageReference = (reference: ImagePlaceholderReference) => (
  <UserMessageImageReference reference={reference} />
);

export function ThreadUserBubbleBlock(props: ThreadLeafBlockProps) {
  return <UserMessageBubble {...props} />;
}

/** A settled Thought standing on its own between replies and work. */
export function ThreadReasoningBlock({
  block: inputBlock,
  projectWorkspacePath,
  threadCwd,
}: ThreadLeafBlockProps) {
  const block = useCodexTranscriptBlock(inputBlock);
  return (
    <ThoughtDisclosure
      item={block.entry}
      cwd={threadCwd}
      projectWorkspacePath={projectWorkspacePath}
    />
  );
}

/** A Thought among the work of an expanded activity group. */
function ThreadThoughtRowBlock({
  block: inputBlock,
  projectWorkspacePath,
  threadCwd,
}: ThreadLeafBlockProps) {
  const block = useCodexTranscriptBlock(inputBlock);
  return (
    <ThoughtRow item={block.entry} cwd={threadCwd} projectWorkspacePath={projectWorkspacePath} />
  );
}

/** The streaming Thought of a thinking activity group, read as it is written. */
function ThreadThoughtLivePreview({
  block: inputBlock,
  active,
  projectWorkspacePath,
  threadCwd,
}: ThreadLeafBlockProps & { readonly active: boolean }) {
  const block = useCodexTranscriptBlock(inputBlock);
  return (
    <ThoughtLivePreview
      item={block.entry}
      active={active}
      cwd={threadCwd}
      projectWorkspacePath={projectWorkspacePath}
    />
  );
}

export function ThreadPlanCardBlock({
  block: inputBlock,
  isLatestTurn,
  isStreamingTurn,
  projectWorkspacePath,
  threadCwd,
  onOpenPlanInSidePanel,
  onClosePlanSidePanel,
  planSidePanelState,
}: ThreadLeafBlockProps) {
  const block = useCodexTranscriptBlock(inputBlock);
  const item = block.entry;
  const isInProgress = item.status === "inProgress";
  const shouldParseIncompleteMarkdown = isStreamingTurn && (isInProgress || isLatestTurn);
  const planKey = item.turnId || item.itemId;
  const boundTurnId = item.turnId;
  const isSidePanelActive = Boolean(
    block.type === "proposedPlan" &&
    !isInProgress &&
    planSidePanelState?.rightPanelEnabled &&
    planSidePanelState.activePlanKey === planKey &&
    planSidePanelState.activeRightPanelTabId === "plan",
  );

  return (
    <PlanMessage
      content={item.markdownText ?? ""}
      completed={!isInProgress}
      parseIncompleteMarkdown={shouldParseIncompleteMarkdown}
      cwd={threadCwd}
      projectWorkspacePath={projectWorkspacePath}
      isSidePanelActive={isSidePanelActive}
      onOpenInSidePanel={
        !isInProgress &&
        boundTurnId !== null &&
        planSidePanelState?.rightPanelEnabled &&
        onOpenPlanInSidePanel
          ? () =>
              onOpenPlanInSidePanel({
                planKey,
                threadId: item.threadId,
                turnId: boundTurnId,
                itemId: item.itemId,
                content: item.markdownText ?? "",
                cwd: item.cwd ?? threadCwd ?? null,
                hideCodeBlocks: false,
              })
          : undefined
      }
      onCloseSidePanel={
        isSidePanelActive && onClosePlanSidePanel
          ? () => onClosePlanSidePanel({ planKey })
          : undefined
      }
    />
  );
}

export function ThreadWorkedForBlock({ block }: { block: ThreadWorkedForBlockModel }) {
  const label = useWorkedForLabelText({
    timing: {
      status: block.status,
      startedAtMs: block.startedAtMs,
      completedAtMs: block.completedAtMs,
    },
    durationMs: null,
  });
  if (!label) return null;

  return (
    <div className="min-w-0 text-size-chat relative overflow-visible py-0">
      <motion.div
        initial={CODEX_THREAD_DIVIDER_ENTER_INITIAL}
        animate={CODEX_THREAD_DIVIDER_ENTER_ANIMATE}
        transition={CODEX_THREAD_ACCORDION_TRANSITION}
        style={{ overflow: "hidden" }}
      >
        <div className="text-size-chat flex min-h-0 flex-col items-start gap-2 overflow-hidden text-token-text-secondary">
          <TurnUsageHoverCard threadId={block.threadId} turnId={block.turnId}>
            <span className="text-token-foreground/60">{label}</span>
          </TurnUsageHoverCard>
          <div className="w-full border-t border-current/20" />
        </div>
      </motion.div>
    </div>
  );
}

export function ThreadAssistantBodyBlock({
  block: inputBlock,
  hostId,
  isLatestTurn,
  isStreamingTurn,
  isSearchMatch = false,
  isActiveSearchMatch = false,
  projectWorkspacePath,
  projectlessOutputDirectory,
  threadCwd,
  onForkFromTurn,
  onOpenThread,
  assistantAfter,
}: ThreadLeafBlockProps) {
  const block = useCodexTranscriptBlock(inputBlock);
  const entityKey = useContext(CodexTranscriptTurnEntityContext);
  const markdownText = block.entry.markdownText ?? "";
  const answerWithheld = codexAnswerModerationWithholdsText(block.entry.answerModeration ?? null);
  const isAssistantItemStreaming = isStreamingTurn && block.entry.status === "inProgress";
  const aeon = useCreatedThreadSourceAeon(hostId ?? null, block.entry.threadId);
  const createdThreads = readAssistantCreatedThreadResults({
    source: markdownText,
    completed: block.entry.status === "completed",
    aeon,
  });
  const visualizationContext = useConversationVisualizationContext(
    block.entry.threadId,
    block.turnId,
    isAssistantItemStreaming,
  );
  const assistantActions = block.assistantMessageActions;

  useEffect(() => {
    if (!isAssistantStreamingDebugEnabled()) return;
    logAssistantStreamingDebugState(
      "renderer-assistant-block-render",
      `${block.entry.threadId}:${block.turnId}:${block.entry.itemId}`,
      `${isStreamingTurn}:${block.entry.status ?? "null"}:${isAssistantItemStreaming}:${markdownText.length}`,
      {
        threadId: block.entry.threadId,
        turnId: block.turnId,
        itemId: block.entry.itemId,
        itemStatus: block.entry.status ?? null,
        isLatestTurn,
        isStreamingTurn,
        isAssistantItemStreaming,
        markdownLength: markdownText.length,
      },
    );
  }, [
    block.entry.itemId,
    block.entry.status,
    block.entry.threadId,
    block.turnId,
    isAssistantItemStreaming,
    isLatestTurn,
    isStreamingTurn,
    markdownText.length,
  ]);

  return (
    <div
      className={cn(
        isSearchMatch && THREAD_VISUAL_TOKENS.searchUnitMatched,
        isActiveSearchMatch && THREAD_VISUAL_TOKENS.searchUnitActive,
      )}
      data-message-copy-root={JSON.stringify([
        block.entry.threadId,
        block.turnId,
        block.entry.itemId,
      ])}
      data-conversation-item-key={JSON.stringify([
        block.entry.threadId,
        block.turnId,
        block.entry.itemId,
      ])}
      data-content-search-unit-key={block.searchUnitKey}
    >
      <div className="group flex min-w-0 flex-col">
        <div
          className={THREAD_VISUAL_TOKENS.assistantBody}
          data-thread-selected-text-target="true"
          data-response-annotation-target={block.entry.rawItemId ?? block.entry.itemId}
          data-response-annotation-thread={block.entry.threadId}
        >
          {answerWithheld ? null : (
            <ResponseAnnotationContext value={block.entry.textSelections?.textAnnotations ?? []}>
              <ImportedMarkdownImagesProvider images={block.entry.importedImages}>
                <MarkdownRenderer
                  content={markdownText}
                  dialect="conversation"
                  nativeSource={
                    entityKey
                      ? {
                          kind: "item",
                          entityKey,
                          itemId: block.entry.rawItemId ?? block.entry.itemId,
                        }
                      : undefined
                  }
                  preserveLineBreaks
                  parseIncompleteMarkdown={isAssistantItemStreaming}
                  animateStreamingText={isAssistantItemStreaming}
                  adaptiveBuffering={{
                    streamId: `${block.entry.threadId}:${block.searchUnitKey ?? block.entry.rawItemId ?? block.entry.itemId}`,
                    // Commentary stays unbuffered; a reply whose phase settles keeps its renderer.
                    enabled: block.entry.assistantPhase !== "commentary",
                  }}
                  cwd={threadCwd}
                  projectWorkspacePath={projectWorkspacePath}
                  visualizationContext={visualizationContext}
                />
              </ImportedMarkdownImagesProvider>
            </ResponseAnnotationContext>
          )}
          {block.entry.answerModeration ? (
            <div className={answerWithheld ? undefined : "mt-3"}>
              <AnswerModerationNotice notice={block.entry.answerModeration} />
            </div>
          ) : null}
        </div>
        {createdThreads.length > 0 ? (
          <div className="mt-3">
            <LocalConversationCreatedThreadCards
              sourceRoot={hostId ? { hostId, threadId: block.entry.threadId } : undefined}
              results={createdThreads}
              onOpenThread={onOpenThread}
            />
          </div>
        ) : null}
        {assistantAfter ? <div className="mt-3">{assistantAfter}</div> : null}
        {assistantActions ? (
          <AssistantMessageActionsRow
            actions={assistantActions}
            copySource={block.entry}
            cwd={threadCwd}
            projectlessOutputDirectory={projectlessOutputDirectory}
            threadId={block.entry.threadId}
            turnId={block.turnId}
            isLatestTurn={isLatestTurn}
            onForkFromTurn={onForkFromTurn}
          />
        ) : null}
      </div>
    </div>
  );
}

export function ThreadAssistantActionsBlock({
  block,
  threadCwd,
  projectlessOutputDirectory,
  isLatestTurn,
  onForkFromTurn,
}: ThreadSpecialBlockProps & {
  onForkFromTurn?: (input: {
    threadId: string;
    turnId: string;
    message: string;
    isLatestTurn: boolean;
  }) => void | Promise<void>;
}) {
  if (block.type !== "assistantActions") return null;

  return (
    <div
      className="group flex min-w-0 flex-col"
      data-assistant-actions-anchor={block.entry.itemId}
      data-message-copy-source={JSON.stringify([
        block.entry.threadId,
        block.turnId,
        block.entry.itemId,
      ])}
    >
      <AssistantMessageActionsRow
        actions={block.actions}
        copySource={block.entry}
        cwd={threadCwd}
        projectlessOutputDirectory={projectlessOutputDirectory}
        threadId={block.entry.threadId}
        turnId={block.turnId}
        isLatestTurn={isLatestTurn}
        onForkFromTurn={onForkFromTurn}
      />
    </div>
  );
}

export function ThreadUserInputResponseCard({ block, onOpenThread }: ThreadLeafBlockProps) {
  if (block.type !== "userInputResponse") return null;
  return <AnsweredUserInputBlock item={block.entry} onOpenThread={onOpenThread} />;
}

export function ThreadImageViewBlock({ block }: ThreadLeafBlockProps) {
  if (block.type !== "imageView") return null;
  return (
    <ImageViewSurface
      images={block.entry.stepImages ?? NO_STEP_IMAGES}
      unavailableImages={block.entry.unavailableImages ?? NO_UNAVAILABLE_IMAGES}
    />
  );
}

export function ThreadGeneratedImageGalleryBlock({ block }: ThreadSpecialBlockProps) {
  if (block.type !== "generatedImageGallery") return null;
  return (
    <div className="flex w-full flex-col gap-3">
      <GeneratedImageGallery
        groupId={block.id}
        images={block.images}
        pendingImageCount={block.pendingImageCount}
        turnStartedAtMs={block.createdAt}
      />
    </div>
  );
}

export function ThreadMcpServerElicitationBlock({ block }: ThreadLeafBlockProps) {
  const intl = useIntl();
  if (block.type !== "mcpServerElicitation") return null;
  const view = resolveCompletedMcpServerElicitationView(block.entry.rawItem, intl);
  if (!view) return null;
  return <CompletedRequestActivitySurface view={view} />;
}

export function ThreadPlanImplementationBlock({
  block,
  projectWorkspacePath,
  threadCwd,
}: ThreadLeafBlockProps) {
  if (block.type !== "planImplementation") return null;

  const content = block.entry.markdownText?.trim() ?? "";
  if (content.length === 0) return null;

  return (
    <PlanMessage
      content={content}
      completed={block.status === "completed"}
      parseIncompleteMarkdown={false}
      cwd={threadCwd}
      projectWorkspacePath={projectWorkspacePath}
    />
  );
}

export function buildThreadWorktreeInitActivities(
  entry: CodexConversationItem,
): CodexWorktreeInitActivity[] {
  const rawItem = asRecord(entry.rawItem);
  if (rawItem?.type !== "worktreeInit") return [];
  if (typeof rawItem.id !== "string") return [];
  if (typeof rawItem.worktreeOutputText !== "string") return [];

  const activities: CodexWorktreeInitActivity[] = [
    {
      id: `${rawItem.id}:worktree`,
      kind: "worktree",
      status: "completed",
      outputText: rawItem.worktreeOutputText,
    },
  ];
  if (rawItem.setup === null || rawItem.setup === undefined) return activities;

  const setup = asRecord(rawItem.setup);
  if (!setup) return activities;
  if (setup.outcome !== "completed" && setup.outcome !== "skipped") return activities;
  if (typeof setup.outputText !== "string") return activities;

  activities.push({
    id: `${rawItem.id}:setup`,
    kind: "setup",
    status: setup.outcome,
    outputText: setup.outputText,
  });
  return activities;
}

export function ThreadWorktreeInitBlock({ block }: ThreadLeafBlockProps) {
  if (block.type !== "worktreeInit") return null;
  const activities = buildThreadWorktreeInitActivities(block.entry);
  if (activities.length === 0) return null;

  return <WorktreeInitActivityList activities={activities} />;
}

export function ThreadContextCompactionBlock({ block }: ThreadLeafBlockProps) {
  const compaction = block.entry.contextCompaction;
  if (block.type !== "contextCompaction" || !compaction) return null;

  return <ContextCompactionSurface compaction={compaction} />;
}

export function ThreadRecoveryBlock({
  block,
  isLatestTurn,
  isStreamingTurn,
}: ThreadLeafBlockProps) {
  const {
    onContinueAfterFailure,
    onCompactAndRetry,
    onContinueRecoveryNow,
    onManageFailedProvider,
    continuationState,
  } = useConversationRecoveryActions();
  const turnId = block.turnId;
  return (
    <ConversationRecoverySurface
      entry={block.entry}
      isLatestTurn={isLatestTurn}
      isStreamingTurn={isStreamingTurn}
      onManageProvider={
        onManageFailedProvider && turnId ? () => onManageFailedProvider(turnId) : undefined
      }
      continuationState={continuationState?.turnId === turnId ? continuationState : undefined}
      onContinue={
        onContinueAfterFailure && turnId ? () => onContinueAfterFailure(turnId) : undefined
      }
      onCompactAndRetry={onCompactAndRetry && turnId ? () => onCompactAndRetry(turnId) : undefined}
      onContinueNow={
        onContinueRecoveryNow && turnId ? () => onContinueRecoveryNow(turnId) : undefined
      }
    />
  );
}

export function ThreadForkedFromConversationBlock({ block, onOpenThread }: ThreadLeafBlockProps) {
  const intl = useIntl();
  if (block.type !== "forkedFromConversation") return null;

  const raw = asRecord(block.entry.rawItem);
  const sourceId = raw?.sourceConversationId;
  const sourceTitle = raw?.sourceConversationTitle;
  const sourceLabel = typeof sourceTitle === "string" ? sourceTitle.trim() : "";

  return (
    <TranscriptDivider>
      <ForkIcon className="icon-2xs shrink-0" />
      <ConversationAttribution
        label={defineMessage({
          id: "conversation.blockLeaves.forkedFrom",
          defaultMessage: "Forked from",
        })}
        fallback={
          sourceLabel ||
          intl.formatMessage({
            id: "conversation.blockLeaves.anotherChat",
            defaultMessage: "another chat",
          })
        }
        threadId={typeof sourceId === "string" && sourceId ? sourceId : null}
        onOpenThread={onOpenThread}
      />
    </TranscriptDivider>
  );
}

export function ThreadSystemBannerBlock({ block }: ThreadLeafBlockProps) {
  const intl = useIntl();
  const item = block.entry;
  const label = humanizeBlockType(block.type, intl);

  if (item.markdownText) {
    return (
      <div className="flex flex-col gap-1.5">
        <div className="font-sans text-xs font-medium tracking-wide text-token-description-foreground uppercase">
          {label}
        </div>
        <div className="text-size-chat-sm whitespace-pre-wrap text-token-text-secondary">
          {item.markdownText}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="font-sans text-xs font-medium tracking-wide text-token-description-foreground uppercase">
        {label}
      </div>
      <div>
        <JsonBlock value={item.rawItem} />
      </div>
    </div>
  );
}
