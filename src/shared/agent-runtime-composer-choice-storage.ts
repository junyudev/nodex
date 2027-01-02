import { z } from "zod";
import { decodeLegacyAgentBinding } from "./agents/legacy-identity";
import { AgentBackendBindingSchema } from "./schemas/agent-backend";
import {
  AgentRuntimeInteractionModeSchema,
  AgentRuntimeModeSchema,
  WithoutModsSchema,
} from "./schemas/agent-runtime-mode";
import { SystemPromptIdSchema } from "./system-prompt-limits";

export const AGENT_RUNTIME_COMPOSER_CHOICES_STORAGE_KEY = "agent-runtime-composer-choices-v1";
export const AGENT_RUNTIME_MODEL_OPTIONS_STORAGE_KEY = "agent-runtime-model-options-v1";
export const AGENT_RUNTIME_NEW_CHAT_CHOICE_STORAGE_KEY = "agent-runtime-new-chat-choice-v1";

/** Keys for the choices a Composer can hold before execution applies them. */
export const agentRuntimeChoiceKey = {
  /** What an unstarted chat keeps whichever Project it moves to. */
  unstarted: (sessionId: string) => JSON.stringify(["unstarted", sessionId]),
  draft: (sessionId: string, modelProjectId: string | null) =>
    JSON.stringify([sessionId, modelProjectId]),
  chat: (threadId: string) => JSON.stringify(["thread", threadId]),
  /** What every message of a chat keeps, from before the first one on. */
  messages: (sessionId: string) => JSON.stringify(["messages", sessionId]),
};

export const AgentRuntimeComposerOptionsSchema = z
  .array(
    z.strictObject({ id: z.string().min(1).max(128), value: z.union([z.string(), z.boolean()]) }),
  )
  .max(32);

export const AgentRuntimeComposerSelectionSchema = z.strictObject({
  binding: z.preprocess(
    (stored) => decodeLegacyAgentBinding(stored) ?? stored,
    AgentBackendBindingSchema,
  ),
  model: z.string().trim().min(1).max(256),
  maxCreditMultiplier: z.number().nonnegative().optional(),
  options: AgentRuntimeComposerOptionsSchema.optional(),
  modeId: z.string().min(1).max(256).optional(),
});

export const AgentRuntimeComposerChoiceSchema = z.strictObject({
  selection: AgentRuntimeComposerSelectionSchema.optional(),
  interactionMode: AgentRuntimeInteractionModeSchema.optional(),
  runtimeMode: AgentRuntimeModeSchema.optional(),
  systemPromptId: SystemPromptIdSchema.nullable().optional(),
  /** Mods the person switched off for this chat's messages. */
  withoutMods: WithoutModsSchema.optional(),
});
