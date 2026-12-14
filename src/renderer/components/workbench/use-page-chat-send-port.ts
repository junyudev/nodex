import { getIntl } from "@/lib/i18n";
import { useCallback } from "react";
import type { ContentRoutingContext } from "../../../shared/content-routing-context";
import { prepareAgentMessage } from "../../../shared/agent-prompt";
import { createUuidV7 } from "../../../shared/uuid-v7";
import { outgoingMessageOwner } from "@/features/conversation-launch/outgoing-message-owner";
import type { EnsureDefaultDraftOptions } from "@/features/local-conversation/thread-stage-types";
import { agentRuntimePromptImages } from "@/lib/agent-runtime-prompt";
import { agentRuntimeRuntime } from "@/lib/agent-runtime-runtime";
import { agentRuntimeActivityStore } from "@/lib/agent-runtime-session-activity";
import { readPastedTextAttachment } from "@/lib/api";
import {
  captureCodexTurnPresentation,
  readCodexSubmissionPresentation,
} from "@/lib/codex-turn-presentation";
import { resolvePageChatDelivery } from "@/lib/page-chat-delivery";
import { materializePromptFileImages } from "@/lib/prompt-file-images";
import { useScopedAtomValue } from "@/lib/maitai";
import { threadQueueFollowUpsEnabledAtom } from "@/lib/thread-queue-follow-ups-atom";
import type { CodexPromptInput } from "@/lib/types";
import { useAgentRuntimeSessionLaunch } from "@/lib/use-agent-runtime-session-launch";
import { useWorkbenchWindowOwner } from "@/lib/use-workbench-window-state";
import type { WorkbenchSessionRenderProjection } from "@/lib/workbench-session-presentation";
import type {
  PageChatLaunchInput,
  PageChatSendResult,
  PageChatThreadSendInput,
} from "@/lib/page-chat-send";

export interface PageChatSendPortInput {
  /** The Page's own route; Library File images are read through it. */
  readonly routingContext: ContentRoutingContext;
  readonly pageId: string;
  readonly onEnsureDefaultDraftSessionForProject: (
    projectId: string | null,
    options?: EnsureDefaultDraftOptions,
  ) => Promise<WorkbenchSessionRenderProjection>;
  readonly onRefreshSessions: (projectId: string | null) => Promise<unknown>;
  readonly onResolveChatSessionForThread: (threadId: string) => Promise<{
    readonly id: string;
    readonly projectId: string | null;
    readonly executionRef?: { readonly runtimeId: string; readonly threadId: string } | null;
  }>;
  readonly onHandOffPageToChat: (input: {
    readonly pageId: string;
    readonly sessionId: string;
  }) => Promise<void>;
  /** Present when the Page is shown beside a chat whose draft can take Page content. */
  readonly onAddToChatComposer?: (promptInput: CodexPromptInput) => void;
}

/**
 * The one way a Page's content reaches a chat, whatever route presents the Page: start a new
 * chat with it, send it to an existing chat, or add it to the beside chat's draft.
 */
export function usePageChatSendPort({
  routingContext,
  pageId,
  onEnsureDefaultDraftSessionForProject,
  onRefreshSessions,
  onResolveChatSessionForThread,
  onHandOffPageToChat,
  onAddToChatComposer,
}: PageChatSendPortInput) {
  const workbenchOwner = useWorkbenchWindowOwner();
  const launchAgentRuntimeSession = useAgentRuntimeSessionLaunch();
  const queueFollowUps = useScopedAtomValue(threadQueueFollowUpsEnabledAtom);

  const startNewSessionThread = useCallback(
    async (input: PageChatLaunchInput): Promise<PageChatSendResult> => {
      const submittedPresentation =
        input.submittedPresentation ?? readCodexSubmissionPresentation(workbenchOwner);
      const targetSessionId =
        input.targetSessionId?.trim() ||
        (await onEnsureDefaultDraftSessionForProject(input.projectId, { select: false })).id;
      // The message stands in its chat from the moment it is sent, as a Composer send does.
      // Launch links the Page in its binding transaction, so a rejected launch leaves no link.
      // Launch admission takes whole epoch milliseconds, so the identity is fixed here.
      const submission = outgoingMessageOwner.begin({
        originProjectId: input.projectId,
        originSessionId: targetSessionId,
        prompt: input.prompt,
        ...(input.promptInput ? { promptInput: input.promptInput } : {}),
        identity: {
          launchId: createUuidV7(),
          clientUserMessageId: createUuidV7(),
          acceptedAt: Date.now(),
        },
      });
      outgoingMessageOwner.update(submission.launchId, { phase: "startingThread" });
      try {
        const [promptInput, presentationTicket] = await Promise.all([
          materializePromptFileImages(
            routingContext,
            { kind: "page", page_id: pageId },
            input.promptInput,
          ),
          captureCodexTurnPresentation(
            workbenchOwner,
            { kind: "session", sessionId: targetSessionId, launchId: submission.launchId },
            submittedPresentation,
          ),
          input.ready,
        ]);
        const result = await launchAgentRuntimeSession({
          projectId: input.projectId,
          sessionId: targetSessionId,
          prompt: input.prompt,
          promptInput,
          title: input.threadName,
          initialPageIds: [pageId],
          workPage: { pageId, onlyIfAgentWork: true },
          presentationTicket,
          launchIdentity: {
            launchId: submission.launchId,
            messageId: submission.clientUserMessageId,
            acceptedAt: submission.acceptedAt,
          },
        });
        outgoingMessageOwner.update(submission.launchId, {
          threadId: result.threadId,
          phase: "startingTurn",
        });
        // The chat lists catch up behind the send; the person waits only for the launch.
        void onRefreshSessions(input.projectId).catch(() => {});
        return {
          threadId: result.threadId,
          sessionId: result.sessionId,
          messageId: submission.clientUserMessageId,
        };
      } catch (cause) {
        outgoingMessageOwner.fail(submission.launchId, {
          stage: "startingThread",
          message: cause instanceof Error ? cause.message : String(cause),
        });
        throw cause;
      }
    },
    [
      launchAgentRuntimeSession,
      onEnsureDefaultDraftSessionForProject,
      onRefreshSessions,
      pageId,
      routingContext,
      workbenchOwner,
    ],
  );

  const sendPagePrompt = useCallback(
    async ({
      threadId,
      prompt,
      promptInput,
      submittedPresentation: origin,
      ready,
    }: PageChatThreadSendInput): Promise<PageChatSendResult> => {
      const submittedPresentation = origin ?? readCodexSubmissionPresentation(workbenchOwner);
      const targetSession = await onResolveChatSessionForThread(threadId);
      if (!targetSession.executionRef)
        throw new Error(
          getIntl().formatMessage({
            id: "workbench.usePageChatSendPort.missingExecutionOwner",
            defaultMessage:
              "This imported conversation has no execution owner. Open a new chat to send.",
          }),
        );
      const target = { sessionId: targetSession.id, threadId: targetSession.executionRef.threadId };
      // The message stands in its chat at once, where the chat will take it: as the next
      // message, inside its current turn, or in its queue. Delivery confirms or fails that row.
      const activity = agentRuntimeActivityStore.read(target.sessionId);
      const delivery = resolvePageChatDelivery({
        status: activity?.status ?? null,
        queueFollowUps,
        startsNewTurn: (promptInput?.agentConfigs?.length ?? 0) > 0,
      });
      const outgoing = outgoingMessageOwner.begin({
        originProjectId: targetSession.projectId,
        originSessionId: target.sessionId,
        threadId: target.threadId,
        prompt,
        ...(promptInput ? { promptInput } : {}),
        ...(delivery === "send" ? {} : { followUp: delivery }),
        ...(delivery === "steer" && activity?.activeRunId
          ? { steerTarget: { turnId: activity.activeRunId, clientUserMessageId: null } }
          : {}),
      });
      try {
        // One lane per chat keeps this send in order with the Composer's.
        await outgoingMessageOwner.deliver(target.threadId, async () => {
          // Message admission validates the chat itself, so the preparation runs side by side.
          const [materializedInput, presentationTicket] = await Promise.all([
            materializePromptFileImages(
              routingContext,
              { kind: "page", page_id: pageId },
              promptInput,
            ),
            captureCodexTurnPresentation(
              workbenchOwner,
              { kind: "thread", threadId: target.threadId },
              submittedPresentation,
            ),
            onHandOffPageToChat({ pageId, sessionId: target.sessionId }),
            ready,
          ]);
          const message = {
            messageId: outgoing.clientUserMessageId,
            ...(await prepareAgentMessage(
              prompt,
              materializedInput,
              (file) => readPastedTextAttachment({ file }),
              { images: true, agentConfigs: true },
            )),
            images: agentRuntimePromptImages(materializedInput),
            ...(materializedInput?.agentConfigs !== undefined
              ? { agentConfigs: materializedInput.agentConfigs }
              : {}),
          };
          // A Page send into a running chat follows the Composer's own Queue/Steer default,
          // the same one its send controls describe.
          if (!queueFollowUps) {
            await agentRuntimeRuntime.message({ ...target, presentationTicket, message });
            return;
          }
          const accepted = await agentRuntimeRuntime.queueMessage({
            ...target,
            presentationTicket,
            message,
          });
          outgoingMessageOwner.admitQueue(outgoing.clientUserMessageId, accepted.sequence);
        });
      } catch (cause) {
        outgoingMessageOwner.fail(outgoing.launchId, {
          stage: "startingTurn",
          message: cause instanceof Error ? cause.message : String(cause),
        });
        throw cause;
      }
      return { ...target, messageId: outgoing.clientUserMessageId };
    },
    [
      onHandOffPageToChat,
      onResolveChatSessionForThread,
      pageId,
      queueFollowUps,
      routingContext,
      workbenchOwner,
    ],
  );

  const addPromptToChatComposer = useCallback(
    async (promptInput: CodexPromptInput) => {
      onAddToChatComposer?.(
        (await materializePromptFileImages(
          routingContext,
          { kind: "page", page_id: pageId },
          promptInput,
        )) ?? promptInput,
      );
    },
    [onAddToChatComposer, pageId, routingContext],
  );

  return {
    onStartNewSessionThreadFromEditor: startNewSessionThread,
    onSendPagePrompt: sendPagePrompt,
    ...(onAddToChatComposer ? { onAddPromptToChatComposer: addPromptToChatComposer } : {}),
  };
}
