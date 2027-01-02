import { defineMessage } from "./i18n/messages";

/** A chat cannot go while another chat still shows the history it was forked from. */
export const CHAT_HISTORY_IN_USE = defineMessage({
  id: "shared.chatDeletion.historyInUse",
  defaultMessage: "Chats forked from this one still use its history. Delete them first.",
});
