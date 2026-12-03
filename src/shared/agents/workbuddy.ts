import { workBuddySites } from "@nodex/agent-runtime/workbuddy-sites";
import type { AgentDefinition } from "./definition.ts";

export const workBuddyAgent = {
  driver: "workbuddy",
  label: "WorkBuddy",
  icon: "workbuddy",
  settingsAnchor: "workbuddy",
  profileBased: false,
  setup: { signIn: { via: "dialog" }, models: "discover" },
  capabilities: { automation: { modelSource: "discovery" }, subscriptionUsage: true },
  usageMeter: {
    trackedBySettings: true,
    keepProfileLabel: true,
    preference: "workbuddy",
    label: "WorkBuddy",
  },
} as const satisfies AgentDefinition;

/** The dedicated WorkBuddy connection has the same identity before and after setup. */
export const WORKBUDDY_BINDING = {
  driver: workBuddyAgent.driver,
  instanceId: workBuddySites[0].instanceId,
} as const;
