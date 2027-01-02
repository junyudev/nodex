import { join } from "node:path";

/** Files that belong to messages. Every Agent may write here, whatever its chat's workspace is. */
export const agentRuntimeAttachmentsFolder = (nodexHome: string): string =>
  join(nodexHome, "agent-runtime", "userdata", "attachments");

/** Where a chat's Agent keeps the HTML views it draws, so none of them lands in a repository. */
export const replyViewsFolder = (nodexHome: string, sessionId: string): string =>
  // Named by the chat's identity alone, which must stay one portable folder name.
  join(agentRuntimeAttachmentsFolder(nodexHome), "views", sessionId.replace(/[^\w-]/gu, "-"));
