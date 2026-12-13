import { useState } from "react";

import { AppStatusNotice, AppStatusNoticeAction } from "@/components/app-status-notice";
import { RotateCcw } from "@/components/shared/icons/generic-icons";
import { useIntl, type IntlShape } from "@/lib/i18n";

import type { AutomaticRestartNotice as AutomaticRestart } from "../../shared/app-startup";

const restartTime = (occurredAt: string, intl: IntlShape): string => {
  const at = new Date(occurredAt);
  const sameDay = at.toDateString() === new Date().toDateString();
  return sameDay
    ? intl.formatTime(at, { hour: "numeric", minute: "2-digit" })
    : intl.formatDate(at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

const restartReason = (restart: AutomaticRestart, intl: IntlShape): string => {
  switch (restart.cause) {
    case "service":
      return intl.formatMessage({
        id: "components.automaticRestartNotice.service",
        defaultMessage: "It could not keep using its local data service.",
      });
    case "protocol":
      return intl.formatMessage({
        id: "components.automaticRestartNotice.protocol",
        defaultMessage: "It received incompatible data from its local data service.",
      });
    case "runtime":
      return intl.formatMessage({
        id: "components.automaticRestartNotice.runtime",
        defaultMessage: "It ran into an internal error.",
      });
  }
};

/**
 * Explains, once, that Nodex restarted itself after a failure. Chats that were running say in
 * their own transcripts that they resumed, so this only answers why the window reopened.
 */
export function AutomaticRestartNotice({ restart }: { readonly restart: AutomaticRestart | null }) {
  const intl = useIntl();
  const [dismissed, setDismissed] = useState(false);
  if (!restart || dismissed) return null;
  return (
    <AppStatusNotice
      actions={
        <AppStatusNoticeAction onClick={() => setDismissed(true)} subdued>
          {intl.formatMessage({
            id: "components.automaticRestartNotice.dismiss",
            defaultMessage: "Dismiss",
          })}
        </AppStatusNoticeAction>
      }
      detail={restartReason(restart, intl)}
      icon={<RotateCcw className="icon-2xs shrink-0 text-token-description-foreground" />}
      label={intl.formatMessage(
        {
          id: "components.automaticRestartNotice.label",
          defaultMessage: "Nodex restarted itself at {time}",
        },
        { time: restartTime(restart.occurredAt, intl) },
      )}
    />
  );
}
