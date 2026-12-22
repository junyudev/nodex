import type { StartWorkInput } from "../../shared/work-application";
import { createBoundedOperationId } from "../../shared/operation-identity";
import { defineLocalCommitRendererCommand, invokeLocalCommitCommand } from "./renderer-command";
const startWorkCommand = defineLocalCommitRendererCommand({
  key: "work.start",
  channel: "work:start",
  authority: "core",
  owner: "Work",
  protocol: { kind: "receipt_fenced_projection", presentation: "pending" },
});
export const startWork = (input: StartWorkInput) =>
  invokeLocalCommitCommand(startWorkCommand, {
    ...input,
    operationId: input.operationId ?? createBoundedOperationId("work.start"),
  });
