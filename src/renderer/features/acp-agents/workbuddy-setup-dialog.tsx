import { FormattedMessage, useIntl } from "@/lib/i18n";
import { useEffect, useState } from "react";
import { AgentInstanceIcon } from "@/components/shared/icons";
import {
  NodexDialog,
  NodexDialogAction,
  NodexDialogBody,
  NodexDialogContent,
  NodexDialogFooter,
  NodexDialogFrame,
  NodexDialogHeader,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import type { ScopeHandle } from "@/lib/maitai";
import { openModal, type ModalCloseProps } from "@/lib/modal-registry";
import {
  WORKBUDDY_INSTANCE_ID,
  WORKBUDDY_NAME,
  WORKBUDDY_REGISTRY_AGENT_ID,
  type AcpAgentInstanceInput,
} from "../../../shared/acp-agent-settings";
import type { AcpResult } from "../../../shared/acp-api";
import { WORKBUDDY_BINDING } from "../../../shared/agents/acp-registry";
import { AcpInstallPreviewDetails } from "./acp-agent-add-dialog";
import { acpAvailabilityText, acpFailureText, type AcpInstallPreview } from "./acp-agent-model";
import { AcpAgentSetupDialog } from "./acp-agent-setup-dialog";
import type { AcpAgentsOwner } from "./acp-agents-owner";
import { useAcpAgents } from "./use-acp-agents";

const WORKBUDDY_INSTANCE: AcpAgentInstanceInput = {
  id: WORKBUDDY_INSTANCE_ID,
  preset: "workbuddy",
  agentDefinitionId: WORKBUDDY_REGISTRY_AGENT_ID,
  displayName: WORKBUDDY_NAME,
  enabled: true,
  source: { kind: "registry", agentId: WORKBUDDY_REGISTRY_AGENT_ID, distribution: "auto" },
  credentials: { kind: "managed-home" },
  proxy: "inherit-host",
  environment: [],
  customModels: [],
};

interface WorkBuddySetupDialogProps extends ModalCloseProps {
  readonly owner: AcpAgentsOwner;
  readonly onShowModels?: () => void;
  readonly onOpenSettings: (instanceId: string) => void;
}

export function openWorkBuddySetupDialog(
  appHandle: ScopeHandle,
  props: Omit<WorkBuddySetupDialogProps, "onClose">,
): void {
  openModal(appHandle, WorkBuddySetupDialog, props);
}

function WorkBuddySetupDialog({
  owner,
  onClose,
  onOpenSettings,
  onShowModels,
}: WorkBuddySetupDialogProps) {
  const snapshot = useAcpAgents(owner);
  const instance = snapshot.settings?.instances.find(({ id }) => id === WORKBUDDY_INSTANCE_ID);
  if (instance)
    return (
      <AcpAgentSetupDialog
        owner={owner}
        instanceId={instance.id}
        onClose={onClose}
        onOpenSettings={() => onOpenSettings(instance.id)}
        {...(onShowModels ? { onShowModels } : {})}
      />
    );
  return (
    <WorkBuddyInstallDialog
      owner={owner}
      settingsReady={snapshot.settings !== null}
      settingsError={snapshot.loadError}
      onClose={onClose}
    />
  );
}

/** Fetch the Registry before reading its exact installation preview. */
async function loadWorkBuddyPreview(owner: AcpAgentsOwner): Promise<AcpResult<AcpInstallPreview>> {
  const result = await owner.search(WORKBUDDY_REGISTRY_AGENT_ID);
  return result.ok ? owner.previewInstall(WORKBUDDY_REGISTRY_AGENT_ID, "auto") : result;
}

function WorkBuddyInstallDialog({
  owner,
  settingsReady,
  settingsError,
  onClose,
}: ModalCloseProps & {
  readonly owner: AcpAgentsOwner;
  readonly settingsReady: boolean;
  readonly settingsError: string | null;
}) {
  const intl = useIntl();
  const [preview, setPreview] = useState<AcpResult<AcpInstallPreview> | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void loadWorkBuddyPreview(owner).then((result) => {
      if (current) setPreview(result);
    });
    return () => {
      current = false;
    };
  }, [owner]);

  const reviewed = preview?.ok ? preview.value : null;
  const previewFailure = preview && !preview.ok ? acpFailureText(preview.error, "install") : null;
  const unavailable =
    reviewed && !reviewed.available
      ? (acpAvailabilityText(reviewed.reason, reviewed.runner, intl) ??
        intl.formatMessage({
          id: "acpAgents.acpAgentAddDialog.unavailableHere",
          defaultMessage: "Not available here",
        }))
      : null;
  const failure = saveError ?? settingsError ?? previewFailure ?? unavailable;

  const retry = () => {
    if (settingsError) owner.refresh();
    if (!preview) return;
    setPreview(null);
    void loadWorkBuddyPreview(owner).then(setPreview);
  };

  const install = async () => {
    if (saving || !settingsReady || !reviewed?.available) return;
    setSaveError(null);
    setSaving(true);
    const saved = await owner.addInstance(WORKBUDDY_INSTANCE);
    if (!saved.ok) {
      setSaving(false);
      setSaveError(saved.message);
      return;
    }
    owner.install(
      WORKBUDDY_INSTANCE_ID,
      {
        agentId: WORKBUDDY_REGISTRY_AGENT_ID,
        distribution: "auto",
        expectedInstallationId: reviewed.installationId,
      },
      "connect",
    );
  };

  return (
    <NodexDialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <NodexDialogContent size="default">
        <NodexDialogFrame>
          <NodexDialogHeader>
            <NodexDialogTitle className="flex items-center gap-2">
              <AgentInstanceIcon binding={WORKBUDDY_BINDING} className="icon-sm" />
              {WORKBUDDY_NAME}
            </NodexDialogTitle>
          </NodexDialogHeader>
          <NodexDialogBody className="gap-2">
            {reviewed ? <AcpInstallPreviewDetails preview={reviewed} /> : null}
            {failure ? (
              <p role="alert" className="text-sm text-danger">
                {failure}
              </p>
            ) : !reviewed || !settingsReady ? (
              <p role="status" className="text-sm text-token-text-secondary">
                <FormattedMessage
                  id="acpAgents.acpAgentAddDialog.checkingInstallation"
                  defaultMessage="Checking installation…"
                />
              </p>
            ) : null}
          </NodexDialogBody>
          <NodexDialogFooter>
            {previewFailure || settingsError || unavailable ? (
              <NodexDialogAction tone="primary" onClick={retry}>
                <FormattedMessage
                  id="acpAgents.acpAgentSetupDialog.tryAgain"
                  defaultMessage="Try again"
                />
              </NodexDialogAction>
            ) : (
              <NodexDialogAction
                tone="primary"
                disabled={saving || !settingsReady || !reviewed?.available}
                onClick={() => void install()}
              >
                {saving ? (
                  <FormattedMessage
                    id="acpAgents.acpAgentAddDialog.adding"
                    defaultMessage="Adding…"
                  />
                ) : (
                  <FormattedMessage
                    id="acpAgents.acpAgentSetupDialog.installAndConnect"
                    defaultMessage="Install and connect"
                  />
                )}
              </NodexDialogAction>
            )}
          </NodexDialogFooter>
        </NodexDialogFrame>
      </NodexDialogContent>
    </NodexDialog>
  );
}
