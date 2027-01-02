import type { ThreadStageActions, ThreadStageHostActions } from "./thread-stage-types";

const unavailable = async (): Promise<never> => {
  throw new Error("This action is unavailable for the selected Agent");
};

/** Keep shared presentation actions explicit; a missing native handler never falls through to Codex. */
export function composeNativeThreadStageActions(
  host: ThreadStageHostActions,
  native: Partial<ThreadStageActions>,
): ThreadStageActions {
  return {
    onQueueingEnabledChange: host.onQueueingEnabledChange,
    onNewThreadProjectChange: host.onNewThreadProjectChange,
    onRequestNewChatProjectCreate: host.onRequestNewChatProjectCreate,
    onStartNewChatWithPrompt: host.onStartNewChatWithPrompt,
    onNewThreadStartInTargetChange: host.onNewThreadStartInTargetChange,
    onNewThreadStartInEnvironmentChange: host.onNewThreadStartInEnvironmentChange,
    onRefreshNewThreadStartInEnvironments: host.onRefreshNewThreadStartInEnvironments,
    onOpenNewThreadLocalEnvironmentsSettings: host.onOpenNewThreadLocalEnvironmentsSettings,
    onOpenVoiceSettings: host.onOpenVoiceSettings,
    onOpenSystemPrompt: host.onOpenSystemPrompt,
    onOpenSummaryBrowserRow: host.onOpenSummaryBrowserRow,
    onOpenSummaryAutomation: host.onOpenSummaryAutomation,
    onAddSummaryHeartbeat: host.onAddSummaryHeartbeat,
    onSetSummaryAutomationStatus: host.onSetSummaryAutomationStatus,
    onOpenSummaryGitReview: host.onOpenSummaryGitReview,
    onOpenProcessManager: host.onOpenProcessManager,
    onOpenBackgroundTerminalOutput: host.onOpenBackgroundTerminalOutput,
    onRequestRenameThread: host.onRequestRenameThread,
    onArchiveThread: host.onArchiveThread,
    onToggleThreadPin: host.onToggleThreadPin,
    onSetThreadSnooze: host.onSetThreadSnooze,
    onReopenThread: host.onReopenThread,
    onShowThreadInSidebar: host.onShowThreadInSidebar,
    onOpenThread: host.onOpenThread,
    onOpenTurnDiffReview: host.onOpenTurnDiffReview,
    onOpenTurnDiffFileInSidePanel: host.onOpenTurnDiffFileInSidePanel,
    onCollaborationModeChange: unavailable,
    onModelChange: unavailable,
    onReasoningEffortChange: unavailable,

    onSendPrompt: unavailable,
    onSteerPrompt: unavailable,
    onInterruptTurn: unavailable,
    onRespondUserInput: unavailable,
    onRespondMcpElicitation: unavailable,
    onResolvePlanImplementationRequest: unavailable,
    onEnqueueQueuedFollowUp: unavailable,
    onSendCapturedFollowUp: unavailable,
    onRemoveQueuedFollowUp: unavailable,
    onReorderQueuedFollowUps: unavailable,
    onSendQueuedFollowUpNow: unavailable,
    onEditQueuedFollowUp: unavailable,
    onEditUserTurn: unavailable,
    onForkFromTurn: unavailable,
    onUnarchiveThread: unavailable,
    onStopBackgroundTerminals: unavailable,
    ...native,
  };
}
