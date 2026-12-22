import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DEFAULT_AGENT_RUNTIME_SETTINGS } from "../../../shared/agent-runtime-settings";
import { NodexSwitch } from "@/components/ui/button";
import {
  agentRuntimeSettingsQueryOptions,
  updateAgentRuntimeSettings,
} from "@/lib/agent-runtime-settings";
import { toastFailure } from "@/lib/failure-toast";
import { useIntl } from "@/lib/i18n";
import { settingsMessages } from "./workbench-settings-search-catalog";

/** Whether a reply stopped by a usage limit waits for the reset and continues on its own. */
export function UsageLimitContinuationSettingControl() {
  const intl = useIntl();
  const client = useQueryClient();
  const settings = useQuery(agentRuntimeSettingsQueryOptions());
  const save = useMutation({
    mutationFn: (continueAfterUsageLimits: boolean) =>
      updateAgentRuntimeSettings(client, { continueAfterUsageLimits }),
    onError: (cause) =>
      toastFailure(
        intl.formatMessage({
          id: "settings.usageLimitContinuation.couldntSave",
          defaultMessage: "Couldn’t save whether chats continue after usage limits",
        }),
        cause,
      ),
  });
  return (
    <NodexSwitch
      ariaLabel={intl.formatMessage(settingsMessages.chatsContinueAfterUsageLimits)}
      checked={
        save.isPending
          ? save.variables
          : (settings.data?.continueAfterUsageLimits ??
            DEFAULT_AGENT_RUNTIME_SETTINGS.continueAfterUsageLimits)
      }
      disabled={settings.isPending || save.isPending}
      onCheckedChange={(next) => save.mutate(next)}
    />
  );
}
