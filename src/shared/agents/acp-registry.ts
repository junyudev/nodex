import type { AgentDefinition } from "./definition.ts";

export const acpRegistryAgent = {
  driver: "acpRegistry",
  analyticsFamily: "acp",
  label: "Agent",
  conversationLabel: null,
  settingsAnchor: "acp",
  profileAnchorPrefix: "acp-agent-",
  profileBased: true,
  setup: { signIn: { via: "dialog" }, models: "discover" },
  capabilities: { automation: { modelSource: "discovery" } },
} as const satisfies AgentDefinition;

/** The dedicated WorkBuddy connection has the same identity before and after setup. */
export const WORKBUDDY_BINDING = {
  driver: acpRegistryAgent.driver,
  instanceId: "acp-workbuddy",
} as const;
