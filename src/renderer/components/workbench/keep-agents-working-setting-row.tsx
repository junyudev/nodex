import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DEFAULT_AGENT_RUNTIME_SETTINGS } from "../../../shared/agent-runtime-settings";
import { NodexSwitch } from "@/components/ui/button";
import {
  agentRuntimeSettingsQueryOptions,
  updateAgentRuntimeSettings,
} from "@/lib/agent-runtime-settings";
import { toastFailure } from "@/lib/failure-toast";
import { useIntl } from "@/lib/i18n";
import { isRemoteSpace } from "@/lib/renderer-space";
import { readSettingsHostPresentation } from "@/lib/settings-host-presentation";
import { NodexSettingsRow } from "../ui/settings";
import { settingsMessages } from "./workbench-settings-search-catalog";

/** Whether quitting hands this Profile's Agents to a background Host instead of stopping them. */
export function KeepAgentsWorkingSettingRow() {
  if (isRemoteSpace() || !readSettingsHostPresentation().backgroundAgents) return null;
  return <KeepAgentsWorkingControl />;
}

function KeepAgentsWorkingControl() {
  const intl = useIntl();
  const client = useQueryClient();
  const settings = useQuery(agentRuntimeSettingsQueryOptions());
  const label = intl.formatMessage(settingsMessages.generalKeepAgentsWorking);
  const save = useMutation({
    mutationFn: (keepWorkingAfterQuit: boolean) =>
      updateAgentRuntimeSettings(client, { keepWorkingAfterQuit }),
    onError: (cause) =>
      toastFailure(
        intl.formatMessage({
          id: "settings.keepAgentsWorking.couldntSave",
          defaultMessage: "Couldn’t save whether Agents keep working after Nodex quits",
        }),
        cause,
      ),
  });
  const saved =
    settings.data?.keepWorkingAfterQuit ?? DEFAULT_AGENT_RUNTIME_SETTINGS.keepWorkingAfterQuit;
  return (
    <NodexSettingsRow
      label={label}
      description={intl.formatMessage(settingsMessages.generalKeepAgentsWorkingDescription)}
    >
      <NodexSwitch
        ariaLabel={label}
        checked={save.isPending ? save.variables : saved}
        disabled={settings.isPending || save.isPending}
        onCheckedChange={(next) => save.mutate(next)}
      />
    </NodexSettingsRow>
  );
}
