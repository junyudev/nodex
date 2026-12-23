import type { WorkbenchSubmitPresentation } from "../../shared/nodex-app-tools/workbench";
import type { ContentRoutingContext } from "../../shared/content-routing-context";
import type { CodexPromptInput } from "./types";

/** The Page a send comes from; its images are read with that Page's access. */
export interface PageChatSource {
  readonly pageId: string;
  readonly routingContext: ContentRoutingContext;
}

/** Page content on its way to a chat. */
export interface PageChatSendContent {
  /** The message as its chat shows it the moment it is sent. */
  readonly promptInput: CodexPromptInput;
  readonly submittedPresentation?: WorkbenchSubmitPresentation;
  /**
   * Settles once the message may be delivered: the Page's latest edits are durable, so an Agent
   * reading the Page sees what was sent, or the Page's content has loaded. Content it resolves
   * with replaces the message shown until then.
   */
  readonly ready?: Promise<CodexPromptInput | void>;
}

/** A Page send to a chat that exists; its Session and Project are known when the picker knew them. */
export interface PageChatThreadSendInput extends PageChatSendContent {
  readonly threadId: string;
  readonly sessionId: string | null;
  readonly projectId: string | null;
}

/** A Page send that starts a chat, in a given draft Session or a new one in the Project. */
export interface PageChatLaunchInput extends PageChatSendContent {
  readonly projectId: string | null;
  readonly targetSessionId?: string;
  readonly threadName?: string;
  /** False for a chat that only mentions the Page: linking it would hand it over as work. */
  readonly startsWork?: boolean;
}

/**
 * A Page send its chat has taken: the message stands there from now on. `delivered` settles when
 * the chat has it, and rejects with the reason it was not sent, which also marks it Not sent there.
 */
export interface PageChatSend {
  readonly sessionId: string;
  readonly messageId: string;
  readonly delivered: Promise<void>;
}
