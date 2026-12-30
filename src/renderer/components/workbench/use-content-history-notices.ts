import { useEffect, useEffectEvent } from "react";
import { toast } from "@/components/ui/toast";
import type { ContentEditLocation } from "@/lib/content-edit-issues";
import { subscribeContentHistoryNotices } from "@/lib/content-interaction-history";
import { useIntl } from "@/lib/i18n";
import { CONTENT_HISTORY_TOAST_ID } from "@/lib/surface-history/history-input";
import type { HistoryNotice } from "@/lib/surface-history/owner";

/**
 * Says what became of an edit when nothing on screen shows it: an Undo or Redo changed content
 * somewhere else, or an outcome nobody knew at first turned out to be a refusal.
 */
export const useContentHistoryNotices = (
  openLocation: (location: ContentEditLocation) => void | Promise<unknown>,
): void => {
  const intl = useIntl();
  const tell = useEffectEvent((notice: HistoryNotice) => {
    const { direction, label } = notice;
    if (notice.kind !== "replayed") {
      const told = { id: CONTENT_HISTORY_TOAST_ID, description: notice.reason };
      if (notice.kind === "refused")
        toast.danger(
          intl.formatMessage(
            {
              id: "workbench.useContentHistoryNotices.refused",
              defaultMessage:
                "“{label}” was not {direction, select, forward {saved} undo {undone} other {redone}}",
            },
            { direction, label },
          ),
          told,
        );
      else
        toast.warning(
          intl.formatMessage(
            {
              id: "workbench.useContentHistoryNotices.unconfirmed",
              defaultMessage:
                "“{label}” may not have been {direction, select, forward {saved} undo {undone} other {redone}}",
            },
            { direction, label },
          ),
          told,
        );
      return;
    }
    const { location } = notice;
    if (!location) {
      toast.info(
        intl.formatMessage(
          {
            id: "workbench.useContentHistoryNotices.replayed",
            defaultMessage: "{direction, select, undo {Undid} other {Redid}} “{label}”",
          },
          { direction, label },
        ),
        { id: CONTENT_HISTORY_TOAST_ID },
      );
      return;
    }
    toast.info(
      intl.formatMessage(
        {
          id: "workbench.useContentHistoryNotices.replayedElsewhere",
          defaultMessage: "{direction, select, undo {Undid} other {Redid}} “{label}” in {location}",
        },
        { direction, label, location: location.label },
      ),
      {
        id: CONTENT_HISTORY_TOAST_ID,
        action: {
          label: intl.formatMessage({
            id: "workbench.useContentHistoryNotices.open",
            defaultMessage: "Open",
          }),
          onClick: () => void openLocation(location),
        },
      },
    );
  });
  useEffect(() => subscribeContentHistoryNotices(tell), []);
};
