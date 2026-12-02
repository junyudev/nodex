import { defineRendererCommand, invokePlainCommand, invokeRendererQuery } from "./renderer-command";

const accessCommand = defineRendererCommand({
  key: "usage_history.access",
  channel: "usage-history:access",
  authority: "main",
  owner: "UsageHistory",
  protocol: { kind: "returned_value" },
});

export const readAgentHistoryAccess = () => invokeRendererQuery("usage-history:access:get");

export const setAgentHistoryAccess = (granted: boolean) =>
  invokePlainCommand(accessCommand, { granted });
