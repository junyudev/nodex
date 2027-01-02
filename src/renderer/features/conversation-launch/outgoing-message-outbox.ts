import type {
  AgentRuntimeOutgoingMessage,
  AgentRuntimeOutgoingSettlement,
  AgentRuntimeResendInput,
  AgentRuntimeWithdrawInput,
} from "../../../shared/agent-runtime-api";
import {
  defineRendererCommand,
  invokePlainCommand,
  invokeRendererQuery,
} from "../../lib/renderer-command";
import { isRemoteSpace } from "../../lib/renderer-space";
import { resolveRendererTransport } from "../../lib/renderer-transport";

const withdraw = defineRendererCommand({
  key: "agent_runtime.outgoing.withdraw",
  channel: "agent-runtime:outgoing:withdraw",
  authority: "external",
  owner: "OutgoingMessageOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const resend = defineRendererCommand({
  key: "agent_runtime.outgoing.resend",
  channel: "agent-runtime:outgoing:resend",
  authority: "external",
  owner: "OutgoingMessageOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});
const discard = defineRendererCommand({
  key: "agent_runtime.outgoing.discard",
  channel: "agent-runtime:outgoing:discard",
  authority: "main",
  owner: "OutgoingMessageOwner",
  protocol: { kind: "returned_value" },
  trace: { scopeKind: "session" },
});

/** Messages this computer keeps until their chat has them, whichever window sent them. */
export interface OutgoingMessageOutbox {
  /**
   * Whether messages handed over reach their chat in the order they left this window. When they
   * do not, a chat's next message waits here until the one before it is answered.
   */
  readonly keepsOrder: () => boolean;
  readonly read: () => Promise<readonly AgentRuntimeOutgoingMessage[]>;
  readonly subscribe: (
    listener: (settlement: AgentRuntimeOutgoingSettlement) => void,
  ) => () => void;
  readonly withdraw: (input: AgentRuntimeWithdrawInput) => Promise<{ readonly withdrawn: boolean }>;
  /** Sends a refused message again as it was kept, and answers as its own send would have. */
  readonly resend: (input: AgentRuntimeResendInput) => Promise<unknown>;
  readonly discard: (messageId: string) => Promise<unknown>;
}

export const outgoingMessageOutbox: OutgoingMessageOutbox = {
  keepsOrder: () => !isRemoteSpace(),
  read: () => invokeRendererQuery("agent-runtime:outgoing:read"),
  subscribe: (listener) =>
    resolveRendererTransport().subscribeAgentRuntimeOutgoingSettlements?.(listener) ?? (() => {}),
  withdraw: (input) => invokePlainCommand(withdraw, input),
  resend: (input) => invokePlainCommand(resend, input),
  discard: (messageId) => invokePlainCommand(discard, { messageId }),
};
