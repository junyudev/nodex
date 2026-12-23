import { createContext, useContext } from "react";
import { defineMessage } from "@/lib/i18n";
import type { CodexPromptInput } from "@/lib/types";

/** How a chat picker marks the chat whose Scene it opened in, which it lists first. */
export const CURRENT_CHAT_LABEL = "This chat";
export const CURRENT_CHAT_LABEL_MESSAGE = defineMessage({
  id: "lib.pageChatActions.currentChat",
  defaultMessage: "This chat",
});

/**
 * An existing chat names its Session and Project when they are known, so a send can stand in that
 * chat at once and mentions of it can name its Session.
 */
export type ChatDestinationTarget =
  | {
      readonly kind: "thread";
      readonly threadId: string;
      readonly sessionId: string | null;
      readonly projectId: string | null;
    }
  | { readonly kind: "new-thread"; readonly sessionId?: string };

export interface OpenPageInNewChatInput {
  readonly projectId: string | null;
  readonly pageId: string;
  readonly pageKey?: string;
  readonly titleSnapshot?: string;
}

export interface SendPageToChatInput extends OpenPageInNewChatInput {
  readonly projectId: string;
  readonly target: ChatDestinationTarget;
}

/** Pages to show in a chat's right panel, in tab order. */
export interface ShowPagesInChatInput {
  readonly sessionId: string;
  readonly pages: readonly { readonly pageId: string; readonly titleSnapshot?: string }[];
}

export type ShowPagesInChat = (input: ShowPagesInChatInput) => Promise<void>;

/** The Workbench's command that shows Pages beside a chat while the person stays where they are. */
export const ShowPagesInChatContext = createContext<ShowPagesInChat | null>(null);

export function useShowPagesInChat(): ShowPagesInChat | null {
  return useContext(ShowPagesInChatContext);
}

/** One Page to open beside its chat, taking the person to that chat. */
export interface OpenPageInChatInput {
  readonly sessionId: string;
  readonly page: ShowPagesInChatInput["pages"][number];
}

/** A chat started about a Page from a written request, which does not make the Page its work. */
export interface StartPageChatInput extends OpenPageInNewChatInput {
  readonly prompt: string;
}

export interface PagePromptContext {
  readonly pageId: string;
  readonly pageKey?: string;
  readonly projectId: string;
  readonly title: string;
  readonly source: string;
  readonly promptInput: CodexPromptInput;
}
