import type {
  AutomationOccurrenceArchiveInput,
  AutomationRunReadStateInput,
  CodexHeartbeatAutomationsEnabledChangedInput,
  CodexHeartbeatAutomationThreadStateChangedInput,
  AutomationCreateInput,
  AutomationDeleteInput,
  AutomationRunNowInput,
  AutomationUpdateInput,
} from "../../shared/types";
import {
  defineRendererCommand,
  invokePlainCommand,
  invokeRendererControl,
} from "./renderer-command";

const automationCommandDefinitions = {
  archiveOccurrence: defineRendererCommand({
    key: "automation.occurrence.archive",
    channel: "automations:occurrences:archive",
    authority: "main",
    owner: "Automations",
    protocol: { kind: "returned_value" },
  }),
  create: defineRendererCommand({
    key: "automation.create",
    channel: "automations:create",
    authority: "main",
    owner: "Automations",
    protocol: { kind: "returned_value" },
  }),
  delete: defineRendererCommand({
    key: "automation.delete",
    channel: "automations:delete",
    authority: "main",
    owner: "Automations",
    protocol: { kind: "returned_value" },
  }),
  setRunReadState: defineRendererCommand({
    key: "automation.run.set_read_state",
    channel: "automations:runs:set-read-state",
    authority: "main",
    owner: "Automations",
    protocol: { kind: "returned_value" },
  }),
  unarchiveOccurrence: defineRendererCommand({
    key: "automation.occurrence.unarchive",
    channel: "automations:occurrences:unarchive",
    authority: "main",
    owner: "Automations",
    protocol: { kind: "returned_value" },
  }),
  update: defineRendererCommand({
    key: "automation.update",
    channel: "automations:update",
    authority: "main",
    owner: "Automations",
    protocol: { kind: "returned_value" },
  }),
} as const;

const {
  archiveOccurrence: archiveAutomationOccurrenceCommand,
  create: createAutomationCommand,
  delete: deleteAutomationCommand,
  setRunReadState: setAutomationRunReadStateCommand,
  unarchiveOccurrence: unarchiveAutomationOccurrenceCommand,
  update: updateAutomationCommand,
} = automationCommandDefinitions;

const runAutomationNowCommand = defineRendererCommand({
  key: "automation.run_now",
  channel: "automations:run-now",
  authority: "main",
  owner: "Automations",
  protocol: { kind: "pending_operation" },
});

export async function createAutomation(input: AutomationCreateInput) {
  return await invokePlainCommand(createAutomationCommand, input);
}

export async function updateAutomation(input: AutomationUpdateInput) {
  return await invokePlainCommand(updateAutomationCommand, input);
}

export async function deleteAutomation(input: AutomationDeleteInput) {
  return await invokePlainCommand(deleteAutomationCommand, input);
}

export async function runAutomationNow(input: AutomationRunNowInput) {
  return await invokePlainCommand(runAutomationNowCommand, input);
}

/** Hides an occurrence from its Automation's history; only a person hides one. */
export async function archiveAutomationOccurrence(input: AutomationOccurrenceArchiveInput) {
  return await invokePlainCommand(archiveAutomationOccurrenceCommand, input);
}

export async function unarchiveAutomationOccurrence(input: AutomationOccurrenceArchiveInput) {
  return await invokePlainCommand(unarchiveAutomationOccurrenceCommand, input);
}

export async function setAutomationRunReadState(input: AutomationRunReadStateInput) {
  return await invokePlainCommand(setAutomationRunReadStateCommand, input);
}

export async function publishCodexHeartbeatEnabled(
  input: CodexHeartbeatAutomationsEnabledChangedInput,
): Promise<void> {
  await invokeRendererControl("automations:heartbeat-enabled-changed", input);
}

export async function publishCodexHeartbeatThreadState(
  input: CodexHeartbeatAutomationThreadStateChangedInput,
): Promise<void> {
  await invokeRendererControl("automations:heartbeat-thread-state-changed", input);
}
