import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useQueryClient } from "@tanstack/react-query";
import type { InboxSendInput, InboxSendResult } from "../../../shared/inbox";
import { sendInboxMessage } from "@/lib/inbox-runtime";
import { commitReceipt } from "@/lib/local-intents";
import { inboxIntentsFor, sentInboxItem, waitsInInbox } from "./inbox-intents";
import { invalidateInbox } from "./use-inbox";

/** Sends a capture from any surface; the window's Inbox lists it from Core's answer on. */
export function useSendInboxMessage(): (input: InboxSendInput) => Promise<InboxSendResult> {
  const queryClient = useQueryClient();
  return async (input) => {
    return runWithCleanup(
      async () => {
        const { value, commitSeq } = await commitReceipt(sendInboxMessage(input));
        if (waitsInInbox(input))
          inboxIntentsFor(queryClient).show(
            { kind: "enter", items: [sentInboxItem(input)] },
            commitSeq,
          );
        return value;
      },
      {
        cleanup: () => {
          void invalidateInbox(queryClient);
        },
      },
    );
  };
}
