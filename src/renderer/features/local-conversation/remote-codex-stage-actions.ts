import {
  admitOutgoingTurn,
  outgoingMessageOwner,
} from "../conversation-launch/outgoing-message-owner";
import { composerDraftIntents } from "@/lib/composer-draft-intents";
import type { useCodexAppServerControl } from "./local-conversation-store";
import { composeNativeThreadStageActions } from "./native-thread-stage-actions";
import type { ThreadStageActions, ThreadStageHostActions } from "./thread-stage-types";
import { sideChatRequestTitle } from "../../../shared/side-chat-title";
import { splitCodexPromptAgentConfigLines } from "../../../shared/codex-prompt-preparation";
import {
  readThreadGoalEditableObjective,
  saveThreadGoalObjective,
} from "./thread-goal-materialization";

/** An attached remote owner controls its own native conversation; it cannot launch a local Session. */
export function createRemoteCodexStageActions(input: {
  readonly hostId: string;
  readonly threadId: string;
  readonly projectId: string | null;
  readonly control: ReturnType<typeof useCodexAppServerControl>;
  readonly host: ThreadStageHostActions;
  readonly onModeChanged?: ThreadStageActions["onCollaborationModeChange"];
  readonly onSideChatTitle?: (title: string) => void;
}): ThreadStageActions {
  if (!input.hostId.trim() || input.hostId === "local" || !input.threadId.trim())
    throw new Error("Remote conversation controls require an attached remote owner");
  const { control, threadId, projectId } = input;
  const requireThread = (requested: string) => {
    if (requested !== threadId) throw new Error("Remote conversation identity changed");
    return threadId;
  };
  const project = projectId === null ? {} : { projectId };
  const deliver = <T>(send: () => Promise<T>) => outgoingMessageOwner.deliver(threadId, send);
  return composeNativeThreadStageActions(input.host, {
    onCaptureSubmissionPresentation: control.captureSubmissionPresentation,
    onCollaborationModeChange: async (collaborationMode) => {
      await control.setConversationThreadSettings(threadId, { collaborationMode });
      await input.onModeChanged?.(collaborationMode);
    },
    onModelChange: async (model) => {
      await control.setConversationThreadSettings(threadId, { model });
    },
    onReasoningEffortChange: async (reasoningEffort) => {
      await control.setConversationThreadSettings(threadId, { reasoningEffort });
    },
    onIntelligenceSelectionChange: async (selection, options) => {
      await control.setConversationThreadSettings(threadId, {
        ...options,
        model: selection.model,
        reasoningEffort: selection.reasoningEffort,
        serviceTier: selection.serviceTier,
      });
    },
    onSendPrompt: (prompt, options) =>
      admitOutgoingTurn(threadId, async (onAdmitted) => {
        const { ready, submissionIdentity, ...turn }: NonNullable<typeof options> = options ?? {};
        await ready;
        const first = input.onSideChatTitle && control.readConversationTurnCount(threadId) === 0;
        // The native owner's optimistic turn keeps the composer's identity, so they show as one.
        await control.startTurn(
          threadId,
          prompt,
          { ...project, ...turn },
          turn.submittedPresentation,
          submissionIdentity,
          onAdmitted,
        );
        if (!first) return;
        const text = turn.promptInput?.text ?? splitCodexPromptAgentConfigLines(prompt).text;
        const title = sideChatRequestTitle(text);
        if (title !== null) input.onSideChatTitle?.(title);
      }),
    onSteerPrompt: ({ submissionIdentity, ready, submittedPresentation, ...steer }) =>
      control.steerFollowUp(
        { ...steer, threadId },
        submissionIdentity,
        submittedPresentation,
        ready,
      ),
    onInterruptTurn: async (turnId) => {
      const { stopped } = await deliver(async () => ({
        stopped: control.interruptTurn(threadId, turnId),
      }));
      await stopped;
    },
    onContinueAfterFailure: async (turnId) => {
      await control.continueFailedTurn(threadId, turnId, control.captureSubmissionPresentation());
    },
    onResumeInterruptedTurn: async () => {
      await control.resumeInterruptedTurn(
        threadId,
        project,
        control.captureSubmissionPresentation(),
      );
    },
    onRespondUserInput: async (requestId, answers) => {
      await control.respondUserInput(requestId, answers, threadId);
    },
    onRespondMcpElicitation: async (requestId, response) => {
      await control.respondMcpElicitation(requestId, response, threadId);
    },
    onRespondOptionPicker: async (requestId, response) => {
      await control.respondOptionPicker(threadId, requestId, response);
    },
    onResolvePlanImplementationRequest: async (requested, turnId) => {
      await control.removePlanImplementationRequest(requireThread(requested), turnId);
    },
    onEnqueueQueuedFollowUp: (requested, prompt, options) =>
      deliver(async () => {
        const { submissionIdentity, ready, ...queued } = options ?? {};
        await ready;
        await control.enqueueQueuedFollowUp(requireThread(requested), prompt, {
          ...project,
          ...queued,
          clientUserMessageId: submissionIdentity?.clientUserMessageId,
        });
      }),
    onSendCapturedFollowUp: async (requested, prompt, options) => {
      await control.sendCapturedFollowUp(requireThread(requested), prompt, {
        ...project,
        ...options,
      });
    },
    onRemoveQueuedFollowUp: async (requested, id) => {
      await control.removeQueuedFollowUp(requireThread(requested), id);
    },
    onReplaceQueuedFollowUp: async (requested, id, revision, prompt, options) => {
      return await control.replaceQueuedFollowUp(requireThread(requested), id, revision, prompt, {
        collaborationMode: options?.collaborationMode ?? undefined,
        promptInput: options?.promptInput,
      });
    },
    onReorderQueuedFollowUps: async (requested, ids) => {
      await control.reorderQueuedFollowUps(requireThread(requested), ids);
    },
    onResumeQueuedFollowUps: async (requested) => {
      await control.resumeQueuedFollowUps(requireThread(requested));
    },
    onResolveQueuedFollowUpsAfterFreshStart: async (requested, revision, resolution) => {
      return await control.resolveQueuedFollowUpsAfterFreshStart(
        requireThread(requested),
        revision,
        resolution,
      );
    },
    onSendQueuedFollowUpNow: async (requested, id) => {
      const sent = await control.sendQueuedFollowUpNow(requireThread(requested), id);
      if (!sent?.startsConversation || !input.onSideChatTitle) return;
      const title = sideChatRequestTitle(sent.prompt);
      if (title !== null) input.onSideChatTitle?.(title);
    },
    onEditQueuedFollowUp: async ({
      threadId: requested,
      followUpId,
      prompt,
      promptInput,
      ledgerRevision,
    }) => {
      composerDraftIntents.set(
        { kind: "remote-thread", hostId: input.hostId, threadId: requireThread(requested) },
        {
          prompt,
          attachmentMode: "replace",
          promptInput,
          queuedFollowUpEdit: { followUpId, ledgerRevision: ledgerRevision ?? 0 },
          focusNonce: Date.now(),
        },
      );
    },
    onEditUserTurn: async ({ threadId: requested, turnId, message, images, pastedTexts }) => {
      await control.editUserTurn(requireThread(requested), turnId, message, images, {
        ...(pastedTexts ? { pastedTexts } : {}),
      });
    },
    onForkFromTurn: async ({ threadId: requested, turnId, message }) => {
      const isSourceCurrent = control.holdPlace();
      const result = await control.forkConversationFromTurn(
        requireThread(requested),
        turnId,
        message,
      );
      await control.requestThreadStreamSnapshot(result.threadId);
      if (result.composerIntent)
        composerDraftIntents.set(
          { kind: "remote-thread", hostId: input.hostId, threadId: result.threadId },
          result.composerIntent,
        );
      await input.host.onOpenThread(result.threadId, {
        hostId: input.hostId,
        forkedFromThreadId: threadId,
        isSourceCurrent,
      });
    },
    onCompactThread: async (requested) => {
      await control.compactThread(requireThread(requested));
    },
    onPauseGoal: async () => {
      await control.setThreadGoal({ threadId, status: "paused" });
    },
    onResumeGoal: async () => {
      await control.setThreadGoal({ threadId, status: "active" });
    },
    onClearGoal: () => control.clearThreadGoal(threadId),
    onReadGoalObjective: (displayed) => readThreadGoalEditableObjective(input.hostId, displayed),
    onSaveGoalObjective: (objective) =>
      saveThreadGoalObjective(input.hostId, objective, (materialized) =>
        control.setThreadGoal({
          threadId,
          objective: materialized,
          status: "active",
          appendTranscriptItem: false,
        }),
      ),
    onGetThreadGoal: control.getThreadGoal,
    onSetThreadGoal: control.setThreadGoal,
    onClearThreadGoal: control.clearThreadGoal,
    onDismissThreadGoalResumeConfirmation: control.dismissThreadGoalResumeConfirmation,
    onSetThreadMemoryMode: control.setThreadMemoryMode,
    onUploadFeedback: control.uploadFeedback,
    onUnarchiveThread: async (requested, targetProject) => {
      await control.unarchiveThread(requireThread(requested), targetProject);
    },
    onStopBackgroundTerminals: async (requested, processIds) => {
      const thread = requireThread(requested);
      if (processIds === undefined) {
        await control.cleanBackgroundTerminals(thread);
        return;
      }
      await Promise.all(
        processIds.map((processId) =>
          control.terminateBackgroundTerminal({ threadId: thread, processId }),
        ),
      );
    },
  });
}
