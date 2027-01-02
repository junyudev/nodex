import { errorMessage } from "@/lib/error-message";
import { getIntl } from "@/lib/i18n";
import { useCallback } from "react";
import { prepareAgentMessage } from "../../shared/agent-prompt";
import { createUuidV7 } from "../../shared/uuid-v7";
import {
  outgoingMessageOwner,
  OutgoingMessageWithdrawnError,
  type HandOverOutgoingMessage,
  type OutgoingMessageFailure,
  type OutgoingMessageHandle,
} from "@/features/conversation-launch/outgoing-message-owner";
import type { EnsureDefaultDraftOptions } from "@/features/local-conversation/thread-stage-types";
import { agentRuntimePromptImages } from "@/lib/agent-runtime-prompt";
import { agentRuntimeRuntime } from "@/lib/agent-runtime-runtime";
import { agentRuntimeActivityStore } from "@/lib/agent-runtime-session-activity";
import {
  captureCodexTurnPresentation,
  readCodexSubmissionPresentation,
} from "@/lib/codex-turn-presentation";
import { trackPageChatDelivery } from "@/lib/page-chat-deliveries";
import { resolvePageChatDelivery } from "@/lib/page-chat-delivery";
import { materializePromptFileImages } from "@/lib/prompt-file-images";
import { useScopedAtomValue } from "@/lib/maitai";
import { threadQueueFollowUpsEnabledAtom } from "@/lib/thread-queue-follow-ups-atom";
import type { CodexPromptInput } from "./types";
import {
  useAgentRuntimeSessionLaunch,
  useModsLeftOut,
} from "@/lib/use-agent-runtime-session-launch";
import { useWorkbenchWindowOwner } from "@/lib/use-workbench-window-state";
import type { WorkbenchSessionRenderProjection } from "@/lib/workbench-session-presentation";
import type {
  PageChatLaunchInput,
  PageChatSend,
  PageChatSendContent,
  PageChatSource,
  PageChatThreadSendInput,
} from "@/lib/page-chat-send";

/** What a Page send needs from the workbench's chat commands. */
export interface PageChatSenderCommands {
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
}

/**
 * A send's delivery, held as on its way until it settles. Its caller may observe it or not; an
 * unobserved failure still shows in the chat as Not sent. One the person took back leaves the chat,
 * and nothing is lost: what it said still stands in its Page.
 */
const tracked = (
  { launchId, clientUserMessageId: messageId }: OutgoingMessageHandle,
  threadId: string | null,
  stage: OutgoingMessageFailure["stage"],
  deliver: (handOver: HandOverOutgoingMessage) => Promise<void>,
): Promise<void> => {
  const delivered = outgoingMessageOwner.send({ messageId, threadId }, deliver).catch((cause) => {
    if (cause instanceof OutgoingMessageWithdrawnError) {
      // Taken back to edit, it goes on in the chat's composer.
      if (cause.outcome !== "editing" || !outgoingMessageOwner.returnToComposer(launchId))
        outgoingMessageOwner.dismiss(launchId);
    } else outgoingMessageOwner.fail(launchId, { stage, message: errorMessage(cause) });
    throw cause;
  });
  delivered.catch(() => {});
  trackPageChatDelivery(messageId, delivered);
  return delivered;
};

/** The content to deliver: what `ready` settled with, or what was shown, with its images read. */
async function deliverableContent(
  source: PageChatSource,
  content: PageChatSendContent,
  launchId: string,
): Promise<CodexPromptInput> {
  const settled = (await content.ready) ?? content.promptInput;
  if (settled !== content.promptInput)
    outgoingMessageOwner.update(launchId, { prompt: settled.text, promptInput: settled });
  return (
    (await materializePromptFileImages(
      source.routingContext,
      { kind: "page", page_id: source.pageId },
      settled,
    )) ?? settled
  );
}

/** Hands the Page over as the chat's work, unless the send only talks about it. */
const pageHandoff = ({ pageId, startsWork }: PageChatLaunchInput & PageChatSource) =>
  startsWork === false
    ? {}
    : { initialPageIds: [pageId], workPage: { pageId, onlyIfAgentWork: true } };

/**
 * The one way Page content reaches a chat, from a Page or its card. A send is taken at once: its
 * message stands in the chat where the chat will take it, and delivery follows in that chat's
 * ordered lane. Nothing on the way waits for a list to refresh or re-checks what delivery checks.
 */
export function usePageChatSender({
  onEnsureDefaultDraftSessionForProject,
  onRefreshSessions,
  onResolveChatSessionForThread,
  onHandOffPageToChat,
}: PageChatSenderCommands) {
  const workbenchOwner = useWorkbenchWindowOwner();
  const launchAgentRuntimeSession = useAgentRuntimeSessionLaunch();
  const readModsLeftOut = useModsLeftOut();
  const queueFollowUps = useScopedAtomValue(threadQueueFollowUpsEnabledAtom);

  const startChat = useCallback(
    async (input: PageChatLaunchInput & PageChatSource): Promise<PageChatSend> => {
      const submittedPresentation =
        input.submittedPresentation ?? readCodexSubmissionPresentation(workbenchOwner);
      const targetSessionId =
        input.targetSessionId?.trim() ||
        (await onEnsureDefaultDraftSessionForProject(input.projectId, { select: false })).id;
      // Launch admission takes whole epoch milliseconds, so the identity is fixed here.
      const submission = outgoingMessageOwner.begin({
        originProjectId: input.projectId,
        originSessionId: targetSessionId,
        prompt: input.promptInput.text,
        promptInput: input.promptInput,
        identity: {
          launchId: createUuidV7(),
          clientUserMessageId: createUuidV7(),
          acceptedAt: Date.now(),
        },
      });
      outgoingMessageOwner.update(submission.launchId, { phase: "startingThread" });
      const deliver = async (handOver: HandOverOutgoingMessage) => {
        const [promptInput, presentationTicket] = await Promise.all([
          deliverableContent(input, input, submission.launchId),
          captureCodexTurnPresentation(
            workbenchOwner,
            { kind: "session", sessionId: targetSessionId, launchId: submission.launchId },
            submittedPresentation,
          ),
        ]);
        // Launch links the Page in its binding transaction, so a rejected launch leaves no link.
        const result = await launchAgentRuntimeSession({
          projectId: input.projectId,
          sessionId: targetSessionId,
          prompt: promptInput.text,
          promptInput,
          title: input.threadName,
          ...pageHandoff(input),
          presentationTicket,
          launchIdentity: {
            launchId: submission.launchId,
            messageId: submission.clientUserMessageId,
            acceptedAt: submission.acceptedAt,
          },
          handOver,
        });
        outgoingMessageOwner.update(submission.launchId, {
          threadId: result.threadId,
          phase: "startingTurn",
        });
        // The chat lists catch up behind the send.
        void onRefreshSessions(input.projectId).catch(() => {});
      };
      return {
        sessionId: targetSessionId,
        messageId: submission.clientUserMessageId,
        delivered: tracked(submission, null, "startingThread", deliver),
      };
    },
    [
      launchAgentRuntimeSession,
      onEnsureDefaultDraftSessionForProject,
      onRefreshSessions,
      workbenchOwner,
    ],
  );

  const sendToThread = useCallback(
    async (input: PageChatThreadSendInput & PageChatSource): Promise<PageChatSend> => {
      const submittedPresentation =
        input.submittedPresentation ?? readCodexSubmissionPresentation(workbenchOwner);
      const resolveSession = () =>
        onResolveChatSessionForThread(input.threadId).then((session) => {
          if (!session.executionRef)
            throw new Error(
              getIntl().formatMessage({
                id: "workbench.usePageChatSendPort.missingExecutionOwner",
                defaultMessage:
                  "This imported conversation has no execution owner. Open a new chat to send.",
              }),
            );
          return { ...session, threadId: session.executionRef.threadId };
        });
      // A chat the picker named is shown to at once; one it did not is found first.
      const known = input.sessionId
        ? { id: input.sessionId, projectId: input.projectId, threadId: input.threadId }
        : await resolveSession();
      const session = input.sessionId ? resolveSession() : Promise.resolve(known);
      session.catch(() => {});
      // The message stands in its chat at once, where the chat will take it: as the next
      // message, inside its current turn, or in its queue.
      const activity = agentRuntimeActivityStore.read(known.id);
      const delivery = resolvePageChatDelivery({
        status: activity?.status ?? null,
        queueFollowUps,
        startsNewTurn: (input.promptInput.agentConfigs?.length ?? 0) > 0,
      });
      const outgoing = outgoingMessageOwner.begin({
        originProjectId: known.projectId,
        originSessionId: known.id,
        threadId: known.threadId,
        prompt: input.promptInput.text,
        promptInput: input.promptInput,
        ...(delivery === "send" ? {} : { followUp: delivery }),
        ...(delivery === "steer" && activity?.activeRunId
          ? { steerTarget: { turnId: activity.activeRunId, clientUserMessageId: null } }
          : {}),
      });
      const deliver = async (handOver: HandOverOutgoingMessage) => {
        const [target, promptInput, presentationTicket] = await Promise.all([
          session,
          deliverableContent(input, input, outgoing.launchId),
          captureCodexTurnPresentation(
            workbenchOwner,
            { kind: "thread", threadId: known.threadId },
            submittedPresentation,
          ),
        ]);
        if (target.threadId !== known.threadId)
          outgoingMessageOwner.update(outgoing.launchId, { threadId: target.threadId });
        // The Page is handed off only once its content can go; message admission checks the chat.
        const message = prepareAgentMessage(promptInput.text, promptInput, {
          images: true,
          agentConfigs: true,
        });
        await onHandOffPageToChat({ pageId: input.pageId, sessionId: target.id });
        const request = {
          sessionId: target.id,
          threadId: target.threadId,
          presentationTicket,
          message: {
            messageId: outgoing.clientUserMessageId,
            ...message,
            images: agentRuntimePromptImages(promptInput),
            ...(promptInput.agentConfigs !== undefined
              ? { agentConfigs: promptInput.agentConfigs }
              : {}),
            ...(await readModsLeftOut(target.id)),
          },
          submittedAt: Math.floor(outgoing.acceptedAt),
        };
        const recipient = { sessionId: target.id, threadId: target.threadId };
        // A Page send into a running chat follows the Composer's own Queue/Steer default,
        // the same one its send controls describe.
        if (!queueFollowUps) {
          await handOver(recipient, () => agentRuntimeRuntime.message(request));
          return;
        }
        const accepted = await handOver(recipient, () => agentRuntimeRuntime.queueMessage(request));
        outgoingMessageOwner.admitQueue(outgoing.clientUserMessageId, accepted.sequence);
      };
      return {
        sessionId: known.id,
        messageId: outgoing.clientUserMessageId,
        // One lane per chat keeps this send in order with the Composer's.
        delivered: tracked(outgoing, known.threadId, "startingTurn", deliver),
      };
    },
    [
      onHandOffPageToChat,
      onResolveChatSessionForThread,
      queueFollowUps,
      readModsLeftOut,
      workbenchOwner,
    ],
  );

  return { startChat, sendToThread };
}
