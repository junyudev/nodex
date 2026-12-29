import { useIntl } from "@/lib/i18n";
import { toast } from "@/components/ui/toast";
import type { DictationError } from "../../../shared/dictation";
import { showDictationStartError } from "./microphone-failure-toast";

export function useComposerDictationNotifications() {
  const intl = useIntl();
  return {
    onStartError: showDictationStartError,
    onTranscribeError: (error: DictationError) => {
      console.error("[composer-dictation:transcribe]", {
        kind: error.kind,
        retryable: error.retryable,
      });
    },
    onUnsupported: () => {
      toast.danger(
        intl.formatMessage({
          id: "conversation.localConversationThreadComposer.dictationDeviceUnavailable",
          defaultMessage: "Dictation is not available on this device",
        }),
        {
          id: "composer-dictation-unavailable",
        },
      );
    },
  };
}
