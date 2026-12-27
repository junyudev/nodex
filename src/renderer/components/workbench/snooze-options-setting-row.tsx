import { useOpenSnoozeOptions } from "@/components/shared/snooze-menu";
import { NodexButton } from "@/components/ui/button";
import { NodexSettingsRow } from "@/components/ui/settings";
import { describeSnoozeOptions } from "@/lib/chat-snooze";
import { useIntl } from "@/lib/i18n";
import { useSnoozeOptions } from "@/lib/snooze-options";
import { useMinuteNow } from "@/lib/use-minute-now";
import { settingsMessages } from "./workbench-settings-search-catalog";

/** The person's own snooze options in one line, and the editor the snooze dialog also opens. */
export function SnoozeOptionsSettingRow() {
  const intl = useIntl();
  const now = new Date(useMinuteNow());
  const options = useSnoozeOptions();
  const openSnoozeOptions = useOpenSnoozeOptions();
  return (
    <NodexSettingsRow
      label={intl.formatMessage(settingsMessages.chatsSnoozeOptions)}
      description={describeSnoozeOptions(options, now, intl.locale)}
    >
      <NodexButton size="toolbar" variant="secondary" onClick={openSnoozeOptions}>
        {intl.formatMessage({ id: "settings.chats.editSnoozeOptions", defaultMessage: "Edit" })}
      </NodexButton>
    </NodexSettingsRow>
  );
}
