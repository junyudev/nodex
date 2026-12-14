import type { WorkbenchSubmitPresentation } from "../../shared/nodex-app-tools/workbench";
import type { CodexPromptInput } from "./types";

/** Page content on its way to a chat. */
interface PageChatSendContent {
  readonly prompt: string;
  readonly promptInput?: CodexPromptInput;
  readonly submittedPresentation?: WorkbenchSubmitPresentation;
  /**
   * Settles once the Page's latest edits are durable. The message appears in its chat at once;
   * only its delivery waits for this, so an Agent reading the Page sees what was sent.
   */
  readonly ready?: Promise<void>;
}

/** A Page send to a chat that exists. */
export interface PageChatThreadSendInput extends PageChatSendContent {
  readonly threadId: string;
}

/** A Page send that starts a chat, in a given draft Session or a new one in the Project. */
export interface PageChatLaunchInput extends PageChatSendContent {
  readonly projectId: string | null;
  readonly targetSessionId?: string;
  readonly threadName?: string;
}

/** The message accepted by a Page send, whether it starts, queues, or steers a Turn. */
export interface PageChatSendResult {
  readonly sessionId: string;
  readonly threadId: string;
  readonly messageId: string;
}
