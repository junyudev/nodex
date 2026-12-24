import { toast } from "@/components/ui/toast";
import { getIntl } from "@/lib/i18n";
import type { PageStageMetadataMutationResult } from "@/lib/page-stage-page";

const reportUnsaved = (): void => {
  toast.danger(
    getIntl().formatMessage({
      id: "board.usePageStageProperties.saveFailed",
      defaultMessage: "Couldn’t save this property. Try again.",
    }),
  );
};

/** Saves a metadata edit the Page already shows; one Core refuses returns, and says so. */
export const savePageMetadata = (
  save: () => Promise<PageStageMetadataMutationResult>,
): Promise<void> =>
  save().then(
    (result) => {
      if (result.status !== "updated") reportUnsaved();
    },
    (error: unknown) => {
      console.error("[page-metadata:save]", error);
      reportUnsaved();
    },
  );
