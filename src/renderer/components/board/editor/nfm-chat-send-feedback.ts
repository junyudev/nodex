import { OutgoingMessageWithdrawnError } from "@/features/conversation-launch/outgoing-message-owner";
import { getIntl } from "@/lib/i18n";
import { toast } from "@/components/ui/toast";

/** Direct sends have no picker to hold their error, so a failure surfaces as one toast. */
export function reportNfmChatSendFailure(error: unknown): void {
  // The person took this message back themselves.
  if (error instanceof OutgoingMessageWithdrawnError) return;
  const description = error instanceof Error ? error.message.trim() : "";
  toast.danger(
    getIntl().formatMessage({
      id: "editor.nfmChatSendFeedback.couldNotSend",
      defaultMessage: "Could not send",
    }),
    {
      id: "nfm-send-to-thread",
      ...(description ? { description } : {}),
    },
  );
}
