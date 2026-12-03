import { workBuddySites } from "@nodex/agent-runtime/workbuddy-sites";
import { workBuddyAgent } from "../../shared/agents/workbuddy";
import {
  agentDefinition,
  agentSettingsSections,
  type AgentSettingsAnchor,
} from "../../shared/agents/registry";
import { createContext, useContext, type ReactNode } from "react";
import type { AgentBackendBinding } from "../../shared/agent-backend";
import { providerKeyConnectionIdOfInstanceId } from "../../shared/provider-keys";
import { spendsNodexCredit } from "../../shared/model-policy";
import { isAcpAgentsAnchor } from "@/features/acp-agents/acp-agent-model";
import {
  isProviderKeyAnchor,
  providerKeyAnchor,
} from "@/features/provider-keys/provider-key-anchor";

export type AgentSettingsKind = AgentSettingsAnchor;

/** Settings › Agents' first card: Nodex's own models, which spend credits. */
export const NODEX_MODELS_ANCHOR = "nodex";

/** Opens Settings > Agents at a section or one item in it. */
type OpenAgentSettings = (kind?: AgentSettingsKind, instanceId?: string) => void;

export function agentSettingsAnchor(kind: AgentSettingsKind, instanceId?: string) {
  if (!instanceId) return kind;
  if (kind === "keys") return providerKeyAnchor(instanceId);
  const section = agentSettingsSections.find((section) => section.settingsAnchor === kind);
  return section && "profileAnchorPrefix" in section
    ? `${section.profileAnchorPrefix}${instanceId}`
    : kind;
}

/** Where a provider's models are switched: Nodex's own card, or the card of the Agent running them. */
export function agentModelsSettingsAnchor(provider: {
  readonly driver: string;
  readonly instanceId: string;
  readonly source?: string | undefined;
}): string | undefined {
  if (spendsNodexCredit(provider)) return NODEX_MODELS_ANCHOR;
  const target = agentSettingsTarget(provider);
  return target.kind && agentSettingsAnchor(target.kind, target.instanceId);
}

/** A setup entry may precede the creation of a configured instance. */
export type AgentSetupTarget = Pick<AgentBackendBinding, "driver"> &
  Partial<Pick<AgentBackendBinding, "instanceId">>;

/** Where an Agent's settings live: an API key's connection, an ACP instance or its backend. */
export function agentSettingsTarget(binding: AgentSetupTarget): {
  readonly kind: AgentSettingsKind | undefined;
  readonly instanceId?: string;
} {
  const connectionId =
    binding.instanceId && providerKeyConnectionIdOfInstanceId(binding.instanceId);
  if (connectionId) return { kind: "keys", instanceId: connectionId };
  const definition = agentDefinition(binding.driver);
  const kind = agentSettingsSections.find(
    (section) => section.settingsAnchor === definition.settingsAnchor,
  )?.settingsAnchor;
  return {
    kind,
    ...(definition.profileAnchorPrefix ? { instanceId: binding.instanceId } : {}),
  };
}
/** The section a deep link or search result opens: the one it names or the one containing it. */
export function agentSettingsKindForAnchor(
  anchor: string | null | undefined,
): AgentSettingsKind | null {
  if (!anchor) return null;
  if (workBuddySites.some((site) => anchor === "acp-agent-" + site.instanceId))
    return workBuddyAgent.settingsAnchor;
  if (isAcpAgentsAnchor(anchor)) return "acp";
  if (isProviderKeyAnchor(anchor)) return "keys";
  return (
    agentSettingsSections.find(
      (section) =>
        section.settingsAnchor === anchor ||
        ("profileAnchorPrefix" in section && anchor.startsWith(section.profileAnchorPrefix)),
    )?.settingsAnchor ?? null
  );
}

const AgentSettingsNavigationContext = createContext<OpenAgentSettings | null>(null);

/** The current Workbench window owns settings navigation. */
export function AgentSettingsNavigationProvider({
  openAgentSettings,
  children,
}: {
  openAgentSettings: OpenAgentSettings;
  children: ReactNode;
}) {
  return (
    <AgentSettingsNavigationContext value={openAgentSettings}>
      {children}
    </AgentSettingsNavigationContext>
  );
}

export const useAgentSettingsNavigation = () => useContext(AgentSettingsNavigationContext);
