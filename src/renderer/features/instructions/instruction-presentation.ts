import { defineMessage, defineMessages, type IntlShape, type MessageDescriptor } from "@/lib/i18n";
import { deliverInstruction, type InstructionSkipReason } from "@nodex/agent-runtime/instructions";
import {
  INSTRUCTION_WORK_KINDS,
  type AgentInstruction,
  type InstructionTarget,
  type InstructionWorkAssignment,
  type InstructionWorkKind,
} from "../../../shared/agent-instructions-settings";
import {
  describeInstructionTarget,
  instructionAgentLabel,
  instructionTargetStatus,
  type InstructionTargetProblem,
  type InstructionTargetProvider,
} from "../../../shared/agent-instruction-targets";

type Formatter = Pick<IntlShape, "formatMessage" | "locale">;

export const WORK_KIND_LABELS: Record<InstructionWorkKind, MessageDescriptor> = defineMessages({
  backend: { id: "instructions.work.backend", defaultMessage: "Backend" },
  "frontend-plumbing": {
    id: "instructions.work.frontendPlumbing",
    defaultMessage: "Front-end plumbing",
  },
  exploration: { id: "instructions.work.exploration", defaultMessage: "Exploration" },
  investigation: { id: "instructions.work.investigation", defaultMessage: "Investigation" },
  research: { id: "instructions.work.research", defaultMessage: "Research" },
  tests: { id: "instructions.work.tests", defaultMessage: "Tests" },
  refactors: { id: "instructions.work.refactors", defaultMessage: "Refactors" },
  ui: { id: "instructions.work.ui", defaultMessage: "UI and interaction" },
  copy: { id: "instructions.work.copy", defaultMessage: "Copy" },
  architecture: { id: "instructions.work.architecture", defaultMessage: "Architecture" },
  integration: { id: "instructions.work.integration", defaultMessage: "Integration" },
  review: { id: "instructions.work.review", defaultMessage: "Final review" },
});

export const WORK_KIND_HINTS: Record<InstructionWorkKind, MessageDescriptor> = defineMessages({
  backend: {
    id: "instructions.workHint.backend",
    defaultMessage: "Backend, storage and protocol work",
  },
  "frontend-plumbing": {
    id: "instructions.workHint.frontendPlumbing",
    defaultMessage: "Front-end code that needs no visual judgment",
  },
  exploration: {
    id: "instructions.workHint.exploration",
    defaultMessage: "Exploring a codebase and tracing flows",
  },
  investigation: {
    id: "instructions.workHint.investigation",
    defaultMessage: "Finding the root cause of a problem",
  },
  research: {
    id: "instructions.workHint.research",
    defaultMessage: "Reading documentation and reference projects",
  },
  tests: { id: "instructions.workHint.tests", defaultMessage: "Writing and running tests" },
  refactors: { id: "instructions.workHint.refactors", defaultMessage: "Mechanical refactors" },
  ui: {
    id: "instructions.workHint.ui",
    defaultMessage: "UI layout, styling and how interaction feels",
  },
  copy: { id: "instructions.workHint.copy", defaultMessage: "Copy and wording" },
  architecture: {
    id: "instructions.workHint.architecture",
    defaultMessage: "Architecture decisions",
  },
  integration: {
    id: "instructions.workHint.integration",
    defaultMessage: "Bringing the results together",
  },
  review: { id: "instructions.workHint.review", defaultMessage: "The final review" },
});

const TITLES: Record<
  "handOff" | "handOffUnknown" | "review" | "reviewUnknown" | "untitled",
  MessageDescriptor
> = defineMessages({
  handOff: { id: "instructions.title.handOff", defaultMessage: "Hand off work to {agent}" },
  handOffUnknown: { id: "instructions.title.handOffUnknown", defaultMessage: "Hand off work" },
  review: { id: "instructions.title.review", defaultMessage: "Independent review by {agent}" },
  reviewUnknown: { id: "instructions.title.reviewUnknown", defaultMessage: "Independent review" },
  untitled: { id: "instructions.title.untitled", defaultMessage: "Untitled instruction" },
});

const PROBLEMS: Record<InstructionTargetProblem, MessageDescriptor> = defineMessages({
  "unknown-agent": {
    id: "instructions.problem.unknownAgent",
    defaultMessage: "Its Agent is no longer set up",
  },
  "agent-off": { id: "instructions.problem.agentOff", defaultMessage: "{agent} is off" },
  "unknown-model": {
    id: "instructions.problem.unknownModel",
    defaultMessage: "{agent} no longer offers its model",
  },
  "model-off": { id: "instructions.problem.modelOff", defaultMessage: "Its model is off" },
  "spends-credit": {
    id: "instructions.problem.spendsCredit",
    defaultMessage: "Its model spends Nodex credits",
  },
});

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

export const DEFAULT_MODEL_LABEL = defineMessage({
  id: "instructions.target.defaultModel",
  defaultMessage: "Default model",
});

/** The Agent named by a target, even when it can no longer run. */
export function targetAgentLabel(
  providers: readonly InstructionTargetProvider[],
  target: InstructionTarget,
): string | null {
  const provider = providers.find(({ instanceId }) => instanceId === target.providerInstanceId);
  return provider ? instructionAgentLabel(provider) : null;
}

/** An instruction's name, as the person reads it in their own language. */
export function instructionTitle(
  instruction: AgentInstruction,
  providers: readonly InstructionTargetProvider[],
  intl: Formatter,
): string {
  if (instruction.kind === "text")
    return instruction.title.trim() || intl.formatMessage(TITLES.untitled);
  const agent = targetAgentLabel(providers, instruction.target);
  if (instruction.kind === "review")
    return agent
      ? intl.formatMessage(TITLES.review, { agent })
      : intl.formatMessage(TITLES.reviewUnknown);
  return agent
    ? intl.formatMessage(TITLES.handOff, { agent })
    : intl.formatMessage(TITLES.handOffUnknown);
}

/** Why a target cannot take work now, or null when it can. */
export function targetProblem(
  providers: readonly InstructionTargetProvider[],
  target: InstructionTarget,
  intl: Formatter,
): string | null {
  const status = instructionTargetStatus(providers, target);
  if (status.status === "ready") return null;
  return intl.formatMessage(PROBLEMS[status.problem], { agent: status.agentLabel ?? "" });
}

/** The work kinds a hand-off gives one assignment, in Nodex's order. */
export function workOf(
  work: Partial<Record<InstructionWorkKind, InstructionWorkAssignment>>,
  assignment: InstructionWorkAssignment,
): InstructionWorkKind[] {
  return INSTRUCTION_WORK_KINDS.filter((kind) => work[kind] === assignment);
}

function listFormat(intl: Formatter, items: readonly string[]): string {
  return new Intl.ListFormat(intl.locale, { style: "narrow", type: "conjunction" }).format(items);
}

const SUMMARY: Record<"handOff" | "review" | "customWording" | "emptyText", MessageDescriptor> =
  defineMessages({
    handOff: {
      id: "instructions.summary.handOff",
      defaultMessage:
        "{handedOff, plural, =0 {Nothing handed off} other {Hands off {handedOffNames}}}",
    },
    review: {
      id: "instructions.summary.review",
      defaultMessage: "Before a change is reported finished",
    },
    customWording: { id: "instructions.summary.customWording", defaultMessage: "Your wording" },
    emptyText: { id: "instructions.summary.emptyText", defaultMessage: "Nothing written yet" },
  });

/** Names the first few kinds of work and counts the rest. */
function workNames(intl: Formatter, kinds: readonly InstructionWorkKind[], shown: number): string {
  const names = kinds.slice(0, shown).map((kind) => intl.formatMessage(WORK_KIND_LABELS[kind]));
  const rest = kinds.length - names.length;
  return rest > 0 ? `${listFormat(intl, names)} +${rest}` : listFormat(intl, names);
}

/** One line saying what an instruction asks, for its row in a list. */
export function instructionSummary(instruction: AgentInstruction, intl: Formatter): string {
  if (instruction.kind === "text") {
    const firstLine = instruction.text.trim().split("\n", 1)[0] ?? "";
    return firstLine || intl.formatMessage(SUMMARY.emptyText);
  }
  if (instruction.customText !== null) return intl.formatMessage(SUMMARY.customWording);
  if (instruction.kind === "review") return intl.formatMessage(SUMMARY.review);
  const handedOff = workOf(instruction.work, "hand-off");
  return intl.formatMessage(SUMMARY.handOff, {
    handedOff: handedOff.length,
    handedOffNames: workNames(intl, handedOff, 2),
  });
}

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
  intl: Formatter,
): string {
  return intl.formatMessage(SKIPS[reason], { agent });
}
