import { getIntl } from "@/lib/i18n";
import { toast } from "@/components/ui/toast";

/** Direct sends have no picker to hold their error, so a failure surfaces as one toast. */
export function reportNfmChatSendFailure(error: unknown): void {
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
