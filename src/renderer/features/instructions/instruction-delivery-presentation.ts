import { defineMessages, type IntlShape, type MessageDescriptor } from "@/lib/i18n";
import { deliverInstruction, type InstructionSkipReason } from "@nodex/agent-runtime/instructions";
import type { AgentInstruction } from "../../../shared/agent-instructions-settings";
import {
  describeInstructionTarget,
  type InstructionTargetProvider,
} from "../../../shared/agent-instruction-targets";

// Apart from instruction-presentation, which the Workbench's sidebar and palette load at startup,
// so delivery loads with the Instructions page that shows it.

const SKIPS: Record<InstructionSkipReason, MessageDescriptor> = defineMessages({
  off: { id: "instructions.skip.off", defaultMessage: "Off" },
  audience: { id: "instructions.skip.audience", defaultMessage: "Not sent to {agent}" },
  "not-directing-work": {
    id: "instructions.skip.delegated",
    defaultMessage: "Only for Agents directing work",
  },
  self: { id: "instructions.skip.self", defaultMessage: "Not sent to {agent} itself" },
  unavailable: { id: "instructions.skip.unavailable", defaultMessage: "Its target can’t run now" },
  empty: { id: "instructions.skip.empty", defaultMessage: "Nothing written yet" },
});

/** What one Agent receives of an instruction in a chat it directs. */
export function deliveryFor(
  instruction: AgentInstruction,
  providers: readonly InstructionTargetProvider[],
  providerInstanceId: string,
) {
  return deliverInstruction(instruction, {
    providerInstanceId,
    directsWork: true,
    describeTarget: describeInstructionTarget(providers),
  });
}

/** Why an Agent receives nothing of an instruction, in a few words. */
export function skipReasonLabel(
  reason: InstructionSkipReason,
  agent: string,
  intl: Pick<IntlShape, "formatMessage">,
): string {
  return intl.formatMessage(SKIPS[reason], { agent });
}
