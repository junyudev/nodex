import { NodexButton } from "@/components/ui/button";
import { NodexSettingsRow } from "@/components/ui/settings";
import { agentRuntimeProviderLabel } from "@/lib/agent-runtime-model-selection";
import { useIntl } from "@/lib/i18n";
import { type AgentUpdate, useAgentUpdate } from "./agent-update";

/** Newer releases of one Agent's installations. Settings shows nothing while they are current. */
export function AgentUpdateRows({
  updates,
  agentCount,
}: {
  readonly updates: readonly AgentUpdate[];
  /** The Agents that are on, so an update that covers only some of them can name which. */
  readonly agentCount: number;
}) {
  const intl = useIntl();
  const { running, start } = useAgentUpdate();
  return updates.map((update) => {
    const { offer, label, providers } = update;
    const updating = running(update);
    return (
      <NodexSettingsRow
        key={offer.installation}
        label={
          providers.length < agentCount
            ? intl.formatMessage(
                {
                  id: "agentUpdate.availableFor",
                  defaultMessage: "{label} {version} is available for {agents}",
                },
                {
                  label,
                  version: offer.version,
                  agents: intl.formatList(
                    providers.map((provider) => agentRuntimeProviderLabel(provider, [])),
                    { type: "conjunction" },
                  ),
                },
              )
            : intl.formatMessage(
                { id: "agentUpdate.available", defaultMessage: "{label} {version} is available" },
                { label, version: offer.version },
              )
        }
        description={[
          offer.models.length > 0
            ? intl.formatMessage(
                {
                  id: "agentUpdate.addsModels",
                  defaultMessage: "Adds {models}. You have {version}.",
                },
                {
                  models: intl.formatList(offer.models, { type: "conjunction" }),
                  version: offer.currentVersion,
                },
              )
            : intl.formatMessage(
                { id: "agentUpdate.installedVersion", defaultMessage: "You have {version}." },
                { version: offer.currentVersion },
              ),
          offer.canUpdate
            ? null
            : intl.formatMessage({
                id: "agentUpdate.updateYourself",
                defaultMessage: "Update it the way you installed it.",
              }),
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {offer.canUpdate ? (
          <NodexButton
            size="toolbar"
            variant="secondary"
            disabled={updating}
            focusableWhenDisabled
            onClick={() => void start({ instanceId: providers[0].instanceId, label })}
          >
            {updating
              ? intl.formatMessage({ id: "agentUpdate.updating", defaultMessage: "Updating…" })
              : intl.formatMessage({
                  id: "opencodeSetup.opencodeSetupModel.update",
                  defaultMessage: "Update",
                })}
          </NodexButton>
        ) : null}
      </NodexSettingsRow>
    );
  });
}
