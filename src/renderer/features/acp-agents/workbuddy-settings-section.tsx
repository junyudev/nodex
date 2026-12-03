import { AgentProviderIcon } from "@/components/shared/icons";
import { NodexButton, NodexSwitch } from "@/components/ui/button";
import {
  NodexSettingsRow,
  NodexSettingsSection,
  type NodexSettingsDisclosureState,
} from "@/components/ui/settings";
import { toast } from "@/components/ui/toast";
import { InstanceModels } from "@/features/model-policy/agent-models";
import { useAgentSettingsNavigation } from "@/lib/agent-settings-navigation";
import { openExternalUrl } from "@/lib/file-system-operations";
import { FormattedMessage, useIntl } from "@/lib/i18n";
import { appScope, useScopeHandle } from "@/lib/maitai";
import { useSubscriptionUsage } from "@/lib/use-subscription-usage";
import { formatUsageBalance } from "@/lib/usage-meter";
import { workBuddySites, type WorkBuddySite } from "@nodex/agent-runtime/workbuddy-sites";
import { AcpAgentAccount } from "./acp-agent-account";
import { acpInstanceStatus } from "./acp-agent-model";
import { acpAgentsOwner, useAcpAgents } from "./use-acp-agents";
import { openWorkBuddySetupDialog, siteLabel } from "./workbuddy-setup-dialog";

export function WorkBuddySettingsSection({
  disclosure,
}: {
  readonly disclosure: NodexSettingsDisclosureState;
}) {
  const snapshot = useAcpAgents(acpAgentsOwner);
  const intl = useIntl();
  const configured = workBuddySites.filter((site) =>
    snapshot.settings?.instances.some((entry) => entry.id === site.instanceId),
  );
  const app = useScopeHandle(appScope);
  const navigate = useAgentSettingsNavigation();
  const add = () => {
    const missing = workBuddySites.filter((site) => !configured.includes(site));
    openWorkBuddySetupDialog(app, {
      owner: acpAgentsOwner,
      ...(missing.length === 1 ? { site: missing[0] } : {}),
      onOpenSettings: () => navigate?.("workbuddy"),
    });
  };
  return (
    <NodexSettingsSection
      id="workbuddy"
      title="WorkBuddy"
      icon={<AgentProviderIcon kind="workbuddy" />}
      disclosure={disclosure}
      summary={configured.map((site) => siteLabel(site, intl)).join(" · ")}
    >
      {configured.map((site) => (
        <WorkBuddyConnection key={site.id} site={site} />
      ))}
      {configured.length < workBuddySites.length ? (
        <NodexSettingsRow
          label={
            <FormattedMessage
              id="workbuddy.settings.connection"
              defaultMessage="WorkBuddy connection"
            />
          }
        >
          <NodexButton
            size="toolbar"
            variant="secondary"
            disabled={!snapshot.settings}
            onClick={add}
          >
            <FormattedMessage id="workbuddy.addConnection" defaultMessage="Add connection" />
          </NodexButton>
        </NodexSettingsRow>
      ) : null}
    </NodexSettingsSection>
  );
}

function WorkBuddyConnection({ site }: { readonly site: WorkBuddySite }) {
  const intl = useIntl();
  const navigate = useAgentSettingsNavigation();
  const app = useScopeHandle(appScope);
  const snapshot = useAcpAgents(acpAgentsOwner);
  const id = site.instanceId;
  const instance = snapshot.settings?.instances.find((entry) => entry.id === id);
  const provider = snapshot.providers.get(id);
  const activity = snapshot.activities.get(id);
  const status =
    instance &&
    acpInstanceStatus(
      { instance, provider, activity, inspection: snapshot.inspections.get(id) },
      intl,
    );
  const usage = useSubscriptionUsage();
  const currentLimits = provider?.usageLimits;
  const meterLimits = usage?.snapshot?.providers?.find((row) => row.instanceId === id)?.usageLimits;
  const limits =
    meterLimits &&
    (!currentLimits ||
      (meterLimits.credentialFingerprint === currentLimits.credentialFingerprint &&
        meterLimits.checkedAt >= currentLimits.checkedAt))
      ? meterLimits
      : currentLimits;
  const amount =
    limits?.creditBalance &&
    formatUsageBalance({ amount: limits.creditBalance.remaining, currency: null });
  const setup = () =>
    openWorkBuddySetupDialog(app, {
      owner: acpAgentsOwner,
      site,
      onOpenSettings: () => navigate?.("workbuddy"),
    });
  return (
    <div role="group" aria-label={siteLabel(site, intl)}>
      <NodexSettingsRow label={siteLabel(site, intl)} description={status?.detail}>
        {instance ? (
          <NodexSwitch
            checked={instance.enabled}
            ariaLabel={siteLabel(site, intl)}
            onCheckedChange={(enabled) => {
              void acpAgentsOwner.setEnabled(id, enabled).then((result) => {
                if (!result.ok) toast.danger(result.message);
              });
            }}
          />
        ) : null}
      </NodexSettingsRow>
      {instance?.enabled && status ? (
        <>
          {status.action && status.action !== "sign-in" ? (
            <NodexSettingsRow label={status.label}>
              <NodexButton size="toolbar" variant="secondary" onClick={setup}>
                <FormattedMessage id="acpAgents.workBuddy.setUp" defaultMessage="Set up" />
              </NodexButton>
            </NodexSettingsRow>
          ) : null}
          <AcpAgentAccount
            instance={instance}
            provider={provider}
            status={status}
            activity={activity}
            owner={acpAgentsOwner}
          />
          {provider?.auth.status === "authenticated" ? (
            <NodexSettingsRow
              label={intl.formatMessage({
                id: "workbuddy.settings.balance",
                defaultMessage: "Credit balance",
              })}
              description={
                limits?.unavailable && amount
                  ? intl.formatMessage(
                      { id: "workbuddy.settings.lastRead", defaultMessage: "Last read {time}" },
                      { time: intl.formatTime(new Date(limits.checkedAt)) },
                    )
                  : limits?.creditBalance?.plan
              }
            >
              <span className="tabular-nums">
                {amount ??
                  (limits?.unavailable
                    ? intl.formatMessage({
                        id: "acpAgents.acpAgentModel.unavailable",
                        defaultMessage: "Unavailable",
                      })
                    : "—")}
              </span>
              <NodexButton
                size="toolbar"
                variant="ghost"
                onClick={() => void openExternalUrl(site.usageUrl)}
              >
                <FormattedMessage id="workbuddy.settings.viewUsage" defaultMessage="View usage" />
              </NodexButton>
            </NodexSettingsRow>
          ) : null}
          <InstanceModels instanceId={id} />
        </>
      ) : null}
    </div>
  );
}
