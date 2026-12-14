import { useCallback } from "react";
import type { ContentRoutingContext } from "../../../shared/content-routing-context";
import { materializePromptFileImages } from "@/lib/prompt-file-images";
import type { CodexPromptInput } from "@/lib/types";
import type { PageChatLaunchInput, PageChatThreadSendInput } from "@/lib/page-chat-send";
import { usePageChatSender, type PageChatSenderCommands } from "@/lib/use-page-chat-sender";

export interface PageChatSendPortInput extends PageChatSenderCommands {
  /** The Page's own route; Library File images are read through it. */
  readonly routingContext: ContentRoutingContext;
  readonly pageId: string;
  /** Present when the Page is shown beside a chat whose draft can take Page content. */
  readonly onAddToChatComposer?: (promptInput: CodexPromptInput) => void;
}

/** A Page's chat actions: start a chat with its content, send it to a chat, or add it to a draft. */
export function usePageChatSendPort({
  routingContext,
  pageId,
  onAddToChatComposer,
  ...commands
}: PageChatSendPortInput) {
  const { startChat, sendToThread } = usePageChatSender(commands);

  const onStartNewSessionThreadFromEditor = useCallback(
    (input: PageChatLaunchInput) => startChat({ ...input, pageId, routingContext }),
    [pageId, routingContext, startChat],
  );
  const onSendPagePrompt = useCallback(
    (input: PageChatThreadSendInput) => sendToThread({ ...input, pageId, routingContext }),
    [pageId, routingContext, sendToThread],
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
    onStartNewSessionThreadFromEditor,
    onSendPagePrompt,
    ...(onAddToChatComposer ? { onAddPromptToChatComposer: addPromptToChatComposer } : {}),
  };
}
