import { SnoozeOptionsPopover } from "@/components/shared/snooze-menu";
import { NodexButton } from "@/components/ui/button";
import { NodexSettingsRow } from "@/components/ui/settings";
import { describeSnoozeOptions } from "@/lib/chat-snooze";
import { useIntl } from "@/lib/i18n";
import { useSnoozeOptions } from "@/lib/snooze-options";
import { useMinuteNow } from "@/lib/use-minute-now";
import { settingsMessages } from "./workbench-settings-search-catalog";

/** The person's own snooze options in one line, and the editor the custom time also opens. */
export function SnoozeOptionsSettingRow() {
  const intl = useIntl();
  const now = new Date(useMinuteNow());
  const options = useSnoozeOptions();
  return (
    <NodexSettingsRow
      label={intl.formatMessage(settingsMessages.chatsSnoozeOptions)}
      description={describeSnoozeOptions(options, now, intl.locale)}
    >
      <SnoozeOptionsPopover>
        <NodexButton size="toolbar" variant="secondary">
          {intl.formatMessage({ id: "settings.chats.editSnoozeOptions", defaultMessage: "Edit" })}
        </NodexButton>
      </SnoozeOptionsPopover>
    </NodexSettingsRow>
  );
}
