import { toast } from "@/components/ui/toast";
import { openMicrophoneSettings } from "@/lib/api";
import { getIntl } from "@/lib/i18n";
import type { DictationError } from "../../../shared/dictation";
import { dictationErrorMessage } from "./dictation-errors";

/**
 * Says why a voice feature could not start. The system asks about the microphone only once, so a
 * refusal comes with the way to its settings.
 */
export const showMicrophoneFailure = (title: string, error: DictationError): void => {
  const refused =
    error.kind === "microphone-permission-denied" || error.kind === "microphone-restricted";
  toast.danger(title, {
    id: "microphone-failure",
    description: dictationErrorMessage(error),
    duration: 0,
    action: refused
      ? {
          label: getIntl().formatMessage({
            id: "dictation.microphoneFailure.openSettings",
            defaultMessage: "Open microphone settings",
          }),
          onClick: () => void openMicrophoneSettings(),
        }
      : undefined,
  });
};

export const showDictationStartError = (error: DictationError): void => {
  console.error("[dictation:start]", {
    kind: error.kind,
    operation: error.operation,
    status: error.status,
    nativeName: error.nativeName,
  });
  showMicrophoneFailure(
    getIntl().formatMessage({
      id: "dictation.microphoneFailure.dictationNotStarted",
      defaultMessage: "Unable to start dictation",
    }),
    error,
  );
};
