import { useCallback } from "react";
import type { ContentRoutingContext } from "../../../shared/content-routing-context";
import type { PageChatLaunchInput, PageChatThreadSendInput } from "@/lib/page-chat-send";
import { usePageChatSender, type PageChatSenderCommands } from "@/lib/use-page-chat-sender";

export interface PageChatSendPortInput extends PageChatSenderCommands {
  /** The Page's own route; Library File images are read through it. */
  readonly routingContext: ContentRoutingContext;
  readonly pageId: string;
}

/** A Page's chat actions: start a chat with its content, or send it to a chat. */
export function usePageChatSendPort({
  routingContext,
  pageId,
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

  return { onStartNewSessionThreadFromEditor, onSendPagePrompt };
}
