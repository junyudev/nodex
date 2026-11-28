import { z } from "zod";
import { CODEX_BINDING } from "./agents/codex.ts";
import { createUuidV7 } from "./uuid-v7.ts";

/** Whether an Agent opens its artifacts beside the chat with `open_in_nodex`. */
export const ARTIFACT_OPENING_POLICIES = ["when-helpful", "ask-first", "never"] as const;
export const ArtifactOpeningPolicySchema = z.enum(ARTIFACT_OPENING_POLICIES);
export type ArtifactOpeningPolicy = z.infer<typeof ArtifactOpeningPolicySchema>;

/** Every enabled instruction joins each turn's prompt, so each one's text is bounded. */
export const AGENT_INSTRUCTION_TEXT_MAX_LENGTH = 8000;
/** A hand-off's own note is a few lines added to the guidance Nodex writes. */
export const AGENT_INSTRUCTION_NOTE_MAX_LENGTH = 2000;
export const AGENT_INSTRUCTION_TITLE_MAX_LENGTH = 120;
export const AGENT_INSTRUCTIONS_MAX_COUNT = 32;

/** Kinds of work a hand-off assigns, in the order Nodex lists them. */
export const INSTRUCTION_WORK_KINDS = [
  "backend",
  "frontend-plumbing",
  "exploration",
  "investigation",
  "research",
  "tests",
  "refactors",
  "ui",
  "copy",
  "architecture",
  "integration",
  "review",
] as const;
export const InstructionWorkKindSchema = z.enum(INSTRUCTION_WORK_KINDS);
export type InstructionWorkKind = z.infer<typeof InstructionWorkKindSchema>;

/** Who does a kind of work: the Agent a hand-off names, or the Agent directing the work. */
export const InstructionWorkAssignmentSchema = z.enum(["hand-off", "keep"]);
export type InstructionWorkAssignment = z.infer<typeof InstructionWorkAssignmentSchema>;
export type InstructionWork = Partial<Record<InstructionWorkKind, InstructionWorkAssignment>>;

const providerInstanceId = z.string().min(1).max(256);

/** The Agent and model an instruction sends work to, as `delegate_task` names them. */
export const InstructionTargetSchema = z
  .object({
    providerInstanceId,
    /** Null runs the Agent's default model. */
    model: z.string().min(1).max(256).nullable(),
    /** Model option selections, as `list_agent_models` advertises them. */
    options: z.record(z.string().min(1).max(128), z.union([z.string().max(256), z.boolean()])),
  })
  .strict();
export type InstructionTarget = z.infer<typeof InstructionTargetSchema>;

/** Which Agents receive an instruction: every Agent, or only the listed provider instances. */
export const InstructionAudienceSchema = z.union([
  z.literal("all"),
  z.array(providerInstanceId).min(1).max(64),
]);
export type InstructionAudience = z.infer<typeof InstructionAudienceSchema>;

/** How strongly a hand-off leans toward handing work over. */
export const HAND_OFF_EAGERNESS = ["liberal", "measured"] as const;
export const HandOffEagernessSchema = z.enum(HAND_OFF_EAGERNESS);
export type HandOffEagerness = z.infer<typeof HandOffEagernessSchema>;

const common = {
  id: z.string().min(1).max(128),
  enabled: z.boolean(),
  audience: InstructionAudienceSchema,
};
/** The person's own wording; when set it is sent instead of the text Nodex writes. */
const customText = z.string().max(AGENT_INSTRUCTION_TEXT_MAX_LENGTH).nullable();

export const HandOffInstructionSchema = z
  .object({
    ...common,
    kind: z.literal("hand-off"),
    target: InstructionTargetSchema,
    eagerness: HandOffEagernessSchema,
    work: z.partialRecord(InstructionWorkKindSchema, InstructionWorkAssignmentSchema),
    note: z.string().max(AGENT_INSTRUCTION_NOTE_MAX_LENGTH),
    customText,
  })
  .strict();
export const ReviewInstructionSchema = z
  .object({
    ...common,
    kind: z.literal("review"),
    target: InstructionTargetSchema,
    customText,
  })
  .strict();
export const TextInstructionSchema = z
  .object({
    ...common,
    kind: z.literal("text"),
    title: z.string().max(AGENT_INSTRUCTION_TITLE_MAX_LENGTH),
    text: z.string().max(AGENT_INSTRUCTION_TEXT_MAX_LENGTH),
  })
  .strict();

/**
 * One piece of standing guidance the person keeps for their Agents. Hand-offs and reviews are
 * written by Nodex from their settings and go to Agents directing work; text is the person's own
 * and goes to every turn of the Agents it names.
 */
export const AgentInstructionSchema = z.discriminatedUnion("kind", [
  HandOffInstructionSchema,
  ReviewInstructionSchema,
  TextInstructionSchema,
]);
export type AgentInstruction = z.infer<typeof AgentInstructionSchema>;
export type HandOffInstruction = z.infer<typeof HandOffInstructionSchema>;
export type ReviewInstruction = z.infer<typeof ReviewInstructionSchema>;
export type TextInstruction = z.infer<typeof TextInstructionSchema>;
export type AgentInstructionKind = AgentInstruction["kind"];

/** The person's own instructions for every Agent in this Profile. */
export const AgentInstructionsSettingsSchema = z
  .object({
    artifactOpening: ArtifactOpeningPolicySchema,
    /** In the order the person keeps them, which is the order Agents read them. */
    instructions: z
      .array(AgentInstructionSchema)
      .max(AGENT_INSTRUCTIONS_MAX_COUNT)
      .refine((list) => new Set(list.map(({ id }) => id)).size === list.length, {
        message: "Instruction ids must be unique.",
      }),
  })
  .strict();
export type AgentInstructionsSettings = z.infer<typeof AgentInstructionsSettingsSchema>;

/** Work that needs taste stays with the directing Agent; the rest can go. */
export const DEFAULT_HAND_OFF_WORK: InstructionWork = {
  backend: "hand-off",
  "frontend-plumbing": "hand-off",
  exploration: "hand-off",
  investigation: "hand-off",
  research: "hand-off",
  tests: "hand-off",
  refactors: "hand-off",
  ui: "keep",
  copy: "keep",
  architecture: "keep",
  integration: "keep",
  review: "keep",
};

const CODEX_TARGET: InstructionTarget = {
  providerInstanceId: CODEX_BINDING.instanceId,
  model: null,
  options: {},
};

export function newHandOffInstruction(
  target: InstructionTarget,
  id: string = createUuidV7(),
): HandOffInstruction {
  return {
    id,
    kind: "hand-off",
    enabled: true,
    audience: "all",
    target,
    eagerness: "liberal",
    work: { ...DEFAULT_HAND_OFF_WORK },
    note: "",
    customText: null,
  };
}

export function newReviewInstruction(
  target: InstructionTarget,
  id: string = createUuidV7(),
): ReviewInstruction {
  return { id, kind: "review", enabled: true, audience: "all", target, customText: null };
}

export function newTextInstruction(id: string = createUuidV7()): TextInstruction {
  return { id, kind: "text", enabled: true, audience: "all", title: "", text: "" };
}

/** A new Profile offers Nodex's suggestions switched off, ready to turn on and tune. */
export const DEFAULT_AGENT_INSTRUCTIONS_SETTINGS: AgentInstructionsSettings = {
  artifactOpening: "when-helpful",
  instructions: [
    { ...newHandOffInstruction(CODEX_TARGET, "hand-off-codex"), enabled: false },
    { ...newReviewInstruction(CODEX_TARGET, "independent-review"), enabled: false },
  ],
};

/** Whether an instruction is one Nodex writes for Agents that direct work. */
export function directsWork(instruction: AgentInstruction) {
  return instruction.kind !== "text";
}

/** The target an instruction sends work to, if it sends any. */
export function instructionTarget(instruction: AgentInstruction): InstructionTarget | null {
  return instruction.kind === "text" ? null : instruction.target;
}
