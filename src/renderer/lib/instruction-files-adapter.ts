import type { IpcEvents } from "../../shared/ipc-api";
import type { InstructionFilesInput } from "../../shared/instruction-files";
import {
  defineRendererCommand,
  invokePlainCommand,
  invokeRendererControl,
  invokeRendererQuery,
} from "./renderer-command";
import { subscribeSkillScopeChanges } from "./skill-inventory-adapter";

const writeDocument = defineRendererCommand({
  key: "instructions.document.write",
  channel: "instructions:document:write",
  authority: "main",
  owner: "InstructionFiles",
  protocol: { kind: "returned_value" },
});

export const instructionFilesAdapter = {
  list: (input: InstructionFilesInput<"list">) =>
    invokeRendererQuery("instructions:inventory:list", input),
  readDocument: (input: InstructionFilesInput<"readDocument">) =>
    invokeRendererQuery("instructions:document:read", input),
  writeDocument: (input: InstructionFilesInput<"writeDocument">) =>
    invokePlainCommand(writeDocument, input),
  watchStart: (input: InstructionFilesInput<"watchStart">) =>
    invokeRendererControl("instructions:watch:start", input),
  watchStop: (input: InstructionFilesInput<"watchStop">) =>
    invokeRendererControl("instructions:watch:stop", input),
};

export function subscribeInstructionFileChanges(
  listener: (event: IpcEvents["instructions:changed"]) => void,
) {
  return window.api?.on("instructions:changed", (event) =>
    listener(event as IpcEvents["instructions:changed"]),
  );
}

export function subscribeInstructionFileScopeChanges(
  projectId: string | null,
  listener: () => void,
) {
  const stopScope = subscribeSkillScopeChanges(projectId, listener);
  const stopKeys = window.api?.on("provider-keys:changed", listener);
  const stopAccount = window.api?.on("nodex-account:changed", listener);
  return () => {
    stopScope();
    stopKeys?.();
    stopAccount?.();
  };
}
