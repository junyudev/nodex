import { splitCodexPromptAgentConfigLines } from "./codex-prompt-preparation";

/** Match nativeMaintenanceCommand.ts and the /goal check in Runtime's Orchestrator.ts. */
export function isStandaloneTurnCommand(text: string): boolean {
  const command = text.trim().toLowerCase();
  return command === "/compact" || command === "/logout" || /^\/goal(?:\s|$)/u.test(command);
}

export function followUpRequiresNewTurn(input: {
  readonly text: string;
  readonly hasAttachmentsOrContext: boolean;
  readonly hasAppModelContext: boolean;
  readonly isImageEdit: boolean;
}): boolean {
  if (input.hasAppModelContext || input.isImageEdit) return true;
  if (splitCodexPromptAgentConfigLines(input.text).agentConfigs.length > 0) return true;
  return !input.hasAttachmentsOrContext && isStandaloneTurnCommand(input.text);
}
