import { workBuddySiteFor } from "@nodex/agent-runtime/workbuddy-sites";
import { workBuddyAgent } from "./workbuddy.ts";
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

/** Instance IDs also identify historical WorkBuddy chats and their managed account. */
export const managedAcpBinding = (instanceId: string) =>
  workBuddySiteFor(instanceId)
    ? { driver: workBuddyAgent.driver, instanceId }
    : { driver: acpRegistryAgent.driver, instanceId };
