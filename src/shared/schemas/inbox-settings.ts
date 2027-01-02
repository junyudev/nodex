import { z } from "zod";
import {
  INBOX_AUTO_HANDLES,
  INBOX_SUGGESTION_MODES,
  MAX_INBOX_INSTRUCTIONS_CHARS,
  MAX_INBOX_SUGGESTION_CONCURRENCY,
  type InboxAgentChoice,
  type UpdateInboxSettingsInput,
} from "../inbox";

const choiceValue = z.string().trim().min(1).max(256).nullable();

export const InboxAgentChoiceSchema = z
  .object({
    instanceId: z.string().trim().min(1).max(512),
    model: choiceValue,
    reasoningEffort: choiceValue,
    serviceTier: choiceValue,
  })
  .strict() satisfies z.ZodType<InboxAgentChoice>;

// Profile Settings loads before the first window. Keep Inbox command schemas outside this import.
export const UpdateInboxSettingsInputSchema = z
  .object({
    suggestions: z.enum(INBOX_SUGGESTION_MODES).optional(),
    autoHandle: z
      .array(z.enum(INBOX_AUTO_HANDLES))
      .max(INBOX_AUTO_HANDLES.length)
      .refine(
        (values) => new Set(values).size === values.length,
        "Auto-handle choices must be unique",
      )
      .optional(),
    suggestionAgent: InboxAgentChoiceSchema.optional(),
    suggestionConcurrency: z.number().int().min(1).max(MAX_INBOX_SUGGESTION_CONCURRENCY).optional(),
    instructions: z.string().max(MAX_INBOX_INSTRUCTIONS_CHARS).optional(),
    chatAgent: InboxAgentChoiceSchema.optional(),
    suggestionsChooseModels: z.boolean().optional(),
    useModelGuide: z.boolean().optional(),
    showPageBesideNewChats: z.boolean().optional(),
    newChatsUseWorktrees: z.boolean().optional(),
    suggestSavedWindows: z.boolean().optional(),
  })
  .strict() satisfies z.ZodType<UpdateInboxSettingsInput>;
